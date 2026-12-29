import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { bindings, defineConfig, exports } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

function readLocalConnectionString(): string {
  const fromEnv =
    process.env.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE ??
    process.env.DATABASE_URL;
  if (fromEnv) return fromEnv;

  const devVarsPath = resolve(import.meta.dirname, ".dev.vars");
  if (!existsSync(devVarsPath)) {
    return "postgres://postgres:postgres@127.0.0.1:5432/postgres";
  }

  const vars: Record<string, string> = {};
  for (const line of readFileSync(devVarsPath, "utf8").split(/\r?\n/)) {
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
    vars[key] = value;
  }

  return (
    vars.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE ??
    vars.DATABASE_URL ??
    "postgres://postgres:postgres@127.0.0.1:5432/postgres"
  );
}

export default defineConfig({
  worker: {
    name: "learn-mcp-step-11",
    compatibilityDate: "2026-12-22",
    entrypoint,
    exports: {
      UserState: exports.durableObject({ storage: "sqlite" }),
    },
    env: {
      USER_STATE: bindings.durableObject({
        worker: "learn-mcp-step-11",
        exportName: "UserState",
      }),
      DB: bindings.d1({
        id: "0b52c7ad-27f2-41dd-917a-cb3baef7548b",
        name: "learn-mcp-step-11-auth",
      }),
      KV: bindings.kv({
        id: "ac12c878e848472d970aa9bf0a55e63a",
      }),
      HYPERDRIVE: bindings.hyperdrive({
        id: "e5fc65e44a034d7cb6ca941c06e2d6c1",
        dev: {
          connectionString: readLocalConnectionString(),
        },
      }),
      AI: bindings.ai(),
      BETTER_AUTH_URL: bindings.text(
        "https://learn-mcp-step-11.muhammadshariq.workers.dev",
      ),
      BETTER_AUTH_SECRET: bindings.secret(),
    },
  },
});
