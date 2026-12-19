import { bindings, defineConfig } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

export default defineConfig({
  worker: {
    name: "learn-mcp-step-04",
    compatibilityDate: "2026-12-12",
    entrypoint,
    env: {
      NOTES: bindings.kv({
        id: "642db4ed6d4d4534b18b5c5b58b48287",
      }),
      DB: bindings.d1({
        id: "8fa667f1-69e6-4a07-b11d-6d49b6100e33",
        name: "learn-mcp-step-04-auth",
      }),
      BETTER_AUTH_URL: bindings.text(
        "https://learn-mcp-step-04.muhammadshariq.workers.dev",
      ),
      BETTER_AUTH_SECRET: bindings.secret(),
    },
  },
});
