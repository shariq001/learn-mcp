import { bindings, defineConfig } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

export default defineConfig({
  worker: {
    name: "learn-mcp-step-02",
    compatibilityDate: "2026-12-11",
    entrypoint,
    env: {
      NOTES: bindings.kv({
        id: "f7ccd80304fa4562a2fd6cde976b100d",
      }),
    },
  },
});
