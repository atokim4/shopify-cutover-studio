import { atLeast, parseVersion } from "../semver.ts";
import { grep } from "./context.ts";
import type { Resolved } from "../lockfile/index.ts";
import type { Evidence, RepoContext, Rule, RuleResult } from "./types.ts";

/** Patched versions per release. Source: SOURCES.secDec9 / SOURCES.secDec17. */
export const DEC9: Record<string, string> = {
  "@shopify/shopify-api": "15.1.4",
  "@shopify/shopify-app-express": "8.0.8",
  "@shopify/shopify-app-remix": "6.0.8",
  "@shopify/shopify-app-react-router": "4.0.6",
  shopify_api: "16.4.1",
  "shopify/shopify-app-php": "1.1.1",
};

export const DEC17: Record<string, string> = {
  "@shopify/shopify-api": "15.1.5",
  "@shopify/shopify-app-remix": "6.0.9",
  "@shopify/shopify-app-react-router": "4.0.7",
  "@shopify/shopify-app-express": "8.0.9",
  "@shopify/shopify-app-session-storage-redis": "9.0.0",
  shopify_api: "16.4.2",
  shopify_app: "23.0.6",
  "shopify/shopify-app-php": "1.2.0",
};

export function behind(
  ctx: RepoContext,
  table: Record<string, string>,
  only?: readonly string[],
): { copy: Resolved; min: string }[] {
  const out: { copy: Resolved; min: string }[] = [];
  for (const copy of ctx.inventory.packages) {
    const min = table[copy.name];
    if (!min || (only && !only.includes(copy.name))) continue;
    if (!parseVersion(copy.version)) continue;
    if (!atLeast(copy.version, min)) out.push({ copy, min });
  }
  return out;
}

const ev = (rows: { copy: Resolved; min: string }[]): Evidence[] =>
  rows.map(({ copy, min }) => ({
    file: copy.file,
    line: copy.line,
    text: `${copy.name} ${copy.version}${copy.via === "range" ? " (range floor)" : ""} < ${min}`,
  }));

function majorNote(rows: { copy: Resolved; min: string }[]): string {
  const old = rows.filter(
    ({ copy, min }) => (parseVersion(copy.version)?.[0] ?? 0) < (parseVersion(min)?.[0] ?? 0),
  );
  return old.length
    ? ` ${old.map((r) => r.copy.name).join(", ")} ${old.length > 1 ? "are" : "is"} a major version behind; the advisory lists no patched release for that major.`
    : "";
}

function versionRule(
  id: string,
  title: string,
  table: Record<string, string>,
  deadline: Rule["deadline"],
  source: Rule["source"],
  what: string,
  fix: string,
): Rule {
  return {
    id,
    area: "security",
    title,
    severity: "risk",
    deadline,
    source,
    fix,
    check(ctx): RuleResult {
      const known = ctx.inventory.packages.filter((p) => table[p.name]);
      if (!known.length)
        return { status: "na", message: "None of the patched packages are in this repo.", evidence: [] };
      const rows = behind(ctx, table);
      if (!rows.length)
        return {
          status: "pass",
          message: `All ${known.length} resolved cop${known.length > 1 ? "ies are" : "y is"} at or above the patched versions.`,
          evidence: [],
        };
      const transitive = rows.filter(
        (r) => !ctx.inventory.direct.has(r.copy.name) && r.copy.via === "lockfile",
      ).length;
      if (rows.every((r) => r.copy.via === "range"))
        return {
          status: "warn",
          message: `No lockfile, and the package.json range still allows versions below the patch (${what}). Pin the range to the patched version so no install can resolve an older one.${majorNote(rows)}`,
          evidence: ev(rows),
        };
      return {
        status: "fail",
        message: `${rows.length} resolved cop${rows.length > 1 ? "ies are" : "y is"} below the patch (${what}).${transitive ? ` ${transitive} of them only as a transitive dependency, which a package.json bump alone does not fix.` : ""}${majorNote(rows)}`,
        evidence: ev(rows),
      };
    },
  };
}

export const S01_DEC9 = versionRule(
  "S01",
  "Dec 9 ID token validation fix installed",
  DEC9,
  "secDec9",
  "secDec9",
  "ID token validation",
  `npm install @shopify/shopify-app-react-router@^4.0.7 @shopify/shopify-api@^15.1.5
npm ls @shopify/shopify-api   # every copy must be >= 15.1.4 (>= 15.1.5 for Dec 17)
# PHP: composer require shopify/shopify-app-php:^1.2   Ruby: bundle update shopify_api shopify_app`,
);

export const S02_DEC17 = versionRule(
  "S02",
  "Dec 17 security release installed",
  DEC17,
  "secDec17",
  "secDec17",
  "app proxy signatures, REST id encoding, error boundary output",
  `npm install @shopify/shopify-app-react-router@^4.0.7   # remix ^6.0.9, express ^8.0.9
npm install @shopify/shopify-api@^15.1.5
# Redis session storage: @shopify/shopify-app-session-storage-redis@^9.0.0
# PHP: shopify/shopify-app-php ^1.2.0   Ruby: shopify_api >= 16.4.2, shopify_app >= 23.0.6`,
);

const APP_PROXY =
  /authenticate\s*\.\s*public\s*\.\s*appProxy|\bappProxy\s*\(|verifyAppProxy|validateAppProxy|ShopifyApp::AppProxyVerification|app_proxy|AppProxy/;

export const S03_APP_PROXY: Rule = {
  id: "S03",
  area: "security",
  title: "App proxy routes run on a patched signature check",
  severity: "breaks",
  deadline: "secDec17",
  source: "secDec17",
  fix: `npm install @shopify/shopify-api@^15.1.5   # app proxy signature validation fix (GHSA-r8hc-xqqh-wh38)
# PHP shopify-app-php ^1.2.0 (GHSA-c9hc-rqfx-qv7f), Ruby shopify_app >= 23.0.6 (GHSA-w45j-g363-r9hq)`,
  check(ctx) {
    const uses = grep(ctx.code, APP_PROXY, 6);
    const tomlProxy = ctx.tomls.find((t) => /\[app_proxy\]/.test(t.text));
    if (!uses.length && !tomlProxy) return { status: "na", message: "No app proxy found.", evidence: [] };
    const rows = behind(ctx, DEC17, ["@shopify/shopify-api", "shopify/shopify-app-php", "shopify_app"]);
    const evidence = [
      ...uses.slice(0, 4),
      ...(tomlProxy
        ? [
            {
              file: tomlProxy.path,
              line: tomlProxy.text.slice(0, tomlProxy.text.indexOf("[app_proxy]")).split("\n").length,
              text: "[app_proxy]",
            },
          ]
        : []),
      ...ev(rows),
    ];
    if (!rows.length)
      return {
        status: "pass",
        message: "The app uses an app proxy and the signature check package is patched.",
        evidence,
      };
    return {
      status: "fail",
      message:
        "The app serves app proxy routes and the package that checks their signatures is below the Dec 17 fix.",
      evidence,
    };
  },
};

export const S04_RUBY_CRITICAL: Rule = {
  id: "S04",
  area: "security",
  title: "Ruby shopify_api has the three critical fixes",
  severity: "breaks",
  deadline: "secDec17",
  source: "secDec17",
  fix: `bundle update shopify_api shopify_app   # shopify_api >= 16.4.2, shopify_app >= 23.0.6
grep -A1 "^    shopify_api " Gemfile.lock`,
  check(ctx) {
    const copies = ctx.inventory.packages.filter((p) => p.name === "shopify_api");
    if (!copies.length) return { status: "na", message: "Not a Ruby app.", evidence: [] };
    const rows = behind(ctx, DEC17, ["shopify_api"]);
    if (!rows.length) return { status: "pass", message: "shopify_api is 16.4.2 or newer.", evidence: [] };
    return {
      status: "fail",
      message:
        "shopify_api below 16.4.2 misses three critical fixes (session token + webhook signature validation, OAuth cookie validation, active session isolation).",
      evidence: ev(rows),
    };
  },
};

export const SECURITY_RULES: readonly Rule[] = [S01_DEC9, S02_DEC17, S03_APP_PROXY, S04_RUBY_CRITICAL];
