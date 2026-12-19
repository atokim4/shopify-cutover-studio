import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { auditGolden, verdicts } from "./golden-helpers.ts";

/**
 * Held-out set: 22 public Shopify apps (React Router / Remix template) pushed 2026-12-10..19 that the census never
 * saw, labelled by hand before the checker ran on them. First run, before any change: ready 22/22, raw-token class
 * 18/19 ready apps, refresh lock 21/22. The two misses were fixed afterwards, so this test is now a regression
 * guard, not a measurement. Fixtures are other people's unlicensed code and stay local (HOLDOUT_DIR).
 */
const DIR = process.env.HOLDOUT_DIR ?? join(import.meta.dirname, "..", "..", "holdout");
const has = existsSync(join(DIR, "LABELS.json"));

interface Label {
  ready: boolean;
  raw_stale: "app" | "scripts" | null;
  refresh_lock: boolean;
}

describe.skipIf(!has)("held-out Shopify apps", () => {
  const labels = has
    ? (JSON.parse(readFileSync(join(DIR, "LABELS.json"), "utf8")) as Record<string, Label>)
    : {};

  it("has 22 labelled apps", () => {
    expect(Object.keys(labels)).toHaveLength(22);
  });

  it.each(Object.entries(labels))("%s matches the hand label", (id, e) => {
    const v = verdicts(auditGolden(id, DIR));
    expect(v.ready).toBe(e.ready);
    expect(v.refresh_lock).toBe(e.refresh_lock);
    if (e.ready) expect(v.raw_stale).toBe(e.raw_stale);
  });
});
