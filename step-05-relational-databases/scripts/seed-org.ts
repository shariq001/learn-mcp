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
      const value = trimmed.slice(eqIdx + 1).trim();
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

export async function seedOrgFromDemo(
  connectionString: string,
  targetOrgId: string,
): Promise<void> {
  const client = new Client({ connectionString });
  client.on("error", (err: Error) => {
    console.error("Postgres seed client error:", err);
  });

  await client.connect();
  try {
    await client.query("BEGIN");

    await client.query(
      `INSERT INTO public.categories (org_id, category_id, name)
       SELECT $1, category_id, name
       FROM public.categories
       WHERE org_id = 'demo-org'
       ON CONFLICT DO NOTHING;`,
      [targetOrgId],
    );

    await client.query(
      `INSERT INTO public.customers (org_id, customer_id, name, email, city)
       SELECT $1, customer_id, name, email, city
       FROM public.customers
       WHERE org_id = 'demo-org'
       ON CONFLICT DO NOTHING;`,
      [targetOrgId],
    );

    await client.query(
      `INSERT INTO public.products (org_id, product_id, category_id, name, catalog_price)
       SELECT $1, product_id, category_id, name, catalog_price
       FROM public.products
       WHERE org_id = 'demo-org'
       ON CONFLICT DO NOTHING;`,
      [targetOrgId],
    );

    await client.query(
      `INSERT INTO public.orders (org_id, order_id, customer_id, order_date)
       SELECT $1, order_id, customer_id, order_date
       FROM public.orders
       WHERE org_id = 'demo-org'
       ON CONFLICT DO NOTHING;`,
      [targetOrgId],
    );

    await client.query(
      `INSERT INTO public.order_items (org_id, order_id, product_id, quantity, unit_price)
       SELECT $1, order_id, product_id, quantity, unit_price
       FROM public.order_items
       WHERE org_id = 'demo-org'
       ON CONFLICT DO NOTHING;`,
      [targetOrgId],
    );

    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    await client.end();
  }
}

const isDirectRun =
  process.argv[1] &&
  resolve(process.argv[1]) === resolve(import.meta.filename);

if (isDirectRun) {
  const url = loadDatabaseUrl();
  const orgId = getTargetOrgId();
  await seedOrgFromDemo(url, orgId);
  console.log(`Seeded demo sales data into company '${orgId}'.`);
}
