import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fromTexts } from "../src/ingest/files.ts";
import { audit, type Audit } from "../src/rules/index.ts";

/** Local-only fixtures (census excerpts of unlicensed public repos are not redistributed). */
export const GOLDEN_DIR = process.env.GOLDEN_DIR ?? join(import.meta.dirname, "..", "..", "golden");
export const hasGolden = existsSync(join(GOLDEN_DIR, "expected.json"));

export interface Expected {
  group: string;
  framework: string;
  flag: string;
  storage: string;
  ready: boolean;
  raw_stale: string | null;
  refresh_lock: boolean;
  outside: boolean;
}

export function loadExpected(): Record<string, Expected> {
  return JSON.parse(readFileSync(join(GOLDEN_DIR, "expected.json"), "utf8")) as Record<string, Expected>;
}

function walk(dir: string, root: string, out: { path: string; text: string }[]) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, root, out);
    else out.push({ path: relative(root, p), text: readFileSync(p, "utf8") });
  }
}

export function auditGolden(id: string, dir = GOLDEN_DIR): Audit {
  const root = join(dir, "repos", id);
  const entries: { path: string; text: string }[] = [];
  walk(root, root, entries);
  return audit(fromTexts(id, entries));
}

export function verdicts(a: Audit) {
  const s = (id: string) => a.findings.find((f) => f.rule.id === id)?.status;
  const ready = ["T01", "T02", "T03", "T04"].every((id) => s(id) !== "fail") && s("T01") === "pass";
  const t6 = s("T06");
  return {
    ready,
    raw_stale: t6 === "fail" ? "app" : t6 === "warn" ? "scripts" : null,
    refresh_lock: s("T07") === "pass",
    flag: s("T02"),
  };
}
