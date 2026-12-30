import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { bindings, defineConfig, exports, triggers } from "cf/config";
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
    name: "learn-mcp-step-13",
    compatibilityDate: "2026-12-22",
    entrypoint,
    exports: {
      UserState: exports.durableObject({ storage: "sqlite" }),
      SalesReportWorkflow: exports.workflow({
        name: "learn-mcp-step-13-sales-report",
      }),
    },
    triggers: [
      triggers.queue({
        name: "learn-mcp-step-13-order-imports",
        deadLetterQueue: "learn-mcp-step-13-order-imports-dlq",
        maxBatchSize: 10,
        maxBatchTimeout: 5,
        maxRetries: 3,
        retryDelay: 10,
        maxConcurrency: 2,
      }),
      triggers.queue({
        name: "learn-mcp-step-13-order-imports-dlq",
        maxBatchSize: 10,
        maxBatchTimeout: 5,
        maxRetries: 1,
      }),
    ],
    env: {
      USER_STATE: bindings.durableObject({
        worker: "learn-mcp-step-13",
        exportName: "UserState",
      }),
      SALES_REPORT_WORKFLOW: bindings.workflow({
        name: "learn-mcp-step-13-sales-report",
        exportName: "SalesReportWorkflow",
        worker: "learn-mcp-step-13",
      }),
      DB: bindings.d1({
        id: "3a04468a-8d7d-4bc4-8e6e-197e8b36b488",
        name: "learn-mcp-step-13-auth",
      }),
      KV: bindings.kv({
        id: "6021391215384f58b2ee3ce92de76be1",
      }),
      HYPERDRIVE: bindings.hyperdrive({
        id: "5396c624f20a4bf4b858191fc95b5ebd",
        dev: {
          connectionString: readLocalConnectionString(),
        },
      }),
      ORDER_IMPORTS_QUEUE: bindings.queue({
        name: "learn-mcp-step-13-order-imports",
      }),
      AI: bindings.ai(),
      BETTER_AUTH_URL: bindings.text(
        "https://learn-mcp-step-13.shariqfazal123.workers.dev",
      ),
      BETTER_AUTH_SECRET: bindings.secret(),
    },
  },
});
