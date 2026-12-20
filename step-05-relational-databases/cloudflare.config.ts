import { bindings, defineConfig } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

export default defineConfig({
  worker: {
    name: "learn-mcp-step-05",
    compatibilityDate: "2026-12-19",
    entrypoint,
    env: {
      DB: bindings.d1({
        id: "48b7a95e-9b60-4c89-84e0-023e49c37b2f",
        name: "learn-mcp-step-05-auth",
      }),
      BETTER_AUTH_URL: bindings.text(
        "https://learn-mcp-step-05.muhammadshariq.workers.dev",
      ),
      BETTER_AUTH_SECRET: bindings.secret(),
      DATABASE_URL: bindings.secret(),
    },
  },
});
