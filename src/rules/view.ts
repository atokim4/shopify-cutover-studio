import type { Audit } from "./index.ts";
import { RULES } from "./index.ts";
import type { Evidence, Framework, Rule, Status } from "./types.ts";

/** Plain-data audit: crosses the Web Worker boundary, rule objects are looked up again by id. */
export interface FindingView {
  readonly ruleId: string;
  readonly status: Status;
  readonly message: string;
  readonly evidence: readonly Evidence[];
}

export interface AuditView {
  readonly name: string;
  readonly framework: Framework;
  readonly frameworkVersion: { version: string; via: "lockfile" | "range" } | null;
  readonly lockfiles: readonly string[];
  readonly fileCount: number;
  readonly skipped: readonly { path: string; reason: string }[];
  readonly findings: readonly FindingView[];
  readonly counts: Readonly<Record<Status, number>>;
}

export function toView(a: Audit, skipped: readonly { path: string; reason: string }[] = []): AuditView {
  const fv = a.ctx.frameworkVersion;
  return {
    name: a.ctx.name,
    framework: a.ctx.framework,
    frameworkVersion: fv ? { version: fv.version, via: fv.via } : null,
    lockfiles: [...a.ctx.inventory.lockfiles],
    fileCount: a.ctx.files.size,
    skipped: [...skipped],
    findings: a.findings.map((f) => ({
      ruleId: f.rule.id,
      status: f.status,
      message: f.message,
      evidence: [...f.evidence],
    })),
    counts: { ...a.counts },
  };
}

const BY_ID = new Map(RULES.map((r) => [r.id, r]));

export function ruleById(id: string): Rule {
  const r = BY_ID.get(id);
  if (!r) throw new Error(`unknown rule ${id}`);
  return r;
}
