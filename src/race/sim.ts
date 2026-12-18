import { prng } from "./prng.ts";
import { Flight, Scheduler, Semaphore, type Proc } from "./scheduler.ts";
import { TokenStub, type Model } from "./stub.ts";

export type Strategy = "naive" | "reread-once" | "reread-retry" | "single-flight" | "row-lock" | "lease";

export const STRATEGIES: readonly { id: Strategy; label: string; note: string }[] = [
  {
    id: "naive",
    label: "No coordination",
    note: "What the library does today: every caller that reads the session inside the 5-minute window refreshes with the same refresh token.",
  },
  {
    id: "reread-once",
    label: "Re-read once on invalid_grant",
    note: "On invalid_grant, read storage again once and use the pair if it changed.",
  },
  {
    id: "reread-retry",
    label: "Re-read with short waits",
    note: "On invalid_grant, re-read now, then up to N more times after a short wait.",
  },
  {
    id: "single-flight",
    label: "In-process single-flight",
    note: "One refresh per shop per process; other callers in that process wait for it. Processes still race each other.",
  },
  {
    id: "row-lock",
    label: "DB row lock across the call",
    note: "SELECT ... FOR UPDATE on the shop row, call the token endpoint while holding it, write, commit.",
  },
  {
    id: "lease",
    label: "DB lease before the call",
    note: "UPDATE ... SET refreshing_until = now() + 30 s WHERE it is free; only the claimer refreshes, the rest keep the still-valid token.",
  },
];

export interface LabConfig {
  readonly strategy: Strategy;
  readonly model: Model;
  /** Callers for one shop. */
  readonly workers: number;
  /** Separate Node processes / instances the callers are spread over (round robin). */
  readonly processes: number;
  /** Arrivals land on a 25 ms grid in [0, arrivalSpreadMs) (0 = all at once), like the measured harness. */
  readonly arrivalSpreadMs: number;
  readonly tokenMs: number;
  /** Extra token-endpoint latency per call: 0..tokenJitterMs on a 25 ms grid. */
  readonly tokenJitterMs: number;
  readonly readMs: number;
  readonly writeMs: number;
  /** DB connection pool (row lock / lease only). */
  readonly pool: number;
  /** in-window = access token still valid but inside the refresh window; expired = everyone needs the new one. */
  readonly tokenState: "in-window" | "expired";
  readonly retries: number;
  readonly retryWaitMs: number;
  readonly runs: number;
  readonly seed: number;
}

export const DEFAULT_CONFIG: LabConfig = {
  strategy: "naive",
  model: "strict",
  workers: 5,
  processes: 1,
  arrivalSpreadMs: 0,
  tokenMs: 50,
  tokenJitterMs: 0,
  readMs: 2,
  writeMs: 5,
  pool: 10,
  tokenState: "in-window",
  retries: 2,
  retryWaitMs: 50,
  runs: 100,
  seed: 1,
};

export interface RunResult {
  readonly tokenCalls: number;
  readonly failed: number;
  readonly waits: readonly number[];
  readonly usedRightAway: number;
  readonly otherShopWaitMs: number | null;
  /** Grace model: the stored refresh token is no longer accepted, so the shop's next refresh fails. */
  readonly storedPairDead: boolean;
}

const GRID_MS = 25;
const OTHER_SHOP_AT_MS = 100;
const LEASE_MS = 30_000;
const POLL_MS = 100;

export const LIMITS = { workers: 200, processes: 50, runs: 1000 } as const;

export function validate(cfg: LabConfig): string[] {
  const errs: string[] = [];
  const int = (v: number, min: number, max: number, name: string) => {
    if (!Number.isInteger(v) || v < min || v > max)
      errs.push(`${name} must be a whole number from ${min} to ${max}`);
  };
  int(cfg.workers, 1, LIMITS.workers, "workers");
  int(cfg.processes, 1, LIMITS.processes, "processes");
  int(cfg.runs, 1, LIMITS.runs, "runs");
  int(cfg.pool, 1, 500, "pool");
  int(cfg.retries, 0, 20, "retries");
  for (const [k, v] of [
    ["arrivalSpreadMs", cfg.arrivalSpreadMs],
    ["tokenMs", cfg.tokenMs],
    ["tokenJitterMs", cfg.tokenJitterMs],
    ["readMs", cfg.readMs],
    ["writeMs", cfg.writeMs],
    ["retryWaitMs", cfg.retryWaitMs],
  ] as const)
    if (!Number.isFinite(v) || v < 0 || v > 60_000) errs.push(`${k} must be between 0 and 60000 ms`);
  if (!Number.isInteger(cfg.seed)) errs.push("seed must be a whole number");
  return errs;
}

export function runOnce(cfg: LabConfig, seed: number): RunResult {
  const rand = prng(seed);
  const sim = new Scheduler();
  const stub = new TokenStub(cfg.model);
  const store = { access: "at_0", refresh: "rt_0", needsRefresh: true, leaseUntil: -1 };
  const rowLock = new Semaphore(1);
  const pool = new Semaphore(cfg.pool);
  const flights = new Map<number, Flight<boolean>>();
  const waits: number[] = [];
  let failed = 0;
  let usedRightAway = 0;
  let otherShopWaitMs: number | null = null;
  // same grid as the measured harness: extra latency of 0, 25, 50 ... tokenJitterMs, so replies can overtake each other
  const tokenLatency = () =>
    cfg.tokenMs +
    (cfg.tokenJitterMs ? GRID_MS * Math.floor(rand() * (Math.floor(cfg.tokenJitterMs / GRID_MS) + 1)) : 0);

  const done = (arrival: number, ok: boolean) => {
    waits.push(sim.now - arrival);
    if (!ok) failed++;
  };

  /** Exchange + store. Returns the refresh token used and whether it worked. */
  function* refresh(): Generator<import("./scheduler.ts").Cmd, { ok: boolean; used: string }, void> {
    const used = store.refresh;
    const res = stub.exchange(used);
    yield { sleep: tokenLatency() };
    if (!res.ok) return { ok: false, used };
    yield { sleep: cfg.writeMs };
    store.access = res.access;
    store.refresh = res.refresh;
    store.needsRefresh = false;
    stub.use(res.access);
    return { ok: true, used };
  }

  function* recover(used: string, attempts: number): Generator<import("./scheduler.ts").Cmd, boolean, void> {
    for (let i = 0; i <= attempts; i++) {
      if (i > 0) yield { sleep: cfg.retryWaitMs };
      yield { sleep: cfg.readMs };
      if (store.refresh !== used) {
        stub.use(store.access);
        return true;
      }
    }
    return false;
  }

  function* worker(index: number, arrival: number): Proc {
    const proc = index % cfg.processes;
    switch (cfg.strategy) {
      case "naive":
      case "reread-once":
      case "reread-retry": {
        yield { sleep: cfg.readMs };
        if (!store.needsRefresh) {
          stub.use(store.access);
          return done(arrival, true);
        }
        const r = yield* refresh();
        if (r.ok || cfg.strategy === "naive") return done(arrival, r.ok);
        const ok = yield* recover(r.used, cfg.strategy === "reread-once" ? 0 : cfg.retries);
        return done(arrival, ok);
      }
      case "single-flight": {
        yield { sleep: cfg.readMs };
        if (!store.needsRefresh) {
          stub.use(store.access);
          return done(arrival, true);
        }
        const inflight = flights.get(proc);
        if (inflight) {
          yield { join: inflight as Flight<unknown> };
          return done(arrival, inflight.value === true);
        }
        const flight = new Flight<boolean>();
        flights.set(proc, flight);
        const r = yield* refresh();
        flights.delete(proc);
        flight.finish(sim, r.ok);
        return done(arrival, r.ok);
      }
      case "row-lock": {
        yield { take: pool };
        yield { take: rowLock };
        yield { sleep: cfg.readMs };
        let ok = true;
        if (store.needsRefresh) ok = (yield* refresh()).ok;
        else stub.use(store.access);
        yield { sleep: 1 }; // commit
        rowLock.release(sim);
        pool.release(sim);
        return done(arrival, ok);
      }
      case "lease": {
        yield { take: pool };
        yield { sleep: cfg.writeMs }; // UPDATE ... WHERE refreshing_until is free
        const claimed = store.needsRefresh && store.leaseUntil < sim.now;
        if (claimed) store.leaseUntil = sim.now + LEASE_MS;
        pool.release(sim);
        if (claimed) {
          const used = store.refresh;
          const res = stub.exchange(used);
          yield { sleep: tokenLatency() };
          yield { take: pool };
          yield { sleep: cfg.writeMs };
          if (res.ok) {
            store.access = res.access;
            store.refresh = res.refresh;
            store.needsRefresh = false;
            stub.use(res.access);
          }
          store.leaseUntil = -1;
          pool.release(sim);
          return done(arrival, res.ok);
        }
        if (!store.needsRefresh || cfg.tokenState === "in-window") {
          usedRightAway += store.needsRefresh ? 1 : 0;
          stub.use(store.access);
          return done(arrival, true);
        }
        for (let polls = 0; polls < 600; polls++) {
          yield { sleep: POLL_MS };
          yield { take: pool };
          yield { sleep: cfg.readMs };
          pool.release(sim);
          if (!store.needsRefresh) {
            stub.use(store.access);
            return done(arrival, true);
          }
          if (store.leaseUntil < sim.now) break; // claimer died: give up, next request claims again
        }
        return done(arrival, false);
      }
    }
  }

  for (let i = 0; i < cfg.workers; i++) {
    const arrival = cfg.arrivalSpreadMs
      ? GRID_MS * Math.floor(rand() * Math.max(1, Math.floor(cfg.arrivalSpreadMs / GRID_MS)))
      : 0;
    sim.spawn(worker(i, arrival), arrival);
  }
  if (cfg.strategy === "row-lock" || cfg.strategy === "lease") {
    sim.spawn(
      (function* other(): Proc {
        const asked = sim.now;
        yield { take: pool };
        otherShopWaitMs = sim.now - asked;
        yield { sleep: cfg.readMs };
        pool.release(sim);
      })(),
      OTHER_SHOP_AT_MS,
    );
  }
  sim.run();
  return {
    tokenCalls: stub.calls,
    failed,
    waits,
    usedRightAway,
    otherShopWaitMs,
    storedPairDead: !stub.accepts(store.refresh),
  };
}

export interface Range {
  readonly min: number;
  readonly max: number;
  readonly mean: number;
}

export interface LabSummary {
  readonly config: LabConfig;
  readonly runs: number;
  readonly tokenCalls: Range;
  /** runs -> how many token calls they made */
  readonly tokenCallHistogram: Readonly<Record<number, number>>;
  readonly runsWithFailure: number;
  readonly failedCallers: number;
  readonly totalCallers: number;
  readonly waitP50: Range;
  readonly waitP95: Range;
  readonly usedRightAway: number;
  readonly otherShopWait: Range | null;
  readonly runsStoredPairDead: number;
}

function range(xs: readonly number[]): Range {
  if (!xs.length) return { min: 0, max: 0, mean: 0 };
  let min = Infinity;
  let max = -Infinity;
  let sum = 0;
  for (const x of xs) {
    min = Math.min(min, x);
    max = Math.max(max, x);
    sum += x;
  }
  return { min, max, mean: sum / xs.length };
}

export function percentile(xs: readonly number[], p: number): number {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.ceil((p / 100) * s.length) - 1)]!;
}

/** Run seeds seed, seed+1, ... so run k of two different strategies sees the same arrival schedule. */
export function runLab(cfg: LabConfig): LabSummary {
  const errs = validate(cfg);
  if (errs.length) throw new Error(errs.join("; "));
  const results: RunResult[] = [];
  for (let i = 0; i < cfg.runs; i++) results.push(runOnce(cfg, cfg.seed + i));
  const hist: Record<number, number> = {};
  for (const r of results) hist[r.tokenCalls] = (hist[r.tokenCalls] ?? 0) + 1;
  const other = results.map((r) => r.otherShopWaitMs).filter((x): x is number => x !== null);
  return {
    config: cfg,
    runs: results.length,
    tokenCalls: range(results.map((r) => r.tokenCalls)),
    tokenCallHistogram: hist,
    runsWithFailure: results.filter((r) => r.failed > 0).length,
    failedCallers: results.reduce((a, r) => a + r.failed, 0),
    totalCallers: cfg.runs * cfg.workers,
    waitP50: range(results.map((r) => percentile(r.waits, 50))),
    waitP95: range(results.map((r) => percentile(r.waits, 95))),
    usedRightAway: results.reduce((a, r) => a + r.usedRightAway, 0),
    otherShopWait: other.length ? range(other) : null,
    runsStoredPairDead: results.filter((r) => r.storedPairDead).length,
  };
}
