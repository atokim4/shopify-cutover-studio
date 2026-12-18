import { describe, expect, it } from "vitest";
import { auditGolden, hasGolden, loadExpected, verdicts } from "./golden-helpers.ts";

/**
 * Golden verdicts: hand-read results of the Dec 2026 census of 160 public Shopify Node apps (each pinned at a commit).
 * The fixtures are excerpts of other people's unlicensed repos, so they stay local (GOLDEN_DIR) and are not published.
 */
const TEN: Record<string, string> = {
  S03b3b0: "ready: react-router 4.0.4, flag on, prisma 11 adapter, columns present",
  S02b6db: "not ready: flag absent",
  S66af2f: "not ready: flag explicitly false",
  S0f9d05: "not ready: flag + columns, but prisma adapter 6.0.9 drops refreshToken",
  Sd7d3a0: "ready: custom Sequelize storage maps refresh_token",
  Sffd22d: "ready (flag from env, default on) + the only refresh lease in the sample",
  S2b924d: "ready, but an Inngest job calls Admin API with a copied token (raw, app)",
  Safcd27: "ready, raw token only in ops scripts",
  S8bb6f2: "ready; reads the session but runs its own refresh first (not raw)",
  S18e276: "ready; a lease exists but guards an ad platform token, not Shopify's (no lock)",
};

describe.skipIf(!hasGolden)("golden census verdicts", () => {
  const exp = loadExpected();

  it.each(Object.entries(TEN))("%s: %s", (id) => {
    const e = exp[id]!;
    const v = verdicts(auditGolden(id));
    expect(v.ready).toBe(e.ready);
    expect(v.refresh_lock).toBe(e.refresh_lock);
    if (e.ready)
      expect(v.raw_stale).toBe(e.raw_stale ? (e.raw_stale.startsWith("app") ? "app" : "scripts") : null);
  });

  it("all 160 repos match the hand-read ready / raw-token / refresh-lock verdicts", () => {
    const mismatches: string[] = [];
    for (const [id, e] of Object.entries(exp)) {
      const v = verdicts(auditGolden(id));
      if (v.ready !== e.ready) mismatches.push(`${id} ready`);
      if (v.refresh_lock !== e.refresh_lock) mismatches.push(`${id} lock`);
      const raw = e.raw_stale ? (e.raw_stale.startsWith("app") ? "app" : "scripts") : null;
      if (e.ready && v.raw_stale !== raw) mismatches.push(`${id} raw`);
    }
    expect(mismatches).toEqual([]);
    expect(Object.keys(exp)).toHaveLength(160);
  });

  it("ready count equals the census: 88 of 100 active, 20 of 30 control, 0 of 30 legacy", () => {
    const by: Record<string, number> = {};
    for (const [id, e] of Object.entries(exp))
      if (verdicts(auditGolden(id)).ready) by[e.group] = (by[e.group] ?? 0) + 1;
    expect(by).toEqual({ active: 88, control: 20 });
  });

  it("Number()/parseInt on ids: at most 1 hit the id census did not confirm", () => {
    const all = exp as unknown as Record<string, { js_number: boolean }>;
    let unconfirmed = 0;
    let confirmed = 0;
    for (const [id, e] of Object.entries(all)) {
      const hit = auditGolden(id).findings.find((f) => f.rule.id === "I04")!.status === "warn";
      if (hit && !e.js_number) unconfirmed++;
      if (hit && e.js_number) confirmed++;
    }
    expect(unconfirmed).toBeLessThanOrEqual(1);
    expect(confirmed).toBeGreaterThanOrEqual(6);
  });
});
