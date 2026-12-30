import {
  WorkflowEntrypoint,
  type WorkflowEvent,
  type WorkflowStep,
} from "cloudflare:workers";
import { forTenant } from "./db";
import type { TenantContext, TenantEnvelope, TenantTier } from "./tenant";

export const SALES_REPORT_APPROVAL_EVENT = "sales-report-approval";
export const ORDERS_PAGE_SIZE = 100;

export interface SalesReportWorkflowParams {
  envelope: TenantEnvelope;
  year: number;
  reportId: string;
}

export interface ApprovalEventPayload {
  approverUserId: string;
  approverOrgId: string;
  note: string | null;
  approvedAt: string;
}

export interface OrderLineRow {
  orderId: string;
  orderDate: string;
  customerId: string;
  customerName: string;
  productId: string;
  productName: string;
  quantity: number;
  lineTotalCents: number;
}

export interface SalesReportSummary {
  year: number;
  totalOrders: number;
  totalRevenueCents: number;
  byMonth: Array<{ month: string; orders: number; revenueCents: number }>;
  byProduct: Array<{
    productId: string;
    productName: string;
    quantity: number;
    revenueCents: number;
  }>;
  byCustomer: Array<{
    customerId: string;
    customerName: string;
    orders: number;
    revenueCents: number;
  }>;
}

export interface AuthorityCheckResult {
  allowed: boolean;
  reason?: string;
}

/**
 * Resolve tenant database routing from D1 without trusting any caller-supplied tier.
 */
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
      .first<{ tier: string; db_binding: string }>();
    if (row) {
      tier = row.tier === "enterprise" ? "enterprise" : "shared";
      dbBinding = row.db_binding?.trim() || "HYPERDRIVE";
    }
  } catch {
    // Default to shared tier if tenants table is not yet initialized.
  }
  return { orgId, tier, dbBinding };
}

/**
 * Re-check in D1 at publish time that the starter is still an active member
 * and the approver is still an admin (or owner) of the company.
 */
export async function verifyPublishAuthority(
  db: D1Database,
  orgId: string,
  starterUserId: string,
  approverUserId: string,
): Promise<AuthorityCheckResult> {
  const starter = await db
    .prepare(
      "SELECT role FROM member WHERE organizationId = ? AND userId = ? LIMIT 1",
    )
    .bind(orgId, starterUserId)
    .first<{ role: string }>();

  if (!starter) {
    return {
      allowed: false,
      reason: "Report starter is no longer a member of this company.",
    };
  }

  const approver = await db
    .prepare(
      "SELECT role FROM member WHERE organizationId = ? AND userId = ? LIMIT 1",
    )
    .bind(orgId, approverUserId)
    .first<{ role: string }>();

  if (!approver) {
    return {
      allowed: false,
      reason: "Approver is no longer a member of this company.",
    };
  }

  if (approver.role !== "admin" && approver.role !== "owner") {
    return {
      allowed: false,
      reason: `Approver role "${approver.role}" is no longer permitted to publish reports (admin required).`,
    };
  }

  return { allowed: true };
}

/**
 * Pure summary computation over fetched order lines (idempotent across retries).
 */
export function computeSalesReportSummary(
  year: number,
  lines: OrderLineRow[],
): SalesReportSummary {
  const distinctOrders = new Set<string>();
  const monthMap = new Map<string, { orders: Set<string>; revenueCents: number }>();
  const productMap = new Map<
    string,
    { productId: string; productName: string; quantity: number; revenueCents: number }
  >();
  const customerMap = new Map<
    string,
    { customerId: string; customerName: string; orders: Set<string>; revenueCents: number }
  >();

  let totalRevenueCents = 0;

  for (const line of lines) {
    distinctOrders.add(line.orderId);
    totalRevenueCents += line.lineTotalCents;

    const month = line.orderDate.slice(0, 7);
    const monthEntry = monthMap.get(month) ?? {
      orders: new Set<string>(),
      revenueCents: 0,
    };
    monthEntry.orders.add(line.orderId);
    monthEntry.revenueCents += line.lineTotalCents;
    monthMap.set(month, monthEntry);

    const prodEntry = productMap.get(line.productId) ?? {
      productId: line.productId,
      productName: line.productName,
      quantity: 0,
      revenueCents: 0,
    };
    prodEntry.quantity += line.quantity;
    prodEntry.revenueCents += line.lineTotalCents;
    productMap.set(line.productId, prodEntry);

    const custEntry = customerMap.get(line.customerId) ?? {
      customerId: line.customerId,
      customerName: line.customerName,
      orders: new Set<string>(),
      revenueCents: 0,
    };
    custEntry.orders.add(line.orderId);
    custEntry.revenueCents += line.lineTotalCents;
    customerMap.set(line.customerId, custEntry);
  }

  return {
    year,
    totalOrders: distinctOrders.size,
    totalRevenueCents,
    byMonth: Array.from(monthMap.entries())
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([month, v]) => ({
        month,
        orders: v.orders.size,
        revenueCents: v.revenueCents,
      })),
    byProduct: Array.from(productMap.values()).sort(
      (a, b) => b.revenueCents - a.revenueCents,
    ),
    byCustomer: Array.from(customerMap.values())
      .map((c) => ({
        customerId: c.customerId,
        customerName: c.customerName,
        orders: c.orders.size,
        revenueCents: c.revenueCents,
      }))
      .sort((a, b) => b.revenueCents - a.revenueCents),
  };
}

/**
 * Durable Cloudflare Workflow for generating, reviewing, and publishing
 * a company's year-end sales report.
 */
export class SalesReportWorkflow extends WorkflowEntrypoint<
  Env,
  SalesReportWorkflowParams
> {
  override async run(
    event: WorkflowEvent<SalesReportWorkflowParams>,
    step: WorkflowStep,
  ): Promise<{ status: string; reportId: string; reason?: string }> {
    const { envelope, year, reportId } = event.payload;
    const startDate = `${year}-01-01`;
    const endDate = `${year + 1}-01-01`;

    // Step 1: Ensure report row exists (idempotent via ON CONFLICT DO NOTHING).
    await step.do("init-report-record", async () => {
      const tenant = await resolveTenantRouting(this.env.DB, envelope.orgId);
      await forTenant(tenant, async (client) => {
        await client.query(
          `INSERT INTO public.sales_reports (
             org_id, report_id, started_by, year, status, current_step
           )
           VALUES ($1, $2, $3, $4, 'running', 'counting_orders')
           ON CONFLICT (org_id, report_id) DO NOTHING;`,
          [envelope.orgId, reportId, envelope.userId, year],
        );
      });
    });

    // Step 2: Count total order lines for the year to determine deterministic pages.
    const totalLines = await step.do("count-year-order-lines", async () => {
      const tenant = await resolveTenantRouting(this.env.DB, envelope.orgId);
      return forTenant(tenant, async (client) => {
        const res = await client.query<{ count: string }>(
          `SELECT COUNT(*)::text AS count
           FROM public.orders o
           INNER JOIN public.order_items oi
             ON oi.org_id = o.org_id AND oi.order_id = o.order_id
           WHERE o.org_id = $1
             AND o.order_date >= $2::date
             AND o.order_date < $3::date;`,
          [envelope.orgId, startDate, endDate],
        );
        return Number(res.rows[0]?.count ?? "0");
      });
    });

    // Step 3..N: Read orders in deterministic, idempotent pages.
    const totalPages = Math.ceil(totalLines / ORDERS_PAGE_SIZE);
    const allLines: OrderLineRow[] = [];

    for (let page = 0; page < totalPages; page++) {
      const offset = page * ORDERS_PAGE_SIZE;
      const pageLines = await step.do(
        `fetch-orders-page-${page}`,
        async () => {
          const tenant = await resolveTenantRouting(this.env.DB, envelope.orgId);
          return forTenant(tenant, async (client) => {
            const res = await client.query<{
              order_id: string;
              order_date: string;
              customer_id: string;
              customer_name: string;
              product_id: string;
              product_name: string;
              quantity: number;
              line_total_cents: string;
            }>(
              `SELECT
                 o.order_id,
                 o.order_date::text AS order_date,
                 c.customer_id,
                 c.name AS customer_name,
                 p.product_id,
                 p.name AS product_name,
                 oi.quantity,
                 ROUND(oi.quantity * oi.unit_price * 100)::bigint::text AS line_total_cents
               FROM public.orders o
               INNER JOIN public.order_items oi
                 ON oi.org_id = o.org_id AND oi.order_id = o.order_id
               INNER JOIN public.customers c
                 ON c.org_id = o.org_id AND c.customer_id = o.customer_id
               INNER JOIN public.products p
                 ON p.org_id = oi.org_id AND p.product_id = oi.product_id
               WHERE o.org_id = $1
                 AND o.order_date >= $2::date
                 AND o.order_date < $3::date
               ORDER BY o.order_date ASC, o.order_id ASC, oi.product_id ASC
               LIMIT $4 OFFSET $5;`,
              [envelope.orgId, startDate, endDate, ORDERS_PAGE_SIZE, offset],
            );

            return res.rows.map((r) => ({
              orderId: r.order_id,
              orderDate: r.order_date,
              customerId: r.customer_id,
              customerName: r.customer_name,
              productId: r.product_id,
              productName: r.product_name,
              quantity: Number(r.quantity),
              lineTotalCents: Number(r.line_total_cents),
            }));
          });
        },
      );
      allLines.push(...pageLines);
    }

    // Step N+1: Compute summaries (pure computation, idempotent).
    const summary = await step.do("compute-report-summaries", async () => {
      return computeSalesReportSummary(year, allLines);
    });

    // Step N+2: Save the draft report to Neon and mark it waiting for approval.
    await step.do("save-report-draft", async () => {
      const tenant = await resolveTenantRouting(this.env.DB, envelope.orgId);
      await forTenant(tenant, async (client) => {
        await client.query(
          `UPDATE public.sales_reports
           SET status = 'waiting_approval',
               current_step = 'waiting_approval',
               total_orders = $3,
               total_revenue_cents = $4,
               summary_json = $5::jsonb,
               updated_at = now()
           WHERE org_id = $1 AND report_id = $2;`,
          [
            envelope.orgId,
            reportId,
            summary.totalOrders,
            summary.totalRevenueCents,
            JSON.stringify(summary),
          ],
        );
      });
    });

    // Step N+3: Pause with zero CPU usage until an admin sends an approval event.
    let approval: ApprovalEventPayload;
    try {
      const eventResult = await step.waitForEvent<ApprovalEventPayload>(
        "wait-for-approval",
        {
          type: SALES_REPORT_APPROVAL_EVENT,
          timeout: "7 days",
        },
      );
      approval = eventResult.payload;
    } catch {
      const timeoutReason = "Approval timed out after 7 days.";
      await step.do("mark-approval-timeout", async () => {
        const tenant = await resolveTenantRouting(this.env.DB, envelope.orgId);
        await forTenant(tenant, async (client) => {
          await client.query(
            `UPDATE public.sales_reports
             SET status = 'refused',
                 current_step = 'refused',
                 refusal_reason = $3,
                 updated_at = now()
             WHERE org_id = $1 AND report_id = $2;`,
            [envelope.orgId, reportId, timeoutReason],
          );
        });
      });
      return { status: "refused", reportId, reason: timeoutReason };
    }

    // Step N+4: Re-check live authority in D1 right before publishing.
    return step.do("publish-report", async () => {
      if (approval.approverOrgId !== envelope.orgId) {
        const reason = "Approver company does not match report company.";
        const tenant = await resolveTenantRouting(this.env.DB, envelope.orgId);
        await forTenant(tenant, async (client) => {
          await client.query(
            `UPDATE public.sales_reports
             SET status = 'refused',
                 current_step = 'refused',
                 refusal_reason = $3,
                 updated_at = now()
             WHERE org_id = $1 AND report_id = $2;`,
            [envelope.orgId, reportId, reason],
          );
        });
        return { status: "refused", reportId, reason };
      }

      const authCheck = await verifyPublishAuthority(
        this.env.DB,
        envelope.orgId,
        envelope.userId,
        approval.approverUserId,
      );

      const tenant = await resolveTenantRouting(this.env.DB, envelope.orgId);

      if (!authCheck.allowed) {
        const reason =
          authCheck.reason ?? "Caller or approver no longer has permission.";
        await forTenant(tenant, async (client) => {
          await client.query(
            `UPDATE public.sales_reports
             SET status = 'refused',
                 current_step = 'refused',
                 refusal_reason = $3,
                 updated_at = now()
             WHERE org_id = $1 AND report_id = $2;`,
            [envelope.orgId, reportId, reason],
          );
        });
        return { status: "refused", reportId, reason };
      }

      await forTenant(tenant, async (client) => {
        await client.query(
          `UPDATE public.sales_reports
           SET status = 'published',
               current_step = 'published',
               approved_by = $3,
               approved_at = $4::timestamptz,
               published_at = now(),
               updated_at = now()
           WHERE org_id = $1 AND report_id = $2;`,
          [
            envelope.orgId,
            reportId,
            approval.approverUserId,
            approval.approvedAt,
          ],
        );
      });

      return { status: "published", reportId };
    });
  }
}
