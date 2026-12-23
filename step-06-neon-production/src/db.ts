import { env } from "cloudflare:workers";
import { Client } from "pg";

/**
 * Resolve the Postgres connection string, preferring Hyperdrive when bound
 * and falling back to DATABASE_URL during local setup or transition.
 */
export function getConnectionString(workerEnv: {
  HYPERDRIVE?: { connectionString: string };
  DATABASE_URL?: string;
} = env): string {
  const conn = workerEnv.HYPERDRIVE?.connectionString ?? workerEnv.DATABASE_URL ?? "";
  if (!conn) {
    throw new Error("Neither HYPERDRIVE nor DATABASE_URL is configured.");
  }
  return conn;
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
 * company. Uses transaction-local set_config('app.tenant_id', $1, true) so a
 * pooled Hyperdrive connection never leaks tenant state across requests.
 */
export async function forTenant<T>(
  ctx: { orgId: string },
  fn: (client: Client) => Promise<T>,
  connectionString: string = getConnectionString(),
): Promise<T> {
  if (!ctx.orgId) {
    throw new Error("Tenant orgId is required.");
  }

  return withPgClient(connectionString, async (client) => {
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
