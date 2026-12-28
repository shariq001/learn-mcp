# Multi-Tenancy Architecture Decision (`TENANCY.md`)

## 1. Isolation Models Comparison

| Dimension | Shared Schema + RLS (Pool) | Schema per Tenant (Bridge) | Database / Neon Project per Tenant (Silo) |
| --- | --- | --- | --- |
| **Isolation** | Logical isolation via `org_id` + PostgreSQL Row-Level Security (`FORCE ROW LEVEL SECURITY` + `NOBYPASSRLS`) + transaction-local `set_config('app.tenant_id', $1, true)`. | Namespace isolation per Postgres schema (`tenant_<id>.orders`). Still shares the same Postgres instance, roles, and connection pool. | Physical/database isolation: each enterprise tenant has its own Neon database (and its own Hyperdrive config). |
| **Cost** | Lowest. One database, one Hyperdrive config, shared compute and storage. | Medium. One database, but catalog metadata and connection overhead grow with tenant count. | Highest. Separate Hyperdrive config and database/compute resources per enterprise tenant. |
| **Migrations** | Run once per database. Fast and atomic. | Must iterate and apply migrations across *N* schemas (e.g., 800 schemas = 800 migration runs); partial failures are harder to recover. | Must iterate across the shared DB + each dedicated enterprise DB via a unified migration script. Manageable when only enterprise-tier customers get dedicated DBs. |
| **Noisy Neighbours** | Shared compute/IOPS; mitigated with per-company rate limits, pagination, and moving heavy/enterprise tenants to dedicated DBs. | Shared compute/IOPS on the same Postgres cluster; one tenant's heavy query still affects others. | Dedicated Neon compute/storage isolates heavy workloads from shared-tier customers. |
| **Backups & Restore** | Point-in-time recovery (PITR) restores the whole database; restoring a single tenant requires selective export/import. | Schema-level `pg_dump` is possible, though PITR still operates at the cluster level. | Clean per-tenant backup, restore, and deletion (critical for offboarding and compliance). |
| **Compliance** | Meets standard SaaS security requirements, but some enterprise contracts forbid co-mingled tables. | Rarely satisfies strict "dedicated database" compliance clauses since data still lives in one database. | Satisfies strict contractual, regulatory, and data-residency requirements. |

---

## 2. Decision

- **Default (`shared` tier):** **Shared schema with Row-Level Security (RLS)** on Neon, accessed through the shared Hyperdrive binding (`HYPERDRIVE`). Every business table carries `org_id`, enforces `FORCE ROW LEVEL SECURITY`, and every query runs inside `forTenant(ctx, ...)` which sets `app.tenant_id` transaction-locally (`SET LOCAL` / `set_config(..., true)`).
- **Enterprise (`enterprise` tier):** **Dedicated Neon database** per enterprise company, accessed through its own Hyperdrive binding (e.g., `HYPERDRIVE_ENTERPRISE`), registered in the `tenants` table (`org_id`, `tier`, `db_binding`).
- **Uniform Data Layer:** Tools, resources, and prompts never inspect `ctx.tier` or pick a connection string. They call the tenant router (`forTenant(ctx, fn)`), which routes `shared` vs `enterprise` transparently and applies the exact same numbered migrations to every database.

---

## 3. Audit: Where This Server Touches Company Data

| Surface | Component / Location | How It Gets `TenantContext` |
| --- | --- | --- |
| **Auth & Token Verification** | `src/index.ts` (`/mcp`) + `src/tenant.ts` (`resolveTenantContext`) | Extracts `sub` (`userId`) and `org_id` (`orgId`) from the verified Better Auth JWT claims (never from tool inputs). Re-queries D1 `member` and `tenants` on **every request** to verify live membership, current role, and tier (`shared` \| `enterprise`). |
| **MCP Server & Request Context** | `src/server.ts` (`getRequiredTenant`) | Reads the verified `TenantContext` from `getMcpAuthContext()?.props` via `AsyncLocalStorage` (never module-level state). |
| **Tools — Company & Members** | `list_company_members`, `list_my_companies`, `get_company_settings`, `update_company_settings`, `invite_member`, `remove_member` | Receive `TenantContext` from `getRequiredTenant()`. Admin-only tools enforce `ctx.role === "admin"` before touching D1, KV, or Neon. |
| **Tools — Sales & Schema** | `src/sales-tools.ts` (`describe_schema`, `answer_business_question`, `compare_designs`, `list_orders`, `get_sales_summary`, `create_order`) | Receive `TenantContext` from `getRequiredTenant()` and execute all SQL inside `forTenant(ctx, ...)`, which routes to the tenant's DB and sets `app.tenant_id` per transaction. No tool accepts `org_id` or `user_id` as input. |
| **Resources & Prompts** | `src/server.ts` (if/when registered) | Any resource or prompt handler reads `getRequiredTenant()` and scopes URIs, queries, and responses to `ctx.orgId`. |
| **Workers KV** | `KV` binding (company settings cache) | All keys are built with `tenantKey(ctx, "settings")` → `org:<orgId>:settings`. No unscoped KV keys are allowed. |
| **Future Background Work** | `src/tenant.ts` (`tenantObjectName`, `TenantEnvelope`) | Durable Objects use `tenantObjectName(ctx, name)` (`org:<orgId>:<name>`); Queues, Workflows, Tasks, and Events carry `TenantEnvelope` (`{ orgId, userId, requestId }`) and re-check membership/role at execution time. |
| **Logs & Errors** | `console.error` / tool error responses | Log entries include `orgId` and `requestId` where relevant without leaking secrets or another tenant's data. |

---

## 4. Invitations & Email Limitation

*(Updated in Step 7 implementation: the server sends no email, so `invite_member` records the invitation via Better Auth's organization schema/adapter and returns an invitation link/token; `accept-invitation` on the server verifies that the signed-in user's verified email matches the invitation email before adding them to the organization.)*

---

## 5. Cross-Tenant Isolation Test Results

Ran `npm test` (`vitest run` inside `@cloudflare/vitest-plugin`) and `npm run typecheck` (`cf workers types && tsc`):

- **Typecheck:** Passed with 0 errors.
- **Test Files:** 4 passed (`test/tenancy/isolation.test.ts`, `test/auth-and-isolation.test.ts`, `test/sales-tools.test.ts`, `test/rls-and-production.test.ts`).
- **Tests:** 22 passed, 0 failed.
- **Verified in `test/tenancy/isolation.test.ts`:**
  - `tenantKey`, `tenantObjectName`, and `createTenantEnvelope` build tenant-scoped names and reject empty/colon segments.
  - `getConnectionStringForTenant` routes `shared` tenants to `HYPERDRIVE` and `enterprise` tenants to their dedicated `dbBinding` (`HYPERDRIVE_ENTERPRISE`).
  - `resolveTenantContext` resolves live `tier` and `role` from D1.
  - No MCP tool exposes `org_id`, `orgId`, `user_id`, or `userId` in its input schema.
  - Workers KV settings cache (`org:<orgId>:settings`) is isolated between Company A (`shared`) and Company B (`enterprise`).
  - Switching to a company the user does not belong to via `/api/auth/organization/set-active` is rejected.
  - Querying `public.customers` inside `forTenant(companyA, ...)` with `SET LOCAL ROLE mcp_connector` and **no `WHERE` clause** returns zero rows belonging to Company B (RLS blocks cross-tenant reads).
  - Accepting an invitation with a mismatched email via `/api/invitations/accept` returns `403`.
  - A `member` calling admin-only `update_company_settings` receives a `403` tool error.
  - Removing a member via `remove_member` causes their existing OAuth token to be rejected with `403` on their very next `/mcp` request.
