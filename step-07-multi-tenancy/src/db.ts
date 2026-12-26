import { env } from "cloudflare:workers";
import { Client } from "pg";
import type { TenantContext } from "./tenant";

interface HyperdriveLike {
  connectionString: string;
}

/**
 * Tenant router: resolve the Postgres connection string for a verified tenant.
 * - Shared-tier tenants route through the shared HYPERDRIVE binding (with RLS).
 * - Enterprise-tier tenants route through their dedicated Hyperdrive binding
 *   (e.g., HYPERDRIVE_ENTERPRISE), or fallback to DATABASE_URL_ENTERPRISE in local tests.
 * Tool code never inspects `ctx.tier` or selects a connection directly.
 */
export function getConnectionStringForTenant(
  ctx?: Pick<TenantContext, "orgId" | "tier" | "dbBinding">,
  workerEnv: Record<string, unknown> = env as unknown as Record<string, unknown>,
): string {
  if (ctx?.tier === "enterprise") {
    const bindingName = ctx.dbBinding || "HYPERDRIVE_ENTERPRISE";
    const dedicated = workerEnv[bindingName] as HyperdriveLike | undefined;
    if (dedicated?.connectionString) {
      return dedicated.connectionString;
    }

    const enterpriseEnvKey =
      bindingName === "HYPERDRIVE_ENTERPRISE"
        ? "DATABASE_URL_ENTERPRISE"
        : `DATABASE_URL_${bindingName}`;
    const fallbackUrl =
      (workerEnv[enterpriseEnvKey] as string | undefined) ??
      (workerEnv.DATABASE_URL_ENTERPRISE as string | undefined);
    if (fallbackUrl) {
      return fallbackUrl;
    }

    // If no separate enterprise binding is configured yet in local dev, fall back
    // to the shared connection string so RLS still protects the transaction.
  }

  const sharedHyperdrive = workerEnv.HYPERDRIVE as HyperdriveLike | undefined;
  const conn =
    sharedHyperdrive?.connectionString ??
    (workerEnv.DATABASE_URL as string | undefined) ??
    "";
  if (!conn) {
    throw new Error("Neither HYPERDRIVE nor DATABASE_URL is configured.");
  }
  return conn;
}

/**
 * Backward-compatible helper for scripts or non-tenant callers.
 */
export function getConnectionString(
  workerEnv: Record<string, unknown> = env as unknown as Record<string, unknown>,
): string {
  return getConnectionStringForTenant(undefined, workerEnv);
}

/**
 * Create a Postgres Client with an error listener attached so dropped
 * connections are logged instead of crashing the Worker request.
 */
export function createPgClient(connectionString: string): Client {
  const client = new Client({ connectionString });
  client.on("error", (err: Error) => {
    console.error("Postgres client error:", err);
  });
  return client;
}

/**
 * Open a short-lived Postgres connection, run a callback, and close it cleanly.
 */
export async function withPgClient<T>(
  connectionString: string,
  fn: (client: Client) => Promise<T>,
): Promise<T> {
  if (!connectionString) {
    throw new Error("DATABASE_URL is not configured.");
  }

  const client = createPgClient(connectionString);
  await client.connect();
  try {
    return await fn(client);
  } finally {
    try {
      await client.end();
    } catch (err) {
      console.error("Error closing Postgres client:", err);
    }
  }
}

/**
 * Run a database callback inside a transaction scoped to the verified caller's
 * company. Routes to either the shared or dedicated tenant database and sets
 * transaction-local `app.tenant_id` so pooled Hyperdrive connections never leak state.
 */
export async function forTenant<T>(
  ctx: Pick<TenantContext, "orgId"> &
    Partial<Pick<TenantContext, "tier" | "dbBinding">>,
  fn: (client: Client) => Promise<T>,
  connectionString?: string,
): Promise<T> {
  if (!ctx.orgId) {
    throw new Error("Tenant orgId is required.");
  }

  const resolvedConn =
    connectionString ??
    getConnectionStringForTenant({
      orgId: ctx.orgId,
      tier: ctx.tier ?? "shared",
      dbBinding: ctx.dbBinding ?? "HYPERDRIVE",
    });

  return withPgClient(resolvedConn, async (client) => {
    await client.query("BEGIN");
    try {
      await client.query("SELECT set_config('app.tenant_id', $1, true)", [
        ctx.orgId,
      ]);
      const result = await fn(client);
      await client.query("COMMIT");
      return result;
    } catch (err) {
      try {
        await client.query("ROLLBACK");
      } catch (rollbackErr) {
        console.error("Error rolling back Postgres transaction:", rollbackErr);
      }
      throw err;
    }
  });
}
