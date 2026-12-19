import { atLeast } from "../semver.ts";
import { FRAMEWORK_PACKAGE, fileEvidence, grep, isJsFile, lineOfIndex, lowestCopy } from "./context.ts";
import type { CodeFile, Evidence, RepoContext, Rule, RuleResult } from "./types.ts";

const pass = (message: string, evidence: Evidence[] = []): RuleResult => ({
  status: "pass",
  message,
  evidence,
});
const na = (message: string): RuleResult => ({ status: "na", message, evidence: [] });

/** First framework version that has future.expiringOfflineAccessTokens (from the packages' changelogs). */
export const EXPIRING_MIN: Record<string, string> = {
  "react-router": "1.1.0",
  remix: "4.1.0",
  express: "8.0.0",
};

/** First session-storage adapter version that writes refreshToken (checked in each npm tarball, 2026-12-18). */
export const STORAGE_MIN: Record<string, string | "serializes"> = {
  prisma: "8.0.0",
  drizzle: "4.0.0",
  postgresql: "6.0.0",
  mysql: "6.0.0",
  sqlite: "6.0.0",
  dynamodb: "6.0.0",
  mongodb: "serializes",
  redis: "serializes",
  kv: "serializes",
  memory: "serializes",
};

const FLAG_ON = /expiringOfflineAccessTokens\s*:\s*true\b/;
const FLAG_FALSE = /expiringOfflineAccessTokens\s*:\s*false\b/;
const FLAG_EXPR = /expiringOfflineAccessTokens\s*:\s*(?!true\b|false\b)[^,}\n]+/;

const jsCode = (ctx: RepoContext) => ctx.code.filter((f) => isJsFile(f.path));
const appCode = (ctx: RepoContext) => ctx.code.filter((f) => !f.ops);

export type FlagState = "on" | "false" | "conditional" | "off";

export function flagState(ctx: RepoContext): { state: FlagState; evidence: Evidence[] } {
  const js = jsCode(ctx);
  for (const [state, re] of [
    ["on", FLAG_ON],
    ["false", FLAG_FALSE],
    ["conditional", FLAG_EXPR],
  ] as const) {
    const ev = grep(js, re, 3);
    if (ev.length) return { state, evidence: ev };
  }
  return { state: "off", evidence: [] };
}

export function storageAdapter(ctx: RepoContext): {
  kind: string;
  version: string | null;
  evidence: Evidence[];
} {
  for (const kind of Object.keys(STORAGE_MIN)) {
    const name = `@shopify/shopify-app-session-storage-${kind}`;
    const copy = lowestCopy(ctx.inventory, name);
    const direct = ctx.inventory.direct.get(name);
    if (copy || direct) {
      const at = copy ?? { file: direct!.file, line: direct!.line, version: null };
      return {
        kind,
        version: copy?.version ?? null,
        evidence: [
          { file: at.file, line: at.line, text: `${name} ${copy?.version ?? direct?.range ?? ""}`.trim() },
        ],
      };
    }
  }
  const custom = grep(
    ctx.code,
    /implements\s+SessionStorage\b|\bstoreSession\s*[(:]|sessionStorage\s*:\s*new\s+(?!PrismaSessionStorage|MemorySessionStorage)\w+/,
    4,
  );
  if (custom.length) return { kind: "custom", version: null, evidence: custom };
  return { kind: "unknown", version: null, evidence: [] };
}

export function prismaSessionModel(
  ctx: RepoContext,
): { path: string; body: string; offset: number; text: string } | null {
  for (const s of ctx.prismaSchemas) {
    const m = /model\s+Session\s*\{([\s\S]*?)\n\}/.exec(s.text);
    if (m) return { path: s.path, body: m[1] ?? "", offset: m.index, text: s.text };
  }
  return null;
}

const isNodeApp = (ctx: RepoContext) =>
  ctx.framework === "react-router" || ctx.framework === "remix" || ctx.framework === "express";

// ---------------------------------------------------------------------------------------------------------------

export const T01_SDK: Rule = {
  id: "T01",
  area: "tokens",
  title: "App package supports expiring offline tokens",
  severity: "breaks",
  deadline: "jan1",
  source: "tokenFaq",
  fix: `npm install @shopify/shopify-app-react-router@latest   # or shopify-app-remix / shopify-app-express
# expiring offline tokens need react-router >= 1.1.0, remix >= 4.1.0, express >= 8.0.0`,
  check(ctx) {
    if (!isNodeApp(ctx) || !ctx.framework)
      return na("Not a Node Shopify app template; see the PHP / Ruby version rules.");
    const v = ctx.frameworkVersion;
    const min = EXPIRING_MIN[ctx.framework] as string;
    if (!v)
      return {
        status: "warn",
        message: `Could not resolve a version of ${FRAMEWORK_PACKAGE[ctx.framework]}.`,
        evidence: [],
      };
    const ev = [{ file: v.file, line: v.line, text: `${FRAMEWORK_PACKAGE[ctx.framework]} ${v.version}` }];
    const how = v.via === "range" ? " (lowest version the package.json range allows; no lockfile)" : "";
    if (atLeast(v.version, min))
      return pass(`${FRAMEWORK_PACKAGE[ctx.framework]} ${v.version}${how} has the expiring-token option.`, ev);
    return {
      status: "fail",
      message: `${FRAMEWORK_PACKAGE[ctx.framework]} ${v.version}${how} is older than ${min}, the first version that can request expiring offline tokens.`,
      evidence: ev,
    };
  },
};

export const T02_FLAG: Rule = {
  id: "T02",
  area: "tokens",
  title: "future.expiringOfflineAccessTokens is on",
  severity: "breaks",
  deadline: "jan1",
  source: "tokenFaq",
  fix: `// app/shopify.server.ts
const shopify = shopifyApp({
  // ...
  future: {
    expiringOfflineAccessTokens: true,
  },
});`,
  check(ctx) {
    if (!isNodeApp(ctx)) return na("Not a Node Shopify app template.");
    const { state, evidence } = flagState(ctx);
    if (state === "on") return pass("The flag is set to true.", evidence);
    if (state === "conditional")
      return {
        status: "warn",
        message: "The flag comes from an expression (env var?). Check what it evaluates to in production.",
        evidence,
      };
    if (state === "false")
      return {
        status: "fail",
        message:
          "The flag is explicitly false, so offline tokens never expire and the app gets delisted on Jan 1.",
        evidence,
      };
    return {
      status: "fail",
      message:
        "No expiringOfflineAccessTokens in the code, so new installs still get non-expiring offline tokens.",
      evidence: grep(jsCode(ctx), /shopifyApp\s*\(/, 1),
    };
  },
};

export const T03_STORAGE: Rule = {
  id: "T03",
  area: "tokens",
  title: "Session storage keeps the refresh token",
  severity: "breaks",
  deadline: "jan1",
  source: "tokenFaq",
  fix: `npm install @shopify/shopify-app-session-storage-prisma@latest   # >= 8.0.0 writes refreshToken
# custom storage: persist session.refreshToken and session.refreshTokenExpires,
# e.g. store session.toPropertyArray(true) and load with Session.fromPropertyArray(rows, true)`,
  check(ctx) {
    if (!isNodeApp(ctx)) return na("Not a Node Shopify app template.");
    const s = storageAdapter(ctx);
    if (s.kind === "custom") {
      const files = ctx.code.filter((f) => s.evidence.some((e) => e.file === f.path));
      const keeps = files.some((f) =>
        /refresh_?[Tt]oken|toPropertyArray\s*\(\s*true\s*\)|toObject\s*\(\s*\)/.test(f.code),
      );
      return keeps
        ? pass("Custom session storage maps the refresh token.", s.evidence)
        : {
            status: "fail",
            message:
              "Custom session storage never mentions refreshToken, so the refresh token is lost on save.",
            evidence: s.evidence,
          };
    }
    if (s.kind === "unknown")
      return { status: "warn", message: "Could not tell which session storage the app uses.", evidence: [] };
    const min = STORAGE_MIN[s.kind];
    if (min === "serializes")
      return pass(
        `The ${s.kind} adapter stores the whole serialized session, refresh token included.`,
        s.evidence,
      );
    if (!s.version)
      return {
        status: "warn",
        message: `No resolved version for the ${s.kind} adapter.`,
        evidence: s.evidence,
      };
    if (min && atLeast(s.version, min))
      return pass(`${s.kind} adapter ${s.version} writes refreshToken.`, s.evidence);
    return {
      status: "fail",
      message: `${s.kind} adapter ${s.version} is older than ${min}: it saves sessions without the refresh token, so the first refresh after a save fails.`,
      evidence: s.evidence,
    };
  },
};

export const T04_PRISMA_COLUMNS: Rule = {
  id: "T04",
  area: "tokens",
  title: "Prisma Session model has refreshToken + refreshTokenExpires",
  severity: "breaks",
  deadline: "jan1",
  source: "tokenFaq",
  fix: `model Session {
  // ...
  refreshToken        String?
  refreshTokenExpires DateTime?
}
// then: npx prisma migrate dev --name add_refresh_token`,
  check(ctx) {
    if (storageAdapter(ctx).kind !== "prisma") return na("Not using the Prisma session adapter.");
    const model = prismaSessionModel(ctx);
    if (!model)
      return {
        status: "warn",
        message: "Prisma adapter in use but no `model Session` in the schema files given.",
        evidence: [],
      };
    const rt = /\brefreshToken\s+String/.test(model.body);
    const rte = /\brefreshTokenExpires\s+DateTime/.test(model.body);
    const ev = fileEvidence(model.path, model.text, /model\s+Session\s*\{/);
    if (rt && rte) return pass("Both columns are in the Session model.", ev ? [ev] : []);
    const missing = [rt ? null : "refreshToken", rte ? null : "refreshTokenExpires"]
      .filter(Boolean)
      .join(" and ");
    return { status: "fail", message: `Session model is missing ${missing}.`, evidence: ev ? [ev] : [] };
  },
};

export const T05_MIGRATION: Rule = {
  id: "T05",
  area: "tokens",
  title: "A migration adds the refresh-token columns",
  severity: "risk",
  deadline: "jan1",
  source: "tokenFaq",
  fix: `npx prisma migrate dev --name add_refresh_token
# commit prisma/migrations/<timestamp>_add_refresh_token/migration.sql and run "prisma migrate deploy" on release`,
  check(ctx) {
    const model = prismaSessionModel(ctx);
    if (!model || !/\brefreshToken\s+String/.test(model.body))
      return na("No Prisma refresh-token columns to migrate.");
    const migrations = [...ctx.files.keys()].filter((p) => /migrations\/.+\.sql$/.test(p));
    if (!migrations.length) {
      const push = [...ctx.files].find(([p, t]) => p.endsWith("package.json") && /prisma\s+db\s+push/.test(t));
      return push
        ? pass("No migration files, but the scripts run `prisma db push`, which applies the schema.", [
            { file: push[0], line: 1, text: "prisma db push" },
          ])
        : {
            status: "manual",
            message: "No migration files were included. Make sure the production database has the two columns.",
            evidence: [],
          };
    }
    const adding = migrations.find((p) => /refresh_?[Tt]oken/.test(ctx.files.get(p) ?? ""));
    if (adding)
      return pass("A migration adds the columns.", [
        { file: adding, line: 1, text: adding.split("/").slice(-2).join("/") },
      ]);
    return {
      status: "warn",
      message: "The schema has the columns but no migration adds them; production may still lack them.",
      evidence: [],
    };
  },
};

const TOKEN_READ = /\.accessToken\b|access_token\b|\baccessToken\s*[:,})]/;
/** The file itself pulls a token out of storage (not one handed over by the library in this request). */
const STORAGE_READ =
  /\b(?:prisma|db|client|tx)\s*\.\s*\w+\s*\.\s*find\w*\s*\(|\$queryRaw\w*|\.findOne\s*\(|\.findFirst\s*\(|\.findUnique\s*\(|sessionStorage\s*\.\s*(?:loadSession|findSessionsByShop)|\bloadSession\s*\(|findSessionsByShop|\bgetOfflineSession\w*\s*\(|process\.env\.\w*(?:ACCESS_)?TOKEN|SHOPIFY_CONFIG\.accessToken/;
/** `{ session } = await authenticate.admin(request)` style: the library just loaded (and refreshed) this session. */
const SDK_SESSION =
  /\{[^}]*\bsession\b[^}]*\}\s*=\s*await\s+(?:shopify\s*\.\s*)?(?:authenticate\s*\.\s*(?:admin|webhook|flow|pos|fulfillmentService)|unauthenticated\s*\.\s*admin)\s*\(/;
const CALL_SITE =
  /X-Shopify-Access-Token['"]?\s*:\s*([^,}\n]+)|(?:clients\.(?:Graphql|Rest)|createAdmin(?:Rest)?ApiClient)\s*\(\s*\{[^)]*?\b(?:accessToken|session)\s*(?::\s*([^,}\n]+))?/gi;

/** Is `name` a parameter of some function in this file (so the caller decides where the token came from)? */
function isParameter(code: string, name: string): boolean {
  const n = name.replace(/[$]/g, "\\$&");
  return new RegExp(
    `(?:function\\s*\\w*\\s*|=\\s*(?:async\\s*)?)\\(\\s*(?:\\{[^)]*\\b${n}\\b[^)]*\\}|[^)]*\\b${n}\\s*[:,)])`,
  ).test(code);
}

/** `const token = session.accessToken` / `= await getAdminToken(shop)`: one assignment hop back to a stored token. */
function assignedFromToken(code: string, name: string): boolean {
  const m = new RegExp(`\\b${name}\\s*=(?!=)\\s*([^;\\n]+)`).exec(code);
  return Boolean(m && /access_?[Tt]oken|session|\w*Token\w*\s*\(/.test(m[1] ?? ""));
}

/**
 * Call sites that send a stored token to the Admin API themselves. A token counts when the file reads storage
 * itself and the value sent is a session/shop access token (Partner API tokens and tokens handed in as a
 * parameter are left to the caller; `session.accessToken` from authenticate.* in the same request is fine).
 */
export function rawTokenFiles(ctx: RepoContext): { file: CodeFile; evidence: Evidence[] }[] {
  const out: { file: CodeFile; evidence: Evidence[] }[] = [];
  for (const f of ctx.code) {
    if (!TOKEN_READ.test(f.code) || !STORAGE_READ.test(f.code)) continue;
    const sdkSession = SDK_SESSION.test(f.code);
    const evidence: Evidence[] = [];
    const re = new RegExp(CALL_SITE.source, "gi");
    for (let m = re.exec(f.code); m; m = re.exec(f.code)) {
      const expr = (m[1] ?? m[2] ?? "session.accessToken").trim().replace(/[\s)]+$/, "");
      if (
        !/access_?[Tt]oken|session|shop|store/i.test(expr) &&
        !(/^[A-Za-z_$][\w$]*$/.test(expr) && assignedFromToken(f.code, expr))
      )
        continue; // e.g. a Partner API token
      if (sdkSession && /^session\??\.accessToken$/.test(expr)) continue;
      if (
        /^[A-Za-z_$][\w$]*$/.test(expr) &&
        isParameter(f.code, expr) &&
        !new RegExp(`\\b${expr}\\s*=[^=]`).test(f.code)
      )
        continue;
      const line = lineOfIndex(f.code, m.index);
      evidence.push({ file: f.path, line, text: (f.text.split("\n")[line - 1] ?? "").trim().slice(0, 200) });
    }
    if (evidence.length) out.push({ file: f, evidence: evidence.slice(0, 3) });
  }
  return out;
}

export const T06_RAW_TOKEN: Rule = {
  id: "T06",
  area: "tokens",
  title: "No Admin API calls with a token read straight from the database",
  severity: "breaks",
  deadline: "jan1",
  source: "tokenFaq",
  fix: `// instead of reading session.accessToken from your DB and calling the API yourself:
const { admin } = await shopify.unauthenticated.admin(shop); // refreshes when the token is near expiry
const res = await admin.graphql(QUERY, { variables });`,
  check(ctx) {
    const hits = rawTokenFiles(ctx);
    if (!hits.length)
      return pass("Every Admin API call found goes through the library's clients, which refresh the token.");
    const app = hits.filter((h) => !h.file.ops);
    const evidence = hits.flatMap((h) => h.evidence).slice(0, 10);
    if (!app.length)
      return {
        status: "warn",
        message: `Only ops scripts (${hits.length}) read a stored token and call the API. They will start failing an hour after each refresh.`,
        evidence,
      };
    return {
      status: "fail",
      message: `${app.length} app file${app.length > 1 ? "s" : ""} read a stored access token and call the Admin API directly. With expiring tokens that copy dies after an hour and nothing refreshes it.`,
      evidence,
    };
  },
};

const OUTSIDE = {
  unauth: /\bunauthenticated\s*\.\s*admin\s*\(/,
  webhook: /authenticate\s*\.\s*webhook\s*\(/,
  job: /node-cron|cron\.schedule|\bCronJob\b|bullmq|new\s+Queue\s*\(|\bagenda\b|pg-boss|inngest|@trigger\.dev|schedule\.scheduleJob|setInterval\s*\(/,
};

export function outsideRequestCalls(ctx: RepoContext): Evidence[] {
  const code = appCode(ctx);
  const webhookAdmin = code.filter(
    (f) =>
      OUTSIDE.webhook.test(f.code) &&
      /\badmin\s*(?:\?\.|\.)\s*(?:graphql|rest)\b|\{[^}]*\badmin\b[^}]*\}\s*=\s*await\s+authenticate\s*\.\s*webhook/.test(
        f.code,
      ),
  );
  return [
    ...grep(code, OUTSIDE.unauth, 6),
    ...grep(webhookAdmin, OUTSIDE.webhook, 4),
    ...grep(code, OUTSIDE.job, 4),
  ];
}

const LOCK_RE =
  /pg_advisory\w*|FOR\s+UPDATE|redlock|async-mutex|\bMutex\b|acquireLock|withLock|single-?flight|inflightRefresh\w*|refreshPromise\w*|refreshing(?:Until|_until|Map|Promise)\b|\w*[lL]ease(?:Id|Until|Expires\w*|_id|_until)\b|\blease\s*=/g;

const LOG_LINE = /^\s*(?:console\.\w+|logger\.\w+|log\.\w+|throw\s+new\s+\w*Error)\s*\(/;
const SHOPIFY_SESSION = /\bsession\b|Session\b|offline|shopify/i;
const TOKEN_NEAR =
  /refresh_?[Tt]oken|grant_type|refreshToken|accessToken|access_token|offline\w*Token|refresh\w*\(/;

/**
 * Locks that guard the Shopify token itself: the lock line is code (not a log message) and within 6 lines there is
 * Shopify session / offline-token code plus token code. Locks around orders, jobs or another provider's token don't count.
 */
/**
 * In-process single flight keyed by shop: `if (!m.has(shop)) { m.set(shop, load().finally(() => m.delete(shop))) }`
 * around the SDK's offline-session load or a refresh. Counts when the guarded block touches the Shopify session and a
 * token; a cache of client-credentials tokens is a different token and does not count.
 */
function singleFlight(f: CodeFile): Evidence | null {
  const re = /\b(\w+)\.has\(\s*(\w+)\s*\)/g;
  for (let m = re.exec(f.code); m; m = re.exec(f.code)) {
    const [, map, key] = m;
    if (!/shop|session/i.test(key ?? "")) continue;
    const rest = f.code.slice(m.index, m.index + 3000);
    const set = new RegExp(`\\b${map}\\.set\\(\\s*${key}\\s*,`).exec(rest);
    if (
      !set ||
      !new RegExp(`\\.finally\\([^)]*\\)\\s*=>\\s*\\{?\\s*${map}\\.delete\\(\\s*${key}\\b`).test(rest)
    )
      continue;
    const block = rest.slice(0, set.index);
    if (/client_credentials/.test(block)) continue;
    if (!/unauthenticated\s*\.\s*admin|loadSession|\bload\w*\(|refresh/i.test(block)) continue;
    if (!SHOPIFY_SESSION.test(block) || !TOKEN_NEAR.test(block)) continue;
    const line = lineOfIndex(f.code, m.index);
    return { file: f.path, line, text: (f.text.split("\n")[line - 1] ?? "").trim().slice(0, 200) };
  }
  return null;
}

export function refreshLocks(ctx: RepoContext): Evidence[] {
  const out: Evidence[] = [];
  for (const f of ctx.code) {
    const sf = singleFlight(f);
    if (sf) {
      out.push(sf);
      continue;
    }
    const lines = f.code.split("\n");
    const re = new RegExp(LOCK_RE.source, "g");
    for (let m = re.exec(f.code); m; m = re.exec(f.code)) {
      const line = f.code.slice(0, m.index).split("\n").length;
      if (LOG_LINE.test(lines[line - 1] ?? "")) continue;
      const around = lines.slice(Math.max(0, line - 7), line + 6).join("\n");
      if (
        SHOPIFY_SESSION.test(around) &&
        TOKEN_NEAR.test(around) &&
        !/\bjob\w*\.id\b|LeaseLost/i.test(around)
      ) {
        out.push({ file: f.path, line, text: (f.text.split("\n")[line - 1] ?? "").trim().slice(0, 200) });
        break;
      }
    }
  }
  return out;
}

export const T07_REFRESH_LOCK: Rule = {
  id: "T07",
  area: "tokens",
  title: "Refreshes outside page loads are coordinated per shop",
  severity: "risk",
  deadline: "jan1",
  source: "invalidGrant",
  fix: `// one refresh per shop at a time, across instances: claim a short lease, then refresh
const claimed = await db.$executeRaw\`
  UPDATE "Session" SET "refreshingUntil" = now() + interval '30 seconds'
  WHERE id = \${id} AND ("refreshingUntil" IS NULL OR "refreshingUntil" < now())\`;
if (claimed === 1) { /* refresh, store the rotated pair, clear refreshingUntil */ }
else { /* keep using the current access token (still valid) or wait and re-read */ }`,
  check(ctx) {
    if (!isNodeApp(ctx)) return na("Applies to Node apps using the library's refresh.");
    const outside = outsideRequestCalls(ctx);
    if (!outside.length)
      return na("No Admin API use outside page loads found, so concurrent refreshes are unlikely.");
    const locks = refreshLocks(ctx);
    if (locks.length) return pass("Found a lock / lease next to the token refresh code.", locks.slice(0, 4));
    return {
      status: "warn",
      message: `${outside.length} place${outside.length > 1 ? "s call" : " calls"} the Admin API outside a page load (webhooks, unauthenticated.admin, jobs) and nothing coordinates the refresh. Two of them landing in the same 5-minute window both refresh with the same refresh token; one gets invalid_grant. Try the race lab tab with your numbers.`,
      evidence: outside.slice(0, 8),
    };
  },
};

const HANDROLLED =
  /grant_type['"]?\s*[:=,]\s*['"]refresh_token|['"]refresh_token['"]\s*,\s*grant_type|grant_type=refresh_token/;

export const T08_INVALID_GRANT: Rule = {
  id: "T08",
  area: "tokens",
  title: "Own refresh code handles invalid_grant",
  severity: "risk",
  deadline: "jan1",
  source: "invalidGrant",
  fix: `if (res.status === 401 || body.error === "invalid_grant") {
  // another worker may have rotated the pair a moment ago: re-read storage before giving up
  const fresh = await sessionStorage.loadSession(id);
  if (fresh?.refreshToken && fresh.refreshToken !== usedRefreshToken) return fresh;
  // really revoked (uninstall / 90 days unused): mark the shop for re-auth instead of retrying forever
}`,
  check(ctx) {
    const own = ctx.code.filter((f) => HANDROLLED.test(f.code));
    if (!own.length) return na("No hand-written refresh_token grant; the library handles the exchange.");
    const evidence = grep(own, HANDROLLED, 4);
    if (own.some((f) => /invalid_grant/.test(f.code)))
      return pass("The refresh code checks for invalid_grant.", evidence);
    return {
      status: "warn",
      message:
        "Hand-written refresh never checks for invalid_grant, so a lost race looks like an uninstall (or a crash).",
      evidence,
    };
  },
};

export const T09_ROTATION: Rule = {
  id: "T09",
  area: "tokens",
  title: "Own refresh code stores the rotated refresh token",
  severity: "breaks",
  deadline: "jan1",
  source: "tokenFaq",
  fix: `const body = await res.json();
await db.session.update({
  where: { id },
  data: {
    accessToken: body.access_token,
    expires: new Date(Date.now() + body.expires_in * 1000),
    refreshToken: body.refresh_token, // rotates on every refresh
    refreshTokenExpires: new Date(Date.now() + body.refresh_token_expires_in * 1000),
  },
});`,
  check(ctx) {
    const own = ctx.code.filter((f) => HANDROLLED.test(f.code));
    if (!own.length) return na("No hand-written refresh_token grant.");
    const evidence = grep(own, HANDROLLED, 4);
    const stores = own.some((f) =>
      /\.refresh_token\b|\[['"]refresh_token['"]\]|refresh_token\s*[,}]\s*=|\{[^}]*\brefresh_token\b[^}]*\}\s*=/.test(
        f.code,
      ),
    );
    return stores
      ? pass("The new refresh_token from the response is read and saved.", evidence)
      : {
          status: "fail",
          message:
            "The response's refresh_token is never read. Shopify rotates it on every refresh, so the second refresh fails.",
          evidence,
        };
  },
};

const DIRECT_OAUTH = /\/admin\/oauth\/access_token/;

export const T10_EXPIRING_PARAM: Rule = {
  id: "T10",
  area: "tokens",
  title: "Direct OAuth / token-exchange calls ask for expiring tokens",
  severity: "breaks",
  deadline: "jan1",
  source: "tokenFaq",
  fix: `// token exchange or authorization-code grant done by hand:
body: new URLSearchParams({
  client_id, client_secret, grant_type, subject_token, subject_token_type,
  requested_token_type: "urn:shopify:params:oauth:token-type:offline-access-token",
  expiring: "1",
})`,
  check(ctx) {
    const exchange = ctx.code
      .filter((f) => DIRECT_OAUTH.test(f.code))
      .filter((f) => /token-exchange|authorization_code|\bcode\b\s*[:,]/.test(f.code));
    if (!exchange.length) return na("No hand-written OAuth or token-exchange call.");
    const evidence = grep(exchange, DIRECT_OAUTH, 4);
    if (exchange.every((f) => /expiring['"]?\s*[:=,]\s*['"]?1|expiring=1/.test(f.code)))
      return pass("Sends expiring=1.", evidence);
    return {
      status: "fail",
      message: "Hand-written token request without expiring=1 still returns a non-expiring offline token.",
      evidence,
    };
  },
};

/** Calls into the archived shopify/shopify-api PHP library that create or use non-expiring offline tokens. */
const PHP_OLD_TOKEN =
  /\bOAuth::(?:begin|callback)\s*\(|\bUtils::loadOfflineSession\s*\(|\bnew\s+\\?(?:Shopify\\Auth\\)?FileSessionStorage\b/;
const PHP_NOT_EXPIRING = /exchangeUsingTokenExchange\s*\([^;]*\bexpiring\s*:\s*false\b/;
const PHP_NEW_TOKEN = /->\s*(?:exchangeUsingTokenExchange|refreshTokenExchangedAccessToken)\s*\(/;

export const T11_PHP_ARCHIVED_LIB: Rule = {
  id: "T11",
  area: "tokens",
  title: "PHP app gets and refreshes tokens through shopify-app-php",
  severity: "breaks",
  deadline: "jan1",
  source: "tokenFaq",
  fix: `// composer require shopify/shopify-app-php:^1.2
$app = new \\Shopify\\App\\ShopifyApp(clientId: $id, clientSecret: $secret);
// install / app home: token exchange returns an expiring offline token
$res = $app->exchangeUsingTokenExchange(accessMode: 'offline', idToken: $idToken);  // expiring defaults to true
// store accessToken, refreshToken, expires, refreshTokenExpires; before each background Admin call:
$fresh = $app->refreshTokenExchangedAccessToken($storedToken);  // save the rotated pair in one write`,
  check(ctx) {
    if (ctx.framework !== "php") return na("Not a PHP Shopify app.");
    const app = ctx.code.filter((f) => f.path.endsWith(".php") && !f.ops);
    const old = [...grep(app, PHP_OLD_TOKEN, 6), ...grep(app, PHP_NOT_EXPIRING, 3)];
    const modern = grep(app, PHP_NEW_TOKEN, 3);
    if (old.length)
      return {
        status: "fail",
        message: `${old.length} place${old.length > 1 ? "s still get or use" : " still gets or uses"} a non-expiring offline token: the archived shopify/shopify-api flow (OAuth::begin/callback, loadOfflineSession, file sessions) or token exchange with expiring: false. Nothing refreshes those tokens.`,
        evidence: old,
      };
    if (modern.some((e) => /refreshTokenExchangedAccessToken/.test(e.text)))
      return pass("Uses shopify-app-php token exchange and refresh.", modern);
    if (modern.length)
      return {
        status: "warn",
        message:
          "Token exchange is there, but nothing calls refreshTokenExchangedAccessToken, so background jobs will hold an expired token after an hour.",
        evidence: modern,
      };
    return {
      status: "manual",
      message:
        "No token exchange or archived OAuth calls found in PHP code. Check where offline tokens come from.",
      evidence: [],
    };
  },
};

export const TOKEN_RULES: readonly Rule[] = [
  T01_SDK,
  T02_FLAG,
  T03_STORAGE,
  T04_PRISMA_COLUMNS,
  T05_MIGRATION,
  T06_RAW_TOKEN,
  T07_REFRESH_LOCK,
  T08_INVALID_GRANT,
  T09_ROTATION,
  T10_EXPIRING_PARAM,
  T11_PHP_ARCHIVED_LIB,
];
