import type { RepoFiles } from "../ingest/files.ts";
import { buildContext } from "./context.ts";
import { ID_RULES } from "./ids.ts";
import { PLATFORM_RULES } from "./platform.ts";
import { SECURITY_RULES } from "./security.ts";
import { DEADLINES } from "./sources.ts";
import { TOKEN_RULES } from "./tokens.ts";
import type { Finding, RepoContext, Rule, Status } from "./types.ts";
import { VERSION_RULES } from "./versions.ts";

export const RULES: readonly Rule[] = [
  ...TOKEN_RULES,
  ...VERSION_RULES,
  ...SECURITY_RULES,
  ...ID_RULES,
  ...PLATFORM_RULES,
];

export interface Audit {
  readonly ctx: RepoContext;
  readonly findings: readonly Finding[];
  readonly counts: Readonly<Record<Status, number>>;
}

const ORDER: Record<Status, number> = { fail: 0, warn: 1, manual: 2, pass: 3, na: 4 };

export function runRules(ctx: RepoContext, rules: readonly Rule[] = RULES): Audit {
  const findings: Finding[] = rules.map((rule) => {
    try {
      return { rule, ...rule.check(ctx) };
    } catch (e) {
      return {
        rule,
        status: "warn",
        message: `This check crashed on your files (${(e as Error).message}). Please review by hand.`,
        evidence: [],
      };
    }
  });
  findings.sort(
    (a, b) =>
      ORDER[a.status] - ORDER[b.status] ||
      DEADLINES[a.rule.deadline].date.localeCompare(DEADLINES[b.rule.deadline].date) ||
      a.rule.id.localeCompare(b.rule.id),
  );
  const counts = { fail: 0, warn: 0, manual: 0, pass: 0, na: 0 } as Record<Status, number>;
  for (const f of findings) counts[f.status]++;
  return { ctx, findings, counts };
}

export function audit(repo: RepoFiles): Audit {
  return runRules(buildContext(repo));
}

export { RULES as ALL_RULES };
