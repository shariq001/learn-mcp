import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { bindings, defineConfig } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

function readLocalConnectionString(): string {
  const fromEnv =
    process.env.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE ??
    process.env.DATABASE_URL;
  if (fromEnv) return fromEnv;

  const devVarsPath = resolve(import.meta.dirname, ".dev.vars");
  if (!existsSync(devVarsPath)) return "";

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
    ""
  );
}

export default defineConfig({
  worker: {
    name: "learn-mcp-step-07",
    compatibilityDate: "2026-12-22",
    entrypoint,
    env: {
      DB: bindings.d1({
        id: "bc0022b5-c021-4266-a2c2-5d11d87ee1b3",
        name: "learn-mcp-step-07-auth",
      }),
      KV: bindings.kv({
        id: "4bbd944c466b4799b84c0dd51c068607",
      }),
      HYPERDRIVE: bindings.hyperdrive({
        id: "b10ee2a86bac419f99ed865dd22ba488",
        dev: {
          connectionString: readLocalConnectionString(),
        },
      }),
      BETTER_AUTH_URL: bindings.text(
        "https://learn-mcp-step-07.muhammadshariq.workers.dev",
      ),
      BETTER_AUTH_SECRET: bindings.secret(),
    },
  },
});
