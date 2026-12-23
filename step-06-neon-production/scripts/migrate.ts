import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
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

export async function runMigrations(
  connectionString: string,
  migrationsDir = resolve(process.cwd(), "db/migrations"),
): Promise<string[]> {
  const client = new Client({ connectionString });
  client.on("error", (err: Error) => {
    console.error("Postgres migration client error:", err);
  });

  await client.connect();
  const newlyApplied: string[] = [];

  try {
    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        filename TEXT PRIMARY KEY,
        applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
      );
    `);

    const appliedResult = await client.query<{ filename: string }>(
      "SELECT filename FROM schema_migrations ORDER BY filename;",
    );
    const applied = new Set(appliedResult.rows.map((r) => r.filename));

    if (!existsSync(migrationsDir)) {
      return newlyApplied;
    }

    const files = readdirSync(migrationsDir)
      .filter((f) => f.endsWith(".sql"))
      .sort();

    for (const file of files) {
      if (applied.has(file)) {
        continue;
      }

      const sql = readFileSync(join(migrationsDir, file), "utf8");
      await client.query("BEGIN");
      try {
        await client.query(sql);
        await client.query(
          "INSERT INTO schema_migrations (filename) VALUES ($1);",
          [file],
        );
        await client.query("COMMIT");
        newlyApplied.push(file);
        console.log(`Applied migration: ${file}`);
      } catch (err) {
        await client.query("ROLLBACK");
        throw new Error(`Migration ${file} failed: ${(err as Error).message}`, {
          cause: err,
        });
      }
    }

    return newlyApplied;
  } finally {
    await client.end();
  }
}

const isDirectRun =
  process.argv[1] &&
  resolve(process.argv[1]) === resolve(import.meta.filename);

if (isDirectRun) {
  const url = loadDatabaseUrl();
  const applied = await runMigrations(url);
  if (applied.length === 0) {
    console.log("No new migrations to apply.");
  } else {
    console.log(`Done. Applied ${applied.length} migration(s).`);
  }
}
