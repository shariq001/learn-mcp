import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

// Run the tests inside the Workers runtime, against the same wrangler.jsonc
// that `wrangler dev` and `wrangler deploy` use.
export default defineConfig({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: "./wrangler.jsonc" },
    }),
  ],
  test: {
    // The first test pays the Workers runtime cold start, which can exceed
    // Vitest's 5-second default on a busy machine.
    testTimeout: 20_000,
    hookTimeout: 20_000,
  },
});
