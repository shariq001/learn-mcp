import { mkdirSync, rmSync } from "node:fs";
import { resolve } from "node:path";
import react from "@vitejs/plugin-react";
import { build } from "vite";
import { viteSingleFile } from "vite-plugin-singlefile";

const stepDir = resolve(import.meta.dirname, "..");
const widgetsDir = resolve(stepDir, "widgets");
const outDir = resolve(stepDir, "src/widgets/generated");

const WIDGET_ENTRIES = [
  "orders-table.html",
  "sales-chart.html",
  "order-form.html",
  "task-status.html",
] as const;

rmSync(outDir, { recursive: true, force: true });
mkdirSync(outDir, { recursive: true });

for (const entry of WIDGET_ENTRIES) {
  const inputPath = resolve(widgetsDir, entry);
  await build({
    root: widgetsDir,
    configFile: false,
    logLevel: "warn",
    plugins: [react(), viteSingleFile()],
    build: {
      outDir,
      emptyOutDir: false,
      minify: "esbuild",
      cssCodeSplit: false,
      assetsInlineLimit: 100_000_000,
      rollupOptions: {
        input: inputPath,
      },
    },
  });
}

console.log(`Built ${WIDGET_ENTRIES.length} widget bundles into ${outDir}`);
