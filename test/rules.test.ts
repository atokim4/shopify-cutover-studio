import { describe, expect, it } from "vitest";
import { fromTexts } from "../src/ingest/files.ts";
import { audit, RULES } from "../src/rules/index.ts";
import { blankComments } from "../src/rules/context.ts";
import { DEADLINES, SOURCES } from "../src/rules/sources.ts";

const RR = "@shopify/shopify-app-react-router";
const lock = (pk: Record<string, string>) =>
  JSON.stringify(
    {
      lockfileVersion: 3,
      packages: Object.fromEntries(Object.entries(pk).map(([n, v]) => [`node_modules/${n}`, { version: v }])),
    },
    null,
    2,
  );
const pkg = (deps: Record<string, string>) => JSON.stringify({ dependencies: deps }, null, 2);

const SERVER_ON = `import { shopifyApp, ApiVersion } from "${RR}/server";
import { PrismaSessionStorage } from "@shopify/shopify-app-session-storage-prisma";
const shopify = shopifyApp({
  apiVersion: ApiVersion.October26,
  sessionStorage: new PrismaSessionStorage(prisma),
  future: { expiringOfflineAccessTokens: true },
});
export default shopify;`;
const SCHEMA_OK = `model Session {
  id String @id
  accessToken String
  refreshToken String?
  refreshTokenExpires DateTime?
}`;

/** A healthy react-router app; override any file. */
function app(over: Record<string, string> = {}) {
  const base: Record<string, string> = {
    "package.json": pkg({ [RR]: "^4.0.7", "@shopify/shopify-app-session-storage-prisma": "^11.0.0" }),
    "package-lock.json": lock({
      [RR]: "4.0.7",
      "@shopify/shopify-api": "15.1.5",
      "@shopify/shopify-app-session-storage-prisma": "11.0.4",
    }),
    "app/shopify.server.ts": SERVER_ON,
    "prisma/schema.prisma": SCHEMA_OK,
    "prisma/migrations/20261201_add_refresh/migration.sql": `ALTER TABLE "Session" ADD COLUMN "refreshToken" TEXT;`,
    "shopify.app.toml": `client_id = "x"\n[webhooks]\napi_version = "2026-10"\n`,
  };
  for (const [k, v] of Object.entries(over)) {
    if (v === "") delete base[k];
    else base[k] = v;
  }
  return audit(
    fromTexts(
      "t",
      Object.entries(base).map(([path, text]) => ({ path, text })),
    ),
  );
}
const status = (a: ReturnType<typeof app>, id: string) => a.findings.find((f) => f.rule.id === id)!.status;
const finding = (a: ReturnType<typeof app>, id: string) => a.findings.find((f) => f.rule.id === id)!;

describe("rule catalogue", () => {
  it("has 26 rules with unique ids", () => {
    expect(RULES).toHaveLength(26);
    expect(new Set(RULES.map((r) => r.id)).size).toBe(26);
  });
  it.each(RULES.map((r) => [r.id, r] as const))("%s cites a source, a deadline and a fix", (_id, r) => {
    expect(SOURCES[r.source].url).toMatch(/^https:\/\/(shopify\.dev|community\.shopify\.dev)\//);
    expect(DEADLINES[r.deadline].date).toMatch(/^202[67]-\d\d-\d\d$/);
    expect(r.fix.length).toBeGreaterThan(20);
  });
  it("a healthy app has no failures", () => {
    const a = app();
    expect(a.findings.filter((f) => f.status === "fail").map((f) => f.rule.id)).toEqual([]);
  });
  it("a crashing rule becomes a warning, not a broken page", () => {
    const a = audit(fromTexts("x", [{ path: "package.json", text: "{}" }]));
    expect(a.findings).toHaveLength(26);
  });
});

describe("blankComments", () => {
  it("keeps length and line breaks", () => {
    const src = `a // c1\nb /* c2\nc2 */ d\n"// not a comment"`;
    const out = blankComments(src);
    expect(out.length).toBe(src.length);
    expect(out.split("\n").length).toBe(4);
    expect(out).not.toContain("c1");
    expect(out).not.toContain("c2");
    expect(out).toContain('"// not a comment"');
  });
  it("hash comments for ruby/python", () => {
    expect(blankComments("x = 1 # note\n", true)).not.toContain("note");
  });
});

describe("T01-T05 expiring offline tokens", () => {
  it("T01 old react-router fails", () => {
    expect(status(app({ "package-lock.json": lock({ [RR]: "1.0.2" }) }), "T01")).toBe("fail");
  });
  it("T01 range floor is used without a lockfile and says so", () => {
    const a = app({ "package-lock.json": "", "package.json": pkg({ [RR]: "^1.1.0" }) });
    expect(finding(a, "T01").status).toBe("pass");
    expect(finding(a, "T01").message).toMatch(/no lockfile/);
  });
  it("T01 remix 4.0 fails, 4.1 passes", () => {
    const remix = "@shopify/shopify-app-remix";
    expect(
      status(
        app({ "package.json": pkg({ [remix]: "4.0.0" }), "package-lock.json": lock({ [remix]: "4.0.0" }) }),
        "T01",
      ),
    ).toBe("fail");
    expect(
      status(
        app({ "package.json": pkg({ [remix]: "4.1.0" }), "package-lock.json": lock({ [remix]: "4.1.0" }) }),
        "T01",
      ),
    ).toBe("pass");
  });
  it("T01 n/a for PHP", () => {
    const a = audit(
      fromTexts("php", [
        { path: "composer.json", text: JSON.stringify({ require: { "shopify/shopify-app-php": "^1.2" } }) },
      ]),
    );
    expect(status(a, "T01")).toBe("na");
  });
  it("T02 flag missing / false / conditional / commented out", () => {
    expect(
      status(
        app({ "app/shopify.server.ts": SERVER_ON.replace("expiringOfflineAccessTokens: true", "") }),
        "T02",
      ),
    ).toBe("fail");
    expect(status(app({ "app/shopify.server.ts": SERVER_ON.replace("true", "false") }), "T02")).toBe("fail");
    expect(
      status(
        app({ "app/shopify.server.ts": SERVER_ON.replace("true", "process.env.EXPIRING !== 'false'") }),
        "T02",
      ),
    ).toBe("warn");
    expect(
      status(
        app({
          "app/shopify.server.ts": SERVER_ON.replace("future: {", "// future: {").replace(
            "expiringOfflineAccessTokens: true",
            "// expiringOfflineAccessTokens: true",
          ),
        }),
        "T02",
      ),
    ).toBe("fail");
  });
  it("T03 prisma adapter below 8.0.0 drops the refresh token", () => {
    const a = app({
      "package-lock.json": lock({ [RR]: "4.0.7", "@shopify/shopify-app-session-storage-prisma": "6.0.9" }),
    });
    expect(status(a, "T03")).toBe("fail");
    expect(finding(a, "T03").message).toMatch(/older than 8\.0\.0/);
  });
  it("T03 serializing adapters pass", () => {
    const redis = "@shopify/shopify-app-session-storage-redis";
    const a = app({
      "package.json": pkg({ [RR]: "4.0.7", [redis]: "9.0.0" }),
      "package-lock.json": lock({ [RR]: "4.0.7", [redis]: "9.0.0" }),
      "prisma/schema.prisma": "",
    });
    expect(status(a, "T03")).toBe("pass");
  });
  it("T03 custom storage with / without refreshToken", () => {
    const base = {
      "package.json": pkg({ [RR]: "4.0.7" }),
      "package-lock.json": lock({ [RR]: "4.0.7" }),
      "prisma/schema.prisma": "",
    };
    const good = `export class DbStorage implements SessionStorage { async storeSession(s) { await db.put({ ...s, refreshToken: s.refreshToken }); return true; } }`;
    const bad = `export class DbStorage implements SessionStorage { async storeSession(s) { await db.put({ id: s.id, accessToken: s.accessToken }); return true; } }`;
    expect(status(app({ ...base, "app/storage.server.ts": good }), "T03")).toBe("pass");
    expect(status(app({ ...base, "app/storage.server.ts": bad }), "T03")).toBe("fail");
  });
  it("T04 missing columns", () => {
    const a = app({ "prisma/schema.prisma": "model Session {\n  id String @id\n  accessToken String\n}" });
    expect(status(a, "T04")).toBe("fail");
    expect(finding(a, "T04").message).toMatch(/refreshToken and refreshTokenExpires/);
  });
  it("T05 schema has columns but no migration adds them", () => {
    expect(
      status(
        app({
          "prisma/migrations/20261201_add_refresh/migration.sql": "",
          "prisma/migrations/2024_init/migration.sql": "CREATE TABLE x();",
        }),
        "T05",
      ),
    ).toBe("warn");
  });
  it("T05 prisma db push counts", () => {
    const a = app({
      "prisma/migrations/20261201_add_refresh/migration.sql": "",
      "package.json": JSON.stringify({
        scripts: { setup: "prisma generate && prisma db push" },
        dependencies: { [RR]: "^4.0.7", "@shopify/shopify-app-session-storage-prisma": "^11" },
      }),
    });
    expect(status(a, "T05")).toBe("pass");
  });
});

describe("T06 raw stored tokens", () => {
  const raw = `import prisma from "../db.server";
export async function sync(shop) {
  const s = await prisma.session.findFirst({ where: { shop, isOnline: false } });
  return fetch(\`https://\${shop}/admin/api/2026-10/graphql.json\`, { headers: { "X-Shopify-Access-Token": s.accessToken } });
}`;
  it("app code reading the token from the DB fails", () => {
    expect(status(app({ "app/jobs/sync.server.ts": raw }), "T06")).toBe("fail");
  });
  it("the same in scripts/ is only a warning", () => {
    expect(status(app({ "scripts/backfill.mjs": raw }), "T06")).toBe("warn");
  });
  it("a one-off script in the repo root is only a warning; a root server file is app code", () => {
    expect(status(app({ "test-graphql.mjs": raw }), "T06")).toBe("warn");
    expect(status(app({ "check-sessions.js": raw }), "T06")).toBe("warn");
    expect(status(app({ "server.js": raw }), "T06")).toBe("fail");
    expect(status(app({ "app/test-graphql.server.ts": raw }), "T06")).toBe("fail");
  });
  it("session from authenticate.admin in the same request is fine", () => {
    const ok = `export const loader = async ({ request }) => {
  const { session } = await authenticate.admin(request);
  const rows = await db.bundle.findMany({ where: { shop: session.shop } });
  return fetch(url, { headers: { "X-Shopify-Access-Token": session.accessToken } });
};`;
    expect(status(app({ "app/routes/app.x.tsx": ok }), "T06")).toBe("pass");
  });
  it("a Partner API token is not an Admin offline token", () => {
    const partner = `const cfg = await db.config.findFirst(); fetch(u, { headers: { "X-Shopify-Access-Token": partnerConfig.token } });`;
    expect(status(app({ "app/partner.server.ts": partner }), "T06")).toBe("pass");
  });
  it("follows one assignment hop", () => {
    const hop = `const s = await prisma.session.findFirst({ where: { shop } });
const token = s.accessToken;
await fetch(u, { headers: { "X-Shopify-Access-Token": token } });`;
    expect(status(app({ "app/routes/proxy.tsx": hop }), "T06")).toBe("fail");
  });
  it("token handed in as a parameter is left to the caller", () => {
    const param = `const rows = await prisma.log.findMany();
export async function call({ shop, accessToken }) { return fetch(u, { headers: { "X-Shopify-Access-Token": accessToken } }); }`;
    expect(status(app({ "app/lib/call.server.ts": param }), "T06")).toBe("pass");
  });
  it("raw SQL session reads count", () => {
    const sql =
      'const rows = await prisma.$queryRaw`SELECT "accessToken" FROM "Session"`;\nconst accessToken = rows[0].accessToken;\nawait fetch(u, { headers: { \'X-Shopify-Access-Token\': accessToken } });';
    expect(status(app({ "app/routes/api.debug.tsx": sql }), "T06")).toBe("fail");
  });
  it("admin api client built from a loaded session", () => {
    const client = `const session = await sessionStorage.loadSession(id);
const c = createAdminApiClient({ storeDomain: shop, apiVersion: "2026-10", accessToken: session.accessToken });`;
    expect(status(app({ "app/worker.server.ts": client }), "T06")).toBe("fail");
  });
});

describe("T07 refresh coordination", () => {
  const cron = `import cron from "node-cron";
cron.schedule("*/5 * * * *", async () => { const { admin } = await shopify.unauthenticated.admin(shop); await admin.graphql(Q); });`;
  it("background Admin API use without a lock warns", () => {
    const a = app({ "app/cron.server.ts": cron });
    expect(status(a, "T07")).toBe("warn");
    expect(finding(a, "T07").evidence.length).toBeGreaterThan(0);
  });
  it("n/a when everything runs inside page loads", () => {
    expect(status(app(), "T07")).toBe("na");
  });
  it("a lease on the session row passes", () => {
    const lease = `const claimed = await prisma.session.updateMany({
  where: { id: offlineId, offlineTokenLeaseUntil: null },
  data: { offlineTokenLeaseUntil: new Date(Date.now() + 30000) },
});
if (claimed.count) await refreshAccessToken(session.refreshToken);`;
    expect(status(app({ "app/cron.server.ts": cron, "app/token.server.ts": lease }), "T07")).toBe("pass");
  });
  it("a log line mentioning 'refreshing' is not a lock", () => {
    const log = `console.log("refreshing access token with refreshToken"); const leaseOk = 1;`;
    expect(status(app({ "app/cron.server.ts": cron, "app/log.server.ts": log }), "T07")).toBe("warn");
  });
  it("a job lease is not a token lock", () => {
    const job = `if (!(await renewLease(job.id, workerId))) throw new LeaseLostError(); const leaseUntil = 1; session.accessToken;`;
    expect(status(app({ "app/cron.server.ts": cron, "app/jobs.server.ts": job }), "T07")).toBe("warn");
  });
  it("an in-process single flight per shop around the offline session load passes", () => {
    const sf = `const loads = new Map();
export function offlineAdmin(shop) {
  if (!loads.has(shop)) {
    const load = shopify.unauthenticated.admin(shop)
      .then((ctx) => { if (!ctx.session.accessToken) throw new Error("no offline session"); return ctx; })
      .finally(() => loads.delete(shop));
    loads.set(shop, load);
  }
  return loads.get(shop);
}`;
    const a = app({ "app/cron.server.ts": cron, "app/offline.server.ts": sf });
    expect(status(a, "T07")).toBe("pass");
    expect(finding(a, "T07").evidence[0]?.file).toBe("app/offline.server.ts");
  });
  it("a single flight around a client-credentials token or keyed by order is not a refresh lock", () => {
    const cc = `const pending = new Map();
export function token(shop) {
  if (!pending.has(shop)) {
    const p = fetch(url, { body: new URLSearchParams({ grant_type: "client_credentials" }) })
      .then((r) => r.json()).then((b) => b.access_token).finally(() => pending.delete(shop));
    pending.set(shop, p);
  }
  return pending.get(shop);
}`;
    const order = `const busy = new Map();
export function sync(orderId) {
  if (!busy.has(orderId)) { const p = loadOrder(orderId).finally(() => busy.delete(orderId)); busy.set(orderId, p); }
  return busy.get(orderId);
}`;
    expect(status(app({ "app/cron.server.ts": cron, "app/cc.server.ts": cc }), "T07")).toBe("warn");
    expect(status(app({ "app/cron.server.ts": cron, "app/order.server.ts": order }), "T07")).toBe("warn");
  });
  it("webhook handlers that use admin count as outside a page load", () => {
    const wh = `export const action = async ({ request }) => { const { admin, payload } = await authenticate.webhook(request); await admin.graphql(Q); };`;
    expect(status(app({ "app/routes/webhooks.orders.tsx": wh }), "T07")).toBe("warn");
  });
});

describe("T08-T10 hand-written OAuth", () => {
  const own = (
    extra: string,
  ) => `const res = await fetch(\`https://\${shop}/admin/oauth/access_token\`, { method: "POST", body: JSON.stringify({ client_id, client_secret, grant_type: "refresh_token", refresh_token: rt }) });
const body = await res.json();
${extra}`;
  it("T08 no invalid_grant handling warns; handling passes; n/a without own code", () => {
    expect(
      status(app({ "app/refresh.server.ts": own("save(body.access_token, body.refresh_token);") }), "T08"),
    ).toBe("warn");
    expect(
      status(
        app({
          "app/refresh.server.ts": own(
            "if (body.error === 'invalid_grant') reauth(); save(body.refresh_token);",
          ),
        }),
        "T08",
      ),
    ).toBe("pass");
    expect(status(app(), "T08")).toBe("na");
  });
  it("T09 rotated refresh token must be stored", () => {
    expect(status(app({ "app/refresh.server.ts": own("save(body.access_token);") }), "T09")).toBe("fail");
    expect(
      status(app({ "app/refresh.server.ts": own("save(body.access_token, body.refresh_token);") }), "T09"),
    ).toBe("pass");
  });
  it("T10 token exchange without expiring=1 fails", () => {
    const tx = `await fetch(\`https://\${shop}/admin/oauth/access_token\`, { method: "POST", body: new URLSearchParams({ client_id, client_secret, grant_type: "urn:ietf:params:oauth:grant-type:token-exchange", subject_token }) });`;
    expect(status(app({ "app/auth.server.ts": tx }), "T10")).toBe("fail");
    expect(
      status(
        app({ "app/auth.server.ts": tx.replace("subject_token })", 'subject_token, expiring: "1" })') }),
        "T10",
      ),
    ).toBe("pass");
    expect(status(app(), "T10")).toBe("na");
  });
});

describe("V01-V03 API versions", () => {
  it("V01 ApiVersion.January26 fails, April26 warns, October26 passes", () => {
    expect(status(app({ "app/shopify.server.ts": SERVER_ON.replace("October26", "January26") }), "V01")).toBe(
      "fail",
    );
    expect(status(app({ "app/shopify.server.ts": SERVER_ON.replace("October26", "April26") }), "V01")).toBe(
      "warn",
    );
    expect(status(app(), "V01")).toBe("pass");
  });
  it("V01 already-gone versions fail with the fall-forward explanation", () => {
    const a = app({ "app/shopify.server.ts": SERVER_ON.replace("October26", "July25") });
    expect(finding(a, "V01").message).toMatch(/oldest supported/);
  });
  it("V01 string pins too", () => {
    expect(
      status(app({ "app/shopify.server.ts": SERVER_ON.replace("ApiVersion.October26", '"2026-01"') }), "V01"),
    ).toBe("fail");
  });
  it("V02 toml webhook version", () => {
    expect(status(app({ "shopify.app.toml": `[webhooks]\napi_version = "2026-01"\n` }), "V02")).toBe("fail");
    expect(status(app({ "shopify.app.toml": "" }), "V02")).toBe("na");
  });
  it("V03 hard-coded URL versions", () => {
    expect(
      status(app({ "app/x.server.ts": "fetch(`https://${shop}/admin/api/2024-04/orders.json`)" }), "V03"),
    ).toBe("fail");
    expect(
      status(app({ "app/x.server.ts": "fetch(`https://${shop}/admin/api/2026-07/graphql.json`)" }), "V03"),
    ).toBe("pass");
  });
});

describe("S01-S04 security releases", () => {
  it("S01 Dec 9: react-router 4.0.5 fails, 4.0.6 passes", () => {
    expect(
      status(app({ "package-lock.json": lock({ [RR]: "4.0.5", "@shopify/shopify-api": "15.1.4" }) }), "S01"),
    ).toBe("fail");
    expect(
      status(app({ "package-lock.json": lock({ [RR]: "4.0.6", "@shopify/shopify-api": "15.1.4" }) }), "S01"),
    ).toBe("pass");
  });
  it("S02 Dec 17: 4.0.6 fails, 4.0.7 + api 15.1.5 passes", () => {
    expect(
      status(app({ "package-lock.json": lock({ [RR]: "4.0.6", "@shopify/shopify-api": "15.1.4" }) }), "S02"),
    ).toBe("fail");
    expect(status(app(), "S02")).toBe("pass");
  });
  it("S02 flags a transitive old copy and says a package.json bump won't fix it", () => {
    const l = JSON.stringify({
      packages: {
        [`node_modules/${RR}`]: { version: "4.0.7" },
        "node_modules/@shopify/shopify-api": { version: "15.1.5" },
        "node_modules/x/node_modules/@shopify/shopify-api": { version: "15.1.2" },
      },
    });
    const a = app({ "package-lock.json": l });
    expect(status(a, "S02")).toBe("fail");
    expect(finding(a, "S02").message).toMatch(/transitive/);
  });
  it("S02 notes when a major version has no listed patch", () => {
    expect(finding(app({ "package-lock.json": lock({ [RR]: "1.1.0" }) }), "S02").message).toMatch(
      /major version behind/,
    );
  });
  it("S03 app proxy on an unpatched shopify-api fails; patched passes; none is n/a", () => {
    const proxy = {
      "app/routes/proxy.tsx":
        "export const loader = async ({ request }) => { await authenticate.public.appProxy(request); };",
    };
    expect(
      status(
        app({ ...proxy, "package-lock.json": lock({ [RR]: "4.0.6", "@shopify/shopify-api": "15.1.4" }) }),
        "S03",
      ),
    ).toBe("fail");
    expect(status(app(proxy), "S03")).toBe("pass");
    expect(status(app(), "S03")).toBe("na");
  });
  it("S03 [app_proxy] in the toml counts as app proxy use", () => {
    expect(
      status(
        app({
          "shopify.app.toml": '[app_proxy]\nurl = "https://x"\n',
          "package-lock.json": lock({ [RR]: "4.0.6", "@shopify/shopify-api": "15.1.4" }),
        }),
        "S03",
      ),
    ).toBe("fail");
  });
  it("S04 Ruby shopify_api below 16.4.2", () => {
    const rb = (v: string) =>
      audit(fromTexts("rb", [{ path: "Gemfile.lock", text: `GEM\n  specs:\n    shopify_api (${v})\n` }]));
    expect(status(rb("16.4.1"), "S04")).toBe("fail");
    expect(status(rb("16.4.2"), "S04")).toBe("pass");
  });
  it("PHP below 1.2.0 fails both releases' checks appropriately", () => {
    const php = (v: string) =>
      audit(
        fromTexts("php", [
          {
            path: "composer.lock",
            text: JSON.stringify({ packages: [{ name: "shopify/shopify-app-php", version: v }] }),
          },
        ]),
      );
    expect(status(php("1.1.0"), "S01")).toBe("fail");
    expect(status(php("1.1.1"), "S01")).toBe("pass");
    expect(status(php("1.1.1"), "S02")).toBe("fail");
    expect(status(php("1.2.0"), "S02")).toBe("pass");
  });
});

describe("I01-I06 ids", () => {
  it("I01 since_id checkpoint on orders fails", () => {
    expect(
      status(
        app({
          "app/sync.server.ts":
            "const res = await fetch(`/admin/api/2026-10/orders.json?since_id=${lastOrderId}`);",
        }),
        "I01",
      ),
    ).toBe("fail");
  });
  it("I01 ignores the app's own ids", () => {
    expect(
      status(
        app({
          "app/x.server.ts": "const maxId = Math.max(...rows.map(r => r.rowNumber)); let lastId = counter;",
        }),
        "I01",
      ),
    ).toBe("pass");
  });
  it("I02 sortKey: ID on products warns", () => {
    expect(
      status(
        app({
          "app/q.server.ts":
            "const Q = `#graphql\nquery { products(first: 10, sortKey: ID) { nodes { id } } }`;",
        }),
        "I02",
      ),
    ).toBe("warn");
  });
  it("I03 newer-by-id comparison on orders warns", () => {
    expect(
      status(
        app({ "app/x.server.ts": "const newest = orders.filter(o => o.id > lastSeen.id); // order ids" }),
        "I03",
      ),
    ).toBe("warn");
  });
  it("I04 Number() on product ids warns, Number() on counts does not", () => {
    expect(status(app({ "app/x.ts": "const productId = Number(payload.product_id);" }), "I04")).toBe("warn");
    expect(
      status(
        app({
          "app/x.ts":
            "for (const v of product.variants) { const variantId = Number((v.id as string).split('/').pop()); }",
        }),
        "I04",
      ),
    ).toBe("warn");
    expect(
      status(app({ "app/x.ts": "const credits = Number(productCreditsMap.get(itemId) || 0);" }), "I04"),
    ).toBe("pass");
  });
  it("I05 Int column for a Shopify id fails, BigInt warns, String passes", () => {
    const schema = (t: string) =>
      SCHEMA_OK + `\nmodel Order {\n  id Int @id @default(autoincrement())\n  shopifyOrderId ${t}\n}`;
    expect(status(app({ "prisma/schema.prisma": schema("Int") }), "I05")).toBe("fail");
    expect(status(app({ "prisma/schema.prisma": schema("BigInt") }), "I05")).toBe("warn");
    expect(status(app({ "prisma/schema.prisma": schema("String") }), "I05")).toBe("pass");
  });
  it("I06 REST use asks for a manual check", () => {
    expect(
      status(
        app({ "app/x.ts": "const p = await admin.rest.resources.Product.find({ session, id: productId });" }),
        "I06",
      ),
    ).toBe("manual");
    expect(status(app(), "I06")).toBe("na");
  });
});

describe("P01-P02 platform", () => {
  it("P01 scriptTagCreate fails", () => {
    expect(
      status(
        app({
          "app/install.server.ts":
            "await admin.graphql(`mutation { scriptTagCreate(input: { src: $src }) { scriptTag { id } } }`);",
        }),
        "P01",
      ),
    ).toBe("fail");
    expect(status(app(), "P01")).toBe("pass");
  });
  it("P02 is always a manual check and mentions serverless hosts when found", () => {
    expect(status(app(), "P02")).toBe("manual");
    expect(finding(app({ "vercel.json": "{}" }), "P02").message).toMatch(/ASNs/);
  });
});

describe("ordering", () => {
  it("failures come first, then by deadline", () => {
    const a = app({
      "package-lock.json": lock({ [RR]: "1.0.0" }),
      "app/shopify.server.ts": SERVER_ON.replace("October26", "January26"),
    });
    const order = a.findings.map((f) => f.status);
    expect(order.indexOf("fail")).toBe(0);
    const fails = a.findings.filter((f) => f.status === "fail").map((f) => DEADLINES[f.rule.deadline].date);
    expect([...fails].sort()).toEqual(fails);
  });
});

describe("T11 PHP token flow (ported from the PHP scanner rules)", () => {
  const php = (files: Record<string, string>) =>
    audit(
      fromTexts("php", [
        { path: "composer.json", text: JSON.stringify({ require: { "shopify/shopify-app-php": "^1.2" } }) },
        ...Object.entries(files).map(([path, text]) => ({ path, text })),
      ]),
    );
  it("n/a for Node apps", () => {
    expect(status(app(), "T11")).toBe("na");
  });
  it("archived OAuth::callback fails with file:line", () => {
    const a = php({
      "src/Auth.php": "<?php\nuse Shopify\\Auth\\OAuth;\n\n$session = OAuth::callback($_COOKIE, $_GET);\n",
    });
    const f = finding(a, "T11");
    expect(f.status).toBe("fail");
    expect(f.evidence[0]).toMatchObject({ file: "src/Auth.php", line: 4 });
  });
  it("loadOfflineSession in a job fails", () => {
    const a = php({ "src/Jobs/Sync.php": "<?php\n$s = Utils::loadOfflineSession($shop);\n" });
    expect(status(a, "T11")).toBe("fail");
  });
  it("token exchange with expiring: false fails", () => {
    const a = php({
      "src/Install.php":
        "<?php\n$r = $app->exchangeUsingTokenExchange(accessMode: 'offline', idToken: $t, expiring: false);\n$app->refreshTokenExchangedAccessToken($x);\n",
    });
    expect(status(a, "T11")).toBe("fail");
  });
  it("exchange + refresh passes", () => {
    const a = php({
      "src/Install.php": "<?php\n$r = $app->exchangeUsingTokenExchange(accessMode: 'offline', idToken: $t);\n",
      "src/Jobs/Sync.php": "<?php\n$fresh = $app->refreshTokenExchangedAccessToken($stored);\n",
    });
    expect(status(a, "T11")).toBe("pass");
  });
  it("exchange without any refresh warns", () => {
    const a = php({
      "src/Install.php": "<?php\n$r = $app->exchangeUsingTokenExchange(accessMode: 'offline', idToken: $t);\n",
    });
    expect(status(a, "T11")).toBe("warn");
  });
  it("commented-out archived call does not count, one-off scripts are ignored", () => {
    const a = php({
      "src/Auth.php":
        "<?php\n// OAuth::callback($_COOKIE, $_GET);\n$app->refreshTokenExchangedAccessToken($t);\n",
      "scripts/old.php": "<?php\nUtils::loadOfflineSession($shop);\n",
    });
    expect(status(a, "T11")).toBe("pass");
  });
  it("no token code at all asks for a manual look", () => {
    expect(status(php({ "src/Index.php": "<?php\necho 'hi';\n" }), "T11")).toBe("manual");
  });
});
