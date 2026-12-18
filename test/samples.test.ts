import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { fromTexts } from "../src/ingest/files.ts";
import { audit } from "../src/rules/index.ts";

/** The three bundled samples: public MIT repos at a pinned commit. Their verdicts are part of the regression suite. */
function sample(slug: string) {
  const d = JSON.parse(readFileSync(new URL(`../src/samples/${slug}.json`, import.meta.url), "utf8")) as {
    repo: string;
    sha: string;
    license: string;
    files: { path: string; text: string }[];
  };
  const a = audit(fromTexts(d.repo, d.files));
  return { d, a, s: (id: string) => a.findings.find((f) => f.rule.id === id)!.status };
}

describe("bundled samples", () => {
  it.each(["returnease", "bundlekit", "post-purchase"])(
    "%s is MIT, pinned to a full sha, and has no token-shaped strings",
    (slug) => {
      const { d } = sample(slug);
      expect(d.license).toMatch(/MIT/);
      expect(d.sha).toMatch(/^[0-9a-f]{40}$/);
      expect(JSON.stringify(d.files)).not.toMatch(/shp(at|ca|pa|ss|prt)_[A-Fa-f0-9]{20,}/);
    },
  );
  it("returnease: flag + columns are there but the 6.0.9 Prisma adapter drops the refresh token", () => {
    const { s } = sample("returnease");
    expect([s("T01"), s("T02"), s("T04")]).toEqual(["pass", "pass", "pass"]);
    expect(s("T03")).toBe("fail");
    expect(s("S03")).toBe("fail");
    expect(s("V01")).toBe("fail");
  });
  it("bundlekit: token-ready, but behind both December security releases", () => {
    const { s, a } = sample("bundlekit");
    expect(a.findings.filter((f) => f.rule.area === "tokens" && f.status === "fail")).toEqual([]);
    expect([s("S01"), s("S02")]).toEqual(["fail", "fail"]);
  });
  it("post-purchase: no lockfile, so version findings are warnings about the range", () => {
    const { s, a } = sample("post-purchase");
    expect(a.ctx.inventory.lockfiles).toEqual([]);
    expect(s("S01")).toBe("warn");
    expect(s("T07")).toBe("warn");
    expect(s("V01")).toBe("warn");
  });
});
