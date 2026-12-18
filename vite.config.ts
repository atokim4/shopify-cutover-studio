import { readFileSync } from "node:fs";
import { defineConfig } from "vitest/config";

/** Parse public/_headers so `vite preview` and `vite dev` enforce the exact same strict CSP as production hosting. */
function siteHeaders(): Record<string, string> {
  const headers: Record<string, string> = {};
  let inSiteBlock = false;
  for (const line of readFileSync(new URL("public/_headers", import.meta.url), "utf8").split("\n")) {
    if (!line.trim() || line.trimStart().startsWith("#")) continue;
    if (!/^\s/.test(line)) {
      inSiteBlock = line.trim() === "/*";
      continue;
    }
    const colon = line.indexOf(":");
    if (inSiteBlock && colon > 0) {
      headers[line.slice(0, colon).trim()] = line.slice(colon + 1).trim();
    }
  }
  return headers;
}

export default defineConfig({
  base: "./",
  worker: { format: "es" },
  build: {
    target: "es2022",
    assetsInlineLimit: 0,
    chunkSizeWarningLimit: 800,
  },
  server: { headers: siteHeaders() },
  preview: { headers: siteHeaders() },
  test: { include: ["test/**/*.test.ts"], testTimeout: 30_000 },
});
