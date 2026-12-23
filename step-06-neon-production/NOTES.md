# Step 06 notes: Production Data Tools on Neon: Hyperdrive, Writes and Row-Level Security

Live server: https://learn-mcp-step-06.muhammadshariq.workers.dev/mcp
Route: On my own
Hours: at home 2 · total 2

## What I built and how to run it

Upgraded the Step 05 Neon sales MCP server (`learn-mcp-step-06`) for production data access:
- **Neon branches & least-privilege role:** `step-06` (production) and `step-06-dev` (local dev), plus a `mcp_connector` role created via SQL migration (`0005_connector_role.sql`) with `NOBYPASSRLS` and `SELECT, INSERT, UPDATE, DELETE` only on the 5 business tables (`TRUNCATE` and `staging` revoked).
- **Cloudflare Hyperdrive:** Bound `HYPERDRIVE` (`65a58d572f68478d9361f9cdc9594bdc`) with query caching disabled (`"caching": { "disabled": true }`), and removed the temporary `DATABASE_URL` Worker secret.
- **New production tools:** `list_orders` (date/customer/product filters + keyset cursor pagination), `get_sales_summary` (totals by month, product, or customer), and `create_order` (strict Zod validation + single transaction copying `products.catalog_price` into `order_items.unit_price`).
- **Forced Row-Level Security (RLS):** `ENABLE` + `FORCE ROW LEVEL SECURITY` on all 5 business tables (`0006_row_level_security.sql`) using `current_setting('app.tenant_id', true)` (failing closed when unset), with every tool running inside `forTenant(ctx, fn)` (`set_config('app.tenant_id', $1, true)`).

Commands:
```powershell
npm run db:migrate
npm run typecheck
npm test
npm run deploy
```

## My decisions

- **Hyperdrive caching disabled:** Kept query caching off because Hyperdrive caches by SQL text without seeing transaction-local `app.tenant_id`, which could otherwise serve one company's cached rows to another.
- **SQL-created connector role:** Created `mcp_connector` in `0005_connector_role.sql` with `NOBYPASSRLS` instead of the Neon console (which adds `neon_superuser` / `BYPASSRLS`), and added `0007_grant_connector_to_owner.sql` so local tests can run `SET LOCAL ROLE mcp_connector` without giving `mcp_connector` owner privileges.
- **Local Hyperdrive config:** Configured `cloudflare.config.ts` to read `CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE` from `.dev.vars` so no database password is ever written into `cloudflare.config.ts`.

## Planted-bug checks (which check catches which bug)

1. **`WITH CHECK (true)` on `public.categories`:** Caught by the **data-matrix and fail-closed tests** in `test/rls-and-production.test.ts`—the spoofed cross-tenant `INSERT` resolved instead of throwing, and failed the test until `WITH CHECK (org_id = current_setting('app.tenant_id', true))` was restored.
2. **Query outside `forTenant` (no `set_config`):** Under `mcp_connector` (`NOBYPASSRLS`), `current_setting('app.tenant_id', true)` returns `NULL`, so RLS fails closed (0 rows visible, writes rejected) and the **data-matrix / tool tests** fail.
3. **Missing `WHERE org_id = $1` in `list_orders`:** Under `mcp_connector` + `forTenant`, RLS still hides other companies' rows so the data-matrix test alone would not catch a missing `WHERE org_id` clause; the **query-level `org_id` check** in `test/rls-and-production.test.ts` catches it directly.

## Cross-client testing

- Tested the live `/mcp` server (`https://learn-mcp-step-06.muhammadshariq.workers.dev/mcp`) via Hyperdrive in **Claude** (`claude1.png`–`claude4.png`) and **ChatGPT** (`chatgpt1.png`–`chatgpt4.png`), verifying `list_orders` cursor pagination, `get_sales_summary`, and transactional `create_order`.

## Practice

Practice: 1 _, 2 _, 3 _, 4 _, 5 _, 6 _, 7 _, 8 _, 9 _, 10 _, 11 _, 12 _, 13 _, 14 _, 15 _

## Reflection

- What I learned: in this step we upgraded our mcp from simple database to a fast step using neon pooled connections so small mcp tools don't go with calling full postgre. we also added row level security so one company cannot make changes to another companies data. mcp_connector role help read/write business data without making changes in the schema. 
- What was hard, and how you got past it: when migrating the data from step 05 for organization i was accidentally using the step-06-dev branch connection instead of the prodution url then antigravity guided me for that and then we successfully migrated data and tested the mcp in both platforms. 
- What I will learn next on your own: how much this fast pooling connection can we go with different mcp tools, like with once that take time to be called and display output. 
