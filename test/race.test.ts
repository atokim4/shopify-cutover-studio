import { describe, expect, it } from "vitest";
import { Flight, Scheduler, Semaphore, type Proc } from "../src/race/scheduler.ts";
import { DEFAULT_CONFIG as D, percentile, runLab, runOnce, validate, type LabConfig } from "../src/race/sim.ts";
import { TokenStub } from "../src/race/stub.ts";
import { prng } from "../src/race/prng.ts";

const lab = (c: Partial<LabConfig>) => runLab({ ...D, ...c });

describe("prng", () => {
  it("replays the same sequence for a seed", () => {
    const a = prng(42);
    const b = prng(42);
    for (let i = 0; i < 50; i++) expect(a()).toBe(b());
  });
  it("stays in [0, 1)", () => {
    const r = prng(7);
    for (let i = 0; i < 10_000; i++) {
      const x = r();
      expect(x).toBeGreaterThanOrEqual(0);
      expect(x).toBeLessThan(1);
    }
  });
});

describe("token stub", () => {
  it("strict: rotates on success and rejects a refresh token that was already exchanged", () => {
    const s = new TokenStub("strict");
    const a = s.exchange("rt_0");
    expect(a).toEqual({ ok: true, access: "at_1", refresh: "rt_1" });
    expect(s.exchange("rt_0")).toEqual({ ok: false, error: "invalid_grant" });
    expect(s.calls).toBe(2);
    expect(s.rejected).toBe(1);
  });
  it("rejects an unknown refresh token", () => {
    expect(new TokenStub("strict").exchange("nope")).toEqual({ ok: false, error: "invalid_grant" });
  });
  it("grace: old token still accepted until its successor is used", () => {
    const s = new TokenStub("grace");
    expect(s.exchange("rt_0").ok).toBe(true);
    expect(s.exchange("rt_0").ok).toBe(true); // successor rt_1 not used yet
    s.use("at_2");
    expect(s.exchange("rt_0").ok).toBe(false);
  });
  it("accepts(): stored pair superseded by a used pair is dead in grace", () => {
    const s = new TokenStub("grace");
    s.exchange("rt_0");
    s.exchange("rt_0");
    s.use("at_2");
    expect(s.accepts("rt_1")).toBe(false);
    expect(s.accepts("rt_2")).toBe(true);
  });
});

describe("scheduler", () => {
  it("runs sleeps in virtual time order", () => {
    const sim = new Scheduler();
    const log: string[] = [];
    sim.spawn(
      (function* (): Proc {
        yield { sleep: 30 };
        log.push(`a@${sim.now}`);
      })(),
    );
    sim.spawn(
      (function* (): Proc {
        yield { sleep: 10 };
        log.push(`b@${sim.now}`);
      })(),
    );
    sim.run();
    expect(log).toEqual(["b@10", "a@30"]);
  });
  it("semaphore hands slots over FIFO", () => {
    const sim = new Scheduler();
    const sem = new Semaphore(1);
    const log: string[] = [];
    for (const name of ["x", "y", "z"])
      sim.spawn(
        (function* (): Proc {
          yield { take: sem };
          log.push(`${name}@${sim.now}`);
          yield { sleep: 5 };
          sem.release(sim);
        })(),
      );
    sim.run();
    expect(log).toEqual(["x@0", "y@5", "z@10"]);
  });
  it("flight wakes every joiner with the value", () => {
    const sim = new Scheduler();
    const f = new Flight<number>();
    const got: number[] = [];
    for (let i = 0; i < 3; i++)
      sim.spawn(
        (function* (): Proc {
          yield { join: f as Flight<unknown> };
          got.push(f.value!);
        })(),
      );
    sim.spawn(
      (function* (): Proc {
        yield { sleep: 7 };
        f.finish(sim, 9);
      })(),
    );
    sim.run();
    expect(got).toEqual([9, 9, 9]);
  });
  it("throws instead of hanging when virtual time runs away", () => {
    const sim = new Scheduler();
    sim.spawn(
      (function* (): Proc {
        for (;;) yield { sleep: 1000 };
      })(),
    );
    expect(() => sim.run(5000)).toThrow(/virtual time/);
  });
});

describe("race lab reproduces the measured stock-SDK shape (shopify-token-race-measure RESULTS.md)", () => {
  it("2 callers at the same instant: 2 refresh calls, 1 fails, in 100/100 runs", () => {
    const s = lab({ workers: 2 });
    expect(s.tokenCallHistogram).toEqual({ 2: 100 });
    expect(s.runsWithFailure).toBe(100);
    expect(s.failedCallers).toBe(100);
  });
  it("5 callers at the same instant: 5 calls, 4 of 5 fail (400 of 500)", () => {
    const s = lab({ workers: 5 });
    expect(s.tokenCallHistogram).toEqual({ 5: 100 });
    expect(s.failedCallers).toBe(400);
  });
  it("spread arrivals: anywhere from 1 to 5 calls, and most runs lose at least one caller", () => {
    const s = lab({ workers: 5, arrivalSpreadMs: 250, tokenJitterMs: 100 });
    expect(s.tokenCalls.min).toBe(1);
    expect(s.tokenCalls.max).toBe(5);
    expect(s.runsWithFailure).toBeGreaterThan(50);
  });
  it("re-read once barely helps for same-instant callers", () => {
    expect(lab({ workers: 2, strategy: "reread-once" }).runsWithFailure).toBeGreaterThanOrEqual(88);
  });
  it("re-read with 2 x 50 ms waits: 0 failures", () => {
    expect(lab({ workers: 5, strategy: "reread-retry" }).failedCallers).toBe(0);
    expect(
      lab({ workers: 5, strategy: "reread-retry", arrivalSpreadMs: 250, tokenJitterMs: 100 }).failedCallers,
    ).toBe(0);
  });
  it("re-read waits shorter than the winner's 150 ms write still fail every run", () => {
    expect(lab({ workers: 2, strategy: "reread-retry", writeMs: 150 }).runsWithFailure).toBe(100);
  });
  it("single-flight in one process: exactly 1 refresh call, 0 failures", () => {
    const s = lab({ workers: 5, strategy: "single-flight" });
    expect(s.tokenCallHistogram).toEqual({ 1: 100 });
    expect(s.failedCallers).toBe(0);
  });
  it("single-flight does nothing across processes: 3 processes -> 3 calls, 2 lose", () => {
    const s = lab({ workers: 6, processes: 3, strategy: "single-flight" });
    expect(s.tokenCallHistogram).toEqual({ 3: 100 });
    expect(s.failedCallers).toBe(4 * 100); // 2 losing leaders + their 2 followers per run
  });
});

describe("row lock vs lease (20 jobs, pool 10, token endpoint 2 s)", () => {
  const pg = { workers: 20, pool: 10, tokenMs: 2000 } as const;
  it("row lock: 1 call, everyone waits ~2 s, another shop waits ~1.9 s for a connection", () => {
    const s = lab({ ...pg, strategy: "row-lock" });
    expect(s.tokenCallHistogram).toEqual({ 1: 100 });
    expect(s.waitP50.min).toBeGreaterThanOrEqual(2000);
    expect(s.usedRightAway).toBe(0);
    expect(s.otherShopWait!.min).toBeGreaterThan(1800);
  });
  it("lease, token still valid: 1 call, 19 of 20 jobs carry on right away, other shops never wait", () => {
    const s = lab({ ...pg, strategy: "lease" });
    expect(s.tokenCallHistogram).toEqual({ 1: 100 });
    expect(s.usedRightAway).toBe(1900);
    expect(s.waitP50.max).toBeLessThan(50);
    expect(s.otherShopWait!.max).toBe(0);
  });
  it("lease, token expired: everyone waits for the new token but the pool stays free", () => {
    const s = lab({ ...pg, strategy: "lease", tokenState: "expired" });
    expect(s.failedCallers).toBe(0);
    expect(s.waitP50.min).toBeGreaterThanOrEqual(2000);
    expect(s.otherShopWait!.max).toBe(0);
  });
  it("row lock with a pool of 1 still completes (no deadlock)", () => {
    expect(lab({ ...pg, pool: 1, strategy: "row-lock", runs: 5 }).failedCallers).toBe(0);
  });
});

describe("grace model (FAQ wording, not observed)", () => {
  it("nothing throws, but some spread runs leave a dead stored pair", () => {
    const s = lab({ workers: 5, model: "grace", arrivalSpreadMs: 250, tokenJitterMs: 100 });
    expect(s.failedCallers).toBe(0);
    expect(s.runsStoredPairDead).toBeGreaterThan(0);
  });
  it("single-flight never leaves a dead pair", () => {
    expect(
      lab({ workers: 5, model: "grace", strategy: "single-flight", arrivalSpreadMs: 250 }).runsStoredPairDead,
    ).toBe(0);
  });
});

describe("determinism and validation", () => {
  it("same seed -> identical summary; different seed -> different schedule", () => {
    const c = { workers: 7, arrivalSpreadMs: 300, tokenJitterMs: 100, runs: 50 };
    expect(lab({ ...c, seed: 9 })).toEqual(lab({ ...c, seed: 9 }));
    expect(lab({ ...c, seed: 9 }).tokenCallHistogram).not.toEqual(lab({ ...c, seed: 1234 }).tokenCallHistogram);
  });
  it("runOnce is pure for a seed", () => {
    const c = { ...D, workers: 9, arrivalSpreadMs: 200 };
    expect(runOnce(c, 5)).toEqual(runOnce(c, 5));
  });
  it("a single caller never fails and makes one call", () => {
    for (const strategy of [
      "naive",
      "reread-once",
      "reread-retry",
      "single-flight",
      "row-lock",
      "lease",
    ] as const) {
      const s = lab({ workers: 1, strategy, runs: 3 });
      expect(s.failedCallers).toBe(0);
      expect(s.tokenCalls.max).toBe(1);
    }
  });
  it("rejects bad input", () => {
    expect(validate({ ...D, workers: 0 })).toHaveLength(1);
    expect(validate({ ...D, workers: 1.5, runs: 5000, tokenMs: -1 })).toHaveLength(3);
    expect(() => runLab({ ...D, processes: 0 })).toThrow(/processes/);
  });
  it("percentile", () => {
    expect(percentile([5, 1, 3, 2, 4], 50)).toBe(3);
    expect(percentile([5, 1, 3, 2, 4], 95)).toBe(5);
    expect(percentile([], 50)).toBe(0);
  });
  it("100 runs x 200 workers finishes fast", () => {
    const t = performance.now();
    lab({ workers: 200, arrivalSpreadMs: 1000, runs: 100 });
    expect(performance.now() - t).toBeLessThan(5000);
  });
});
