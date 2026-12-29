import type { Client } from "pg";
import { forTenant } from "./db";
import {
  orderImportBatchMessageSchema,
  type OrderImportRow,
} from "./import-schema";
import type { TenantContext, TenantTier } from "./tenant";

interface TenantRoutingRow {
  tier: string;
  db_binding: string;
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function isValidIsoDate(value: string): boolean {
  if (!DATE_RE.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().startsWith(value);
}

async function resolveTenantRouting(
  db: D1Database,
  orgId: string,
): Promise<Pick<TenantContext, "orgId" | "tier" | "dbBinding">> {
  let tier: TenantTier = "shared";
  let dbBinding = "HYPERDRIVE";
  try {
    const row = await db
      .prepare("SELECT tier, db_binding FROM tenants WHERE org_id = ? LIMIT 1")
      .bind(orgId)
      .first<TenantRoutingRow>();
    if (row) {
      tier = row.tier === "enterprise" ? "enterprise" : "shared";
      dbBinding = row.db_binding?.trim() || "HYPERDRIVE";
    }
  } catch {
    // Default to shared tier if tenants table is not yet initialized.
  }
  return { orgId, tier, dbBinding };
}

async function verifyAdminMembership(
  db: D1Database,
  orgId: string,
  userId: string,
): Promise<{ allowed: boolean; reason?: string }> {
  const membership = await db
    .prepare(
      "SELECT role FROM member WHERE organizationId = ? AND userId = ? LIMIT 1",
    )
    .bind(orgId, userId)
    .first<{ role: string }>();

  if (!membership) {
    return {
      allowed: false,
      reason: "User is no longer a member of this company.",
    };
  }

  if (membership.role !== "admin" && membership.role !== "owner") {
    return {
      allowed: false,
      reason: `User role "${membership.role}" is not permitted to import orders (admin required).`,
    };
  }

  return { allowed: true };
}

async function refreshImportStatus(
  client: Client,
  orgId: string,
  importId: string,
  totalRows: number,
): Promise<void> {
  const countsRes = await client.query<{
    succeeded_count: string;
    failed_count: string;
  }>(
    `SELECT
       COUNT(*) FILTER (WHERE status = 'succeeded')::text AS succeeded_count,
       COUNT(*) FILTER (WHERE status = 'failed')::text AS failed_count
     FROM public.import_rows
     WHERE org_id = $1 AND import_id = $2;`,
    [orgId, importId],
  );

  const succeeded = Number(countsRes.rows[0]?.succeeded_count ?? "0");
  const failed = Number(countsRes.rows[0]?.failed_count ?? "0");
  if (succeeded + failed < totalRows) {
    return;
  }

  const finalStatus = failed > 0 ? "completed_with_errors" : "completed";
  await client.query(
    `UPDATE public.imports
     SET status = $3, updated_at = now()
     WHERE org_id = $1 AND import_id = $2 AND status = 'processing';`,
    [orgId, importId, finalStatus],
  );
}

async function recordFailedRow(
  client: Client,
  orgId: string,
  importId: string,
  rowNumber: number,
  reason: string,
): Promise<void> {
  await client.query(
    `INSERT INTO public.import_rows (org_id, import_id, row_number, status, error_reason)
     VALUES ($1, $2, $3, 'failed', $4)
     ON CONFLICT (org_id, import_id, row_number) DO NOTHING;`,
    [orgId, importId, rowNumber, reason],
  );
}

async function processSingleRow(
  client: Client,
  orgId: string,
  importId: string,
  row: OrderImportRow,
): Promise<void> {
  const email = row.customerEmail.trim();
  const productName = row.productName.trim();
  const quantityStr = row.quantity.trim();
  const orderDate = row.orderDate.trim();

  if (!email || !email.includes("@")) {
    await recordFailedRow(
      client,
      orgId,
      importId,
      row.rowNumber,
      `Invalid customer_email "${email}".`,
    );
    return;
  }

  if (!productName) {
    await recordFailedRow(
      client,
      orgId,
      importId,
      row.rowNumber,
      "Missing product_name.",
    );
    return;
  }

  if (!/^\d+$/.test(quantityStr) || Number(quantityStr) <= 0) {
    await recordFailedRow(
      client,
      orgId,
      importId,
      row.rowNumber,
      `Invalid quantity "${quantityStr}": must be a positive integer.`,
    );
    return;
  }
  const quantity = Number(quantityStr);

  if (!isValidIsoDate(orderDate)) {
    await recordFailedRow(
      client,
      orgId,
      importId,
      row.rowNumber,
      `Invalid order_date "${orderDate}": expected YYYY-MM-DD.`,
    );
    return;
  }

  const customerRes = await client.query<{ customer_id: string }>(
    `SELECT customer_id
     FROM public.customers
     WHERE org_id = $1 AND lower(email) = lower($2)
     LIMIT 1;`,
    [orgId, email],
  );
  if (customerRes.rows.length === 0) {
    await recordFailedRow(
      client,
      orgId,
      importId,
      row.rowNumber,
      `Customer not found for email "${email}".`,
    );
    return;
  }
  const customerId = customerRes.rows[0].customer_id;

  const productRes = await client.query<{
    product_id: string;
    catalog_price: string;
  }>(
    `SELECT product_id, catalog_price::text AS catalog_price
     FROM public.products
     WHERE org_id = $1 AND lower(name) = lower($2)
     LIMIT 1;`,
    [orgId, productName],
  );
  if (productRes.rows.length === 0) {
    await recordFailedRow(
      client,
      orgId,
      importId,
      row.rowNumber,
      `Product not found: "${productName}".`,
    );
    return;
  }
  const { product_id: productId, catalog_price: unitPrice } = productRes.rows[0];

  // Deterministic orderId derived from (importId, rowNumber) ensures
  // at-least-once delivery never creates duplicate orders on retry.
  const orderId = `imp-${importId}-r${row.rowNumber}`;

  await client.query("SAVEPOINT import_row_sp;");
  try {
    await client.query(
      `INSERT INTO public.orders (org_id, order_id, customer_id, order_date)
       VALUES ($1, $2, $3, $4::date)
       ON CONFLICT (org_id, order_id) DO NOTHING;`,
      [orgId, orderId, customerId, orderDate],
    );

    await client.query(
      `INSERT INTO public.order_items (org_id, order_id, product_id, quantity, unit_price)
       VALUES ($1, $2, $3, $4, $5::numeric)
       ON CONFLICT (org_id, order_id, product_id) DO NOTHING;`,
      [orgId, orderId, productId, quantity, unitPrice],
    );

    await client.query(
      `INSERT INTO public.import_rows (org_id, import_id, row_number, status, order_id)
       VALUES ($1, $2, $3, 'succeeded', $4)
       ON CONFLICT (org_id, import_id, row_number) DO NOTHING;`,
      [orgId, importId, row.rowNumber, orderId],
    );

    await client.query("RELEASE SAVEPOINT import_row_sp;");
  } catch (err) {
    await client.query("ROLLBACK TO SAVEPOINT import_row_sp;");
    await recordFailedRow(
      client,
      orgId,
      importId,
      row.rowNumber,
      `Database constraint error: ${(err as Error).message}`,
    );
  }
}

/**
 * Process a batch of messages from `learn-mcp-step-12-order-imports`.
 * Re-checks caller authority in D1 before touching data, writes valid rows
 * idempotently through the tenant router, and retries only transient errors.
 */
export async function handleOrderImportsBatch(
  batch: MessageBatch<unknown>,
  env: Env,
): Promise<void> {
  for (const message of batch.messages) {
    const parsed = orderImportBatchMessageSchema.safeParse(message.body);
    if (!parsed.success) {
      console.error("Invalid order import queue message; acknowledging to drop:", parsed.error.issues);
      message.ack();
      continue;
    }

    const msg = parsed.data;
    const { orgId, userId } = msg.tenant;

    try {
      const tenantCtx = await resolveTenantRouting(env.DB, orgId);
      const authCheck = await verifyAdminMembership(env.DB, orgId, userId);

      if (!authCheck.allowed) {
        await forTenant(tenantCtx, async (client) => {
          await client.query(
            `UPDATE public.imports
             SET status = 'refused',
                 refusal_reason = $3,
                 updated_at = now()
             WHERE org_id = $1 AND import_id = $2 AND status <> 'refused';`,
            [orgId, msg.importId, authCheck.reason ?? "Permission revoked."],
          );
        });
        message.ack();
        continue;
      }

      await forTenant(tenantCtx, async (client) => {
        const impRes = await client.query<{
          status: string;
          total_rows: number;
        }>(
          `SELECT status, total_rows
           FROM public.imports
           WHERE org_id = $1 AND import_id = $2
           LIMIT 1;`,
          [orgId, msg.importId],
        );

        if (impRes.rows.length === 0 || impRes.rows[0].status === "refused") {
          return;
        }

        const totalRows = impRes.rows[0].total_rows;
        for (const row of msg.rows) {
          await processSingleRow(client, orgId, msg.importId, row);
        }

        await refreshImportStatus(client, orgId, msg.importId, totalRows);
      });

      message.ack();
    } catch (err) {
      console.error("Transient error processing order import batch; retrying:", err);
      message.retry({ delaySeconds: 10 });
    }
  }
}

/**
 * Process messages that exhausted retries and landed in
 * `learn-mcp-step-12-order-imports-dlq` so their rows are marked failed
 * and the parent import can finish instead of staying pending forever.
 */
export async function handleOrderImportsDlqBatch(
  batch: MessageBatch<unknown>,
  env: Env,
): Promise<void> {
  for (const message of batch.messages) {
    const parsed = orderImportBatchMessageSchema.safeParse(message.body);
    if (!parsed.success) {
      message.ack();
      continue;
    }

    const msg = parsed.data;
    const { orgId } = msg.tenant;

    try {
      const tenantCtx = await resolveTenantRouting(env.DB, orgId);
      await forTenant(tenantCtx, async (client) => {
        const impRes = await client.query<{
          status: string;
          total_rows: number;
        }>(
          `SELECT status, total_rows
           FROM public.imports
           WHERE org_id = $1 AND import_id = $2
           LIMIT 1;`,
          [orgId, msg.importId],
        );

        if (impRes.rows.length === 0 || impRes.rows[0].status === "refused") {
          return;
        }

        for (const row of msg.rows) {
          await recordFailedRow(
            client,
            orgId,
            msg.importId,
            row.rowNumber,
            "Batch exhausted all queue retries and was moved to the dead-letter queue.",
          );
        }

        await refreshImportStatus(
          client,
          orgId,
          msg.importId,
          impRes.rows[0].total_rows,
        );
      });

      message.ack();
    } catch (err) {
      console.error("DLQ consumer error; retrying:", err);
      message.retry({ delaySeconds: 30 });
    }
  }
}
