import { builtinModules } from "node:module";
import {
  cloudflareTest,
  readD1Migrations,
} from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

export default defineConfig(async () => {
  const migrations = await readD1Migrations("./migrations");
  return {
    test: {
      deps: {
        optimizer: {
          ssr: {
            enabled: true,
            // Pre-bundle CJS packages with Node builtins externalized for workerd.
            include: ["@xmldom/xmldom", "samlify", "pg"],
            rolldownOptions: {
              external: [
                ...builtinModules,
                ...builtinModules.map((m) => `node:${m}`),
              ],
            },
          },
        },
      },
    },
    plugins: [
      cloudflareTest({
        config: true,
        remoteBindings: false,
        miniflare: {
          bindings: {
            TEST_MIGRATIONS: migrations,
            BETTER_AUTH_URL: "http://localhost:8787",
            BETTER_AUTH_SECRET: "vitest-only-better-auth-secret-32-chars",
            TEST_EMBEDDER: "deterministic",
          },
        },
      }),
    ],
  };
});
