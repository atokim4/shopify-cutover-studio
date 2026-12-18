import { describe, expect, it } from "vitest";
import { fromTexts } from "../src/ingest/files.ts";
import { audit } from "../src/rules/index.ts";
import { toView } from "../src/rules/view.ts";
import { cell, fence, renderMarkdown } from "../src/report/markdown.ts";
import { DEFAULT_CONFIG, runLab } from "../src/race/sim.ts";

const repo = toView(
  audit(
    fromTexts("demo-app", [
      {
        path: "package.json",
        text: JSON.stringify({ dependencies: { "@shopify/shopify-app-react-router": "^1.0.0" } }),
      },
      { path: "app/shopify.server.ts", text: "shopifyApp({ apiVersion: ApiVersion.January26 });" },
    ]),
  ),
);
const at = new Date("2026-12-18T12:00:00Z");

describe("markdown report", () => {
  it("has summary, timeline, findings with fixes and sources", () => {
    const md = renderMarkdown(repo, { generatedAt: at });
    expect(md).toContain("# Shopify Jan 2027 cutover report: demo-app");
    expect(md).toContain("## Timeline");
    expect(md).toMatch(/\| 2027-01-16 \| API 2026-01 .* \| .*FAIL V01/);
    expect(md).toContain("### FAIL T01");
    expect(md).toContain("Fix:");
    expect(md).toContain("https://shopify.dev/docs/api/usage/versioning");
    expect(md).toContain("range, no lockfile");
  });
  it("is stable for the same input", () => {
    expect(renderMarkdown(repo, { generatedAt: at })).toBe(renderMarkdown(repo, { generatedAt: at }));
  });
  it("adds the lab table when given", () => {
    const md = renderMarkdown(repo, { generatedAt: at, lab: [runLab({ ...DEFAULT_CONFIG, runs: 10 })] });
    expect(md).toContain("## Refresh race lab");
    expect(md).toMatch(/\| naive \(strict\) \| 5 x 1 proc \| 5-5 \| 10\/10 \| 40\/50 \|/);
  });
  it("escapes pipes in evidence", () => {
    expect(cell("a | b\nc")).toBe("a \\| b c");
  });
  it("fences survive backticks in code", () => {
    expect(fence("const q = `x ```;").startsWith("````")).toBe(true);
  });
  it("lists passing rules briefly unless asked for everything", () => {
    const md = renderMarkdown(repo, { generatedAt: at });
    expect(md).toContain("## Passed");
    expect(renderMarkdown(repo, { generatedAt: at, includePassing: true })).not.toContain("## Passed");
  });
});
