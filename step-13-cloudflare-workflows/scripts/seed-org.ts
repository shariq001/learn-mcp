import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { Client } from "pg";

function loadDatabaseUrl(): string {
  if (process.env.DATABASE_URL) {
    return process.env.DATABASE_URL;
  }

  const devVarsPath = resolve(process.cwd(), ".dev.vars");
  if (existsSync(devVarsPath)) {
    const raw = readFileSync(devVarsPath, "utf8");
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      const eqIdx = trimmed.indexOf("=");
      if (eqIdx === -1) continue;
      const key = trimmed.slice(0, eqIdx).trim();
      let value = trimmed.slice(eqIdx + 1).trim();
      if (
        (value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'"))
      ) {
        value = value.slice(1, -1);
      }
      if (key === "DATABASE_URL" && value) {
        return value;
      }
    }
  }

  throw new Error(
    "DATABASE_URL is not set in the environment or in .dev.vars.",
  );
}

function getTargetOrgId(): string {
  const orgFlagIdx = process.argv.indexOf("--org");
  const fromFlag = orgFlagIdx !== -1 ? process.argv[orgFlagIdx + 1] : undefined;
  const orgId = (fromFlag ?? process.env.ORG_ID ?? "").trim();

  if (!orgId) {
    throw new Error(
      "Usage: npm run db:seed -- --org <your-org-id> (or set ORG_ID).",
    );
  }
  if (orgId === "demo-org") {
    throw new Error("Target org_id must not be 'demo-org'.");
  }
  return orgId;
}

function getSourceOrgId(): string {
  const fromIdx = process.argv.indexOf("--from");
  const fromFlag = fromIdx !== -1 ? process.argv[fromIdx + 1] : undefined;
  return (fromFlag ?? "demo-org").trim() || "demo-org";
}

export async function seedOrgFromDemo(
  connectionString: string,
  targetOrgId: string,
  sourceOrgId = "demo-org",
): Promise<void> {
  const client = new Client({ connectionString });
  client.on("error", (err: Error) => {
    console.error("Postgres seed client error:", err);
  });

  await client.connect();
  try {
    await client.query("BEGIN");

    // FORCE ROW LEVEL SECURITY applies to the table owner too, so set app.tenant_id
    // to 'demo-org' while reading the template rows.
    await client.query("SELECT set_config('app.tenant_id', 'demo-org', true)");

    const categories = await client.query<{ category_id: string; name: string }>(
      "SELECT category_id, name FROM public.categories WHERE org_id = 'demo-org'",
    );
    const customers = await client.query<{
      customer_id: string;
      name: string;
      email: string;
      city: string;
    }>(
      "SELECT customer_id, name, email, city FROM public.customers WHERE org_id = 'demo-org'",
    );
    const products = await client.query<{
      product_id: string;
      category_id: string;
      name: string;
      catalog_price: string;
      description: string | null;
      description_embedding: string | null;
    }>(
      "SELECT product_id, category_id, name, catalog_price, description, description_embedding::text AS description_embedding FROM public.products WHERE org_id = 'demo-org'",
    );
    const orders = await client.query<{
      order_id: string;
      customer_id: string;
      order_date: string;
    }>(
      "SELECT order_id, customer_id, order_date::text AS order_date FROM public.orders WHERE org_id = 'demo-org'",
    );
    const orderItems = await client.query<{
      order_id: string;
      product_id: string;
      quantity: number;
      unit_price: string;
    }>(
      "SELECT order_id, product_id, quantity, unit_price FROM public.order_items WHERE org_id = 'demo-org'",
    );

    // Read embedded policy documents and passages from sourceOrgId ('demo-org' or 'company-b').
    await client.query("SELECT set_config('app.tenant_id', $1, true)", [
      sourceOrgId,
    ]);
    const policyDocs = await client.query<{
      document_id: string;
      title: string;
    }>(
      "SELECT document_id, title FROM public.policy_documents WHERE org_id = $1",
      [sourceOrgId],
    );
    const policyPassages = await client.query<{
      document_id: string;
      line: number;
      content: string;
      embedding: string;
    }>(
      "SELECT document_id, line, content, embedding::text AS embedding FROM public.policy_passages WHERE org_id = $1",
      [sourceOrgId],
    );

    // Switch tenant context to targetOrgId for the inserts.
    await client.query("SELECT set_config('app.tenant_id', $1, true)", [
      targetOrgId,
    ]);

    for (const row of categories.rows) {
      await client.query(
        `INSERT INTO public.categories (org_id, category_id, name)
         VALUES ($1, $2, $3) ON CONFLICT DO NOTHING;`,
        [targetOrgId, row.category_id, row.name],
      );
    }

    for (const row of customers.rows) {
      await client.query(
        `INSERT INTO public.customers (org_id, customer_id, name, email, city)
         VALUES ($1, $2, $3, $4, $5) ON CONFLICT DO NOTHING;`,
        [targetOrgId, row.customer_id, row.name, row.email, row.city],
      );
    }

    for (const row of products.rows) {
      await client.query(
        `INSERT INTO public.products (org_id, product_id, category_id, name, catalog_price, description, description_embedding)
         VALUES ($1, $2, $3, $4, $5, $6, $7::vector) ON CONFLICT DO NOTHING;`,
        [
          targetOrgId,
          row.product_id,
          row.category_id,
          row.name,
          row.catalog_price,
          row.description,
          row.description_embedding,
        ],
      );
    }

    for (const row of orders.rows) {
      await client.query(
        `INSERT INTO public.orders (org_id, order_id, customer_id, order_date)
         VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING;`,
        [targetOrgId, row.order_id, row.customer_id, row.order_date],
      );
    }

    for (const row of orderItems.rows) {
      await client.query(
        `INSERT INTO public.order_items (org_id, order_id, product_id, quantity, unit_price)
         VALUES ($1, $2, $3, $4, $5) ON CONFLICT DO NOTHING;`,
        [targetOrgId, row.order_id, row.product_id, row.quantity, row.unit_price],
      );
    }

    for (const row of policyDocs.rows) {
      await client.query(
        `INSERT INTO public.policy_documents (org_id, document_id, title)
         VALUES ($1, $2, $3) ON CONFLICT DO NOTHING;`,
        [targetOrgId, row.document_id, row.title],
      );
    }

    for (const row of policyPassages.rows) {
      await client.query(
        `INSERT INTO public.policy_passages (org_id, document_id, line, content, embedding)
         VALUES ($1, $2, $3, $4, $5::vector) ON CONFLICT DO NOTHING;`,
        [targetOrgId, row.document_id, row.line, row.content, row.embedding],
      );
    }

    await client.query("COMMIT");
    console.log(
      `Seeded sales data + ${policyDocs.rows.length} policy docs (${policyPassages.rows.length} passages from ${sourceOrgId}) for org_id=${targetOrgId}`,
    );
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    await client.end();
  }
}

const isMain =
  process.argv[1] !== undefined &&
  resolve(process.argv[1]) === resolve(import.meta.filename);

if (isMain) {
  const databaseUrl = loadDatabaseUrl();
  const orgId = getTargetOrgId();
  const sourceOrgId = getSourceOrgId();
  await seedOrgFromDemo(databaseUrl, orgId, sourceOrgId);
}
