import { DEADLINES, SOURCES } from "../rules/sources.ts";
import type { Status } from "../rules/types.ts";
import { ruleById, type AuditView, type FindingView } from "../rules/view.ts";
import type { LabSummary } from "../race/sim.ts";

const LABEL: Record<Status, string> = { fail: "FAIL", warn: "WARN", manual: "CHECK", pass: "OK", na: "n/a" };

/** Markdown cells can't hold raw pipes or newlines. */
export function cell(s: string): string {
  return s.replace(/\\/g, "\\\\").replace(/\|/g, "\\|").replace(/\r?\n/g, " ");
}

/** Code fences that survive code containing backticks. */
export function fence(code: string, lang = ""): string {
  const longest = Math.max(2, ...[...code.matchAll(/`+/g)].map((m) => m[0].length));
  const f = "`".repeat(longest + 1);
  return `${f}${lang}\n${code}\n${f}`;
}

export interface ReportOptions {
  readonly generatedAt: Date;
  readonly lab?: readonly LabSummary[];
  readonly includePassing?: boolean;
}

function findingBlock(f: FindingView): string {
  const rule = ruleById(f.ruleId);
  const d = DEADLINES[rule.deadline];
  const src = SOURCES[rule.source];
  const lines = [
    `### ${LABEL[f.status]} ${rule.id}: ${rule.title}`,
    "",
    `- Deadline: **${d.date}** (${d.label})`,
    `- Source: [${src.title}](${src.url})`,
    "",
    f.message,
  ];
  if (f.evidence.length) {
    lines.push("", "| File | Line | Code |", "|---|---|---|");
    for (const e of f.evidence)
      lines.push(`| ${cell(e.file)} | ${e.line} | \`${cell(e.text).replace(/`/g, "'")}\` |`);
  }
  if (f.status === "fail" || f.status === "warn") lines.push("", "Fix:", "", fence(rule.fix));
  return lines.join("\n");
}

export function renderMarkdown(a: AuditView, opts: ReportOptions): string {
  const { counts } = a;
  const out: string[] = [];
  out.push(`# Shopify Jan 2027 cutover report: ${cell(a.name)}`, "");
  out.push(
    `Generated ${opts.generatedAt.toISOString().slice(0, 16).replace("T", " ")} UTC by Shopify Cutover Studio, in the browser. Nothing was uploaded. Static checks only: they read code, they don't run it.`,
    "",
  );
  const fw = a.framework
    ? `${a.framework}${a.frameworkVersion ? ` ${a.frameworkVersion.version}${a.frameworkVersion.via === "range" ? " (range, no lockfile)" : ""}` : ""}`
    : "not detected";
  out.push(
    `**Summary:** ${counts.fail} fail, ${counts.warn} warn, ${counts.manual} to check by hand, ${counts.pass} ok, ${counts.na} not applicable.`,
    "",
    `- Framework: ${fw}`,
    `- Lockfiles: ${a.lockfiles.length ? a.lockfiles.map(cell).join(", ") : "none (versions are the lowest the ranges allow)"}`,
    `- Files read: ${a.fileCount}${a.skipped.length ? ` (${a.skipped.length} skipped: too large)` : ""}`,
    "",
  );
  out.push("## Timeline", "", "| Date | What happens | Your findings |", "|---|---|---|");
  const byDeadline = new Map<string, FindingView[]>();
  for (const f of a.findings) {
    if (f.status !== "fail" && f.status !== "warn" && f.status !== "manual") continue;
    const key = ruleById(f.ruleId).deadline;
    byDeadline.set(key, [...(byDeadline.get(key) ?? []), f]);
  }
  for (const [key, d] of Object.entries(DEADLINES).sort((x, y) => x[1].date.localeCompare(y[1].date))) {
    const fs = byDeadline.get(key) ?? [];
    out.push(
      `| ${d.date} | ${cell(d.label)} | ${fs.length ? fs.map((f) => `${LABEL[f.status]} ${f.ruleId}`).join(", ") : "-"} |`,
    );
  }
  out.push("");
  const shown = a.findings.filter((f) => opts.includePassing || (f.status !== "pass" && f.status !== "na"));
  out.push("## Findings", "");
  if (!shown.length) out.push("Nothing to fix in the files given.", "");
  for (const f of shown) out.push(findingBlock(f), "");
  if (!opts.includePassing) {
    const ok = a.findings.filter((f) => f.status === "pass");
    if (ok.length)
      out.push(
        "## Passed",
        "",
        ...ok.map((f) => `- ${f.ruleId} ${ruleById(f.ruleId).title}: ${f.message}`),
        "",
      );
  }
  if (opts.lab?.length) {
    out.push(
      "## Refresh race lab (model, stubbed token endpoint)",
      "",
      "| Strategy | Callers | Token calls (min-max) | Runs with a failed caller | Failed callers | Wait p50 | Other shop waits |",
      "|---|---|---|---|---|---|---|",
    );
    for (const s of opts.lab) {
      const c = s.config;
      out.push(
        `| ${c.strategy} (${c.model}) | ${c.workers} x ${c.processes} proc | ${s.tokenCalls.min}-${s.tokenCalls.max} | ${s.runsWithFailure}/${s.runs} | ${s.failedCallers}/${s.totalCallers} | ${Math.round(s.waitP50.mean)} ms | ${s.otherShopWait ? `${Math.round(s.otherShopWait.mean)} ms` : "-"} |`,
      );
    }
    out.push(
      "",
      "Seeded simulation of the token endpoint behaviour, not calls to Shopify. Seed and parameters are in the table above so anyone can replay it.",
      "",
    );
  }
  out.push("## Sources", "", ...Object.values(SOURCES).map((s) => `- [${s.title}](${s.url})`), "");
  return out.join("\n");
}
