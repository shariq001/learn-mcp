# Step 07 notes: Multi-Tenant MCP Servers and Databases

Live server: https://learn-mcp-step-07.muhammadshariq.workers.dev/mcp
Route: On my own
Hours: at home 2 · total 2

## What I built and how to run it

Upgraded the Step 06 sales MCP server (`learn-mcp-step-07`) into a full multi-tenant architecture serving multiple companies from one deployment:
- **Tenancy architecture decision (`TENANCY.md`):** Compared shared schema with RLS, schema per tenant, and database per tenant, and audited every surface that touches company data.
- **Tenant context & scoped helpers (`src/tenant.ts`):** `resolveTenantContext` extracts `{ orgId, userId, role, tier, dbBinding }` from the verified OAuth token and re-checks live D1 membership, role, and tier on every request (no tool accepts `org_id` or `user_id`). Added `tenantKey()`, `tenantObjectName()`, and `createTenantEnvelope()` (`TenantEnvelope`).
- **Tenant router & multi-DB migrations (`src/db.ts`, `migrations/0004_tenants.sql`, `scripts/migrate-all.ts`):** Routes `shared`-tier companies through `HYPERDRIVE` with transaction-local RLS, and `enterprise`-tier companies through their dedicated Hyperdrive binding (`HYPERDRIVE_ENTERPRISE`). Added `npm run db:migrate:all` to migrate all configured tenant databases together.
- **Company management & KV-cached settings (`src/company-tools.ts`, `db/migrations/0008_company_settings.sql`, `src/pages.ts`, `src/index.ts`):** Added `list_my_companies`, `get_company_settings` (cached in Workers KV `learn-mcp-step-07-kv` under `org:<orgId>:settings`), admin-only `update_company_settings` (clears KV cache), `invite_member`, `remove_member`, and `/accept-invitation` + `POST /api/invitations/accept` (verifying signed-in user email matches the invitation).
- **Cross-tenant isolation suite (`test/tenancy/isolation.test.ts`):** Verifies unit helpers, router logic, no `org_id`/`user_id` tool inputs, KV cache isolation, RLS blocking reads with `WHERE` omitted, company-switch refusal, invitation email mismatch (`403`), member role enforcement (`403`), and immediate token rejection after `remove_member` (`403`).

Commands:
```powershell
npm run db:migrate:all
npm run typecheck
npm test
npm run deploy
```

## My decisions

- **Shared schema + RLS by default, dedicated Neon DB for enterprise:** Keeps cost and migration overhead low for standard customers while supporting strict contractual/compliance isolation for enterprise tenants behind one `forTenant(ctx, ...)` router—so tool code never knows which tier it uses.
- **Live D1 membership/role check on every request:** Rather than trusting JWT claims until expiry, `resolveTenantContext` queries D1 `member` and `tenants` on every `/mcp` call so removed or demoted users lose access on their very next request.
- **No `switch_company` tool:** A token speaks for one company for its entire lifetime; users belong to multiple companies via Better Auth organizations and reconnect via `/select-company` to switch.
- **Fixed `/login?redirect=...` handling (`src/pages.ts`):** Separated local `?redirect=/accept-invitation?...` redirects from OAuth `oauth_query` parameters so new invitees signing up from an invitation link don't trigger `invalid_signature`.

## Cross-client testing

- Tested the live `/mcp` server (`https://learn-mcp-step-07.muhammadshariq.workers.dev/mcp`) in **Claude** (`claude.png`, `claude1.png`–`claude3.png`) and **ChatGPT** (`chatgpt.png`, `chatgpt1.png`–`chatgpt2.png`), verifying per-company isolation, admin-only settings updates, invitation acceptance, member refusal/removal, and multi-company switching.

## Practice

Practice: 1 _, 2 _, 3 _, 4 _, 5 _, 6 _, 7 _, 8 _, 9 _, 10 _, 11 _, 12 _, 13 _, 14 _, 15 _

## Reflection

- What I learned: We built now that our mcp can server multiple companies at the same time with each companies security and admin powers to admin no members can use them and admin having right to remove or add member and everything updates simultaneously. Also no company excess other companies data.
- What was hard, and how you got past it: As such i didn't faced any difficutly yet i was confused with member A and member B when testing the mcp in both platforms so made claude member A (Admin) and chatgpt member B for real time testing for their boundaries and tools scope. 
- What I will learn next on your own: how we can go up with Enterprise companies own identity linking. 
