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
    name: "learn-mcp-step-08",
    compatibilityDate: "2026-12-22",
    entrypoint,
    env: {
      DB: bindings.d1({
        id: "ac7e4f51-5d14-40f3-9b7b-ce1ddefd7127",
        name: "learn-mcp-step-08-auth",
      }),
      KV: bindings.kv({
        id: "b0bf98b0ca344481bffeb55030f6ff39",
      }),
      HYPERDRIVE: bindings.hyperdrive({
        id: "7756072892b742c699d3b6e2217da28b",
        dev: {
          connectionString: readLocalConnectionString(),
        },
      }),
      AI: bindings.ai(),
      BETTER_AUTH_URL: bindings.text(
        "https://learn-mcp-step-08.muhammadshariq.workers.dev",
      ),
      BETTER_AUTH_SECRET: bindings.secret(),
    },
  },
});
