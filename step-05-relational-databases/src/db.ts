import { Client } from "pg";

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
