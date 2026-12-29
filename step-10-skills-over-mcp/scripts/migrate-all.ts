import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { runMigrations } from "./migrate.ts";

interface MigrationTarget {
  label: string;
  connectionString: string;
}

function loadEnvVars(): Record<string, string> {
  const vars: Record<string, string> = {};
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
      if (value) {
        vars[key] = value;
      }
    }
  }

  for (const [key, value] of Object.entries(process.env)) {
    if (value) {
      vars[key] = value;
    }
  }

  return vars;
}

function collectTargets(vars: Record<string, string>): MigrationTarget[] {
  const targets: MigrationTarget[] = [];
  const seen = new Set<string>();

  const addTarget = (label: string, conn: string | undefined) => {
    const trimmed = conn?.trim();
    if (!trimmed || seen.has(trimmed)) return;
    seen.add(trimmed);
    targets.push({ label, connectionString: trimmed });
  };

  addTarget("shared (DATABASE_URL)", vars.DATABASE_URL);

  for (const [key, value] of Object.entries(vars)) {
    if (key.startsWith("DATABASE_URL_")) {
      addTarget(key, value);
    }
  }

  if (vars.TENANT_DATABASE_URLS) {
    const extra = vars.TENANT_DATABASE_URLS.split(",");
    extra.forEach((url, idx) => {
      addTarget(`TENANT_DATABASE_URLS[${idx}]`, url);
    });
  }

  return targets;
}

async function main() {
  const vars = loadEnvVars();
  const targets = collectTargets(vars);

  if (targets.length === 0) {
    throw new Error(
      "No database targets found. Set DATABASE_URL (and optional DATABASE_URL_* / TENANT_DATABASE_URLS).",
    );
  }

  for (const target of targets) {
    const applied = await runMigrations(target.connectionString);
    if (applied.length === 0) {
      console.log(`[${target.label}] up to date (0 new migrations).`);
    } else {
      console.log(
        `[${target.label}] applied ${applied.length} migration(s): ${applied.join(", ")}`,
      );
    }
  }
}

if (import.meta.main) {
  main().catch((err) => {
    console.error("Multi-tenant migration failed:", err);
    process.exitCode = 1;
  });
}
