import { grep, lineOfIndex } from "./context.ts";
import type { DeadlineKey } from "./sources.ts";
import type { Evidence, RepoContext, Rule, RuleResult } from "./types.ts";

const MONTH: Record<string, string> = { January: "01", April: "04", July: "07", October: "10" };

/** ApiVersion.January26 -> 2026-01 */
export function enumToVersion(name: string): string | null {
  const m = /^(January|April|July|October)(\d\d)$/.exec(name);
  return m ? `20${m[2]}-${MONTH[m[1] as string]}` : null;
}

/** Which cutover an API version hits: >= 2026-07 is fine for now. */
export function versionDeadline(v: string): { key: DeadlineKey | "gone"; status: "fail" | "warn" | "pass" } {
  if (v < "2026-01") return { key: "gone", status: "fail" };
  if (v === "2026-01") return { key: "api202601", status: "fail" };
  if (v === "2026-04") return { key: "api202604", status: "warn" };
  return { key: "api202601", status: "pass" };
}

interface Pin {
  version: string;
  evidence: Evidence;
}

const CODE_PINS = [
  /ApiVersion\s*\.\s*((?:January|April|July|October)\d\d)\b/g,
  /api_?[Vv]ersion['"]?\s*(?:=>|[:=])\s*['"](20\d\d-\d\d)['"]/g,
  /API_VERSION\s*[:=]\s*['"](20\d\d-\d\d)['"]/g,
];

export function codePins(ctx: RepoContext): Pin[] {
  const pins: Pin[] = [];
  for (const f of ctx.code) {
    for (const re of CODE_PINS) {
      const rx = new RegExp(re.source, "g");
      for (let m = rx.exec(f.code); m; m = rx.exec(f.code)) {
        const raw = m[1] as string;
        const version = /^\d/.test(raw) ? raw : enumToVersion(raw);
        if (!version) continue;
        const line = lineOfIndex(f.code, m.index);
        pins.push({
          version,
          evidence: { file: f.path, line, text: (f.text.split("\n")[line - 1] ?? "").trim().slice(0, 200) },
        });
      }
    }
  }
  return pins;
}

function judge(pins: Pin[], what: string): RuleResult {
  const worst = pins.reduce<Pin | null>((a, p) => (!a || p.version < a.version ? p : a), null);
  if (!worst) return { status: "na", message: `No pinned API version in ${what.toLowerCase()}.`, evidence: [] };
  const d = versionDeadline(worst.version);
  const evidence = pins
    .filter((p) => versionDeadline(p.version).status !== "pass")
    .map((p) => p.evidence)
    .slice(0, 8);
  if (d.status === "pass")
    return {
      status: "pass",
      message: `Oldest pinned version in ${what.toLowerCase()} is ${worst.version}.`,
      evidence: [worst.evidence],
    };
  if (d.key === "gone")
    return {
      status: "fail",
      message: `${what} pins ${worst.version}, which is already past its access date; Shopify silently answers with the oldest supported version instead.`,
      evidence,
    };
  return {
    status: d.status,
    message: `${what} pins ${worst.version}. ${worst.version === "2026-01" ? "On Jan 16 2027 15:00 UTC" : "On Apr 16 2027 15:00 UTC"} it stops being accessible and Shopify falls forward to the oldest supported version, so response shapes change without a deploy.`,
    evidence,
  };
}

const VERSION_FIX = `// app/shopify.server.ts
import { ApiVersion } from "@shopify/shopify-app-react-router/server";
shopifyApp({ apiVersion: ApiVersion.October26 /* 2026-10, accessible until Oct 16 2027 */ });
// shopify.app.toml
[webhooks]
api_version = "2026-10"`;

export const V01_CODE_VERSION: Rule = {
  id: "V01",
  area: "versions",
  title: "App code is not pinned to API 2026-01 or older",
  severity: "breaks",
  deadline: "api202601",
  source: "versions",
  fix: VERSION_FIX,
  check: (ctx) => judge(codePins(ctx), "App code"),
};

export const V02_TOML_WEBHOOKS: Rule = {
  id: "V02",
  area: "versions",
  title: "Webhook api_version in shopify.app.toml is current",
  severity: "breaks",
  deadline: "api202601",
  source: "versions",
  fix: VERSION_FIX,
  check(ctx) {
    const pins: Pin[] = [];
    for (const t of ctx.tomls) {
      const re = /api_version\s*=\s*["'](20\d\d-\d\d)["']/g;
      for (let m = re.exec(t.text); m; m = re.exec(t.text)) {
        const line = lineOfIndex(t.text, m.index);
        pins.push({
          version: m[1] as string,
          evidence: { file: t.path, line, text: (t.text.split("\n")[line - 1] ?? "").trim() },
        });
      }
    }
    if (!ctx.tomls.length) return { status: "na", message: "No shopify.app.toml given.", evidence: [] };
    return judge(pins, "shopify.app.toml");
  },
};

export const V03_URL_VERSION: Rule = {
  id: "V03",
  area: "versions",
  title: "Hard-coded /admin/api/<version>/ URLs are current",
  severity: "breaks",
  deadline: "api202601",
  source: "versions",
  fix: "Build the URL from one constant (or use the library client) so the version lives in one place, then set it to 2026-10.",
  check(ctx) {
    const pins: Pin[] = grep(ctx.code, /\/admin\/api\/(20\d\d-\d\d)\//, 20).map((e) => ({
      version: /\/admin\/api\/(20\d\d-\d\d)\//.exec(e.text)?.[1] ?? "9999-99",
      evidence: e,
    }));
    return judge(pins, "Hard-coded Admin API URLs");
  },
};

export const VERSION_RULES: readonly Rule[] = [V01_CODE_VERSION, V02_TOML_WEBHOOKS, V03_URL_VERSION];
