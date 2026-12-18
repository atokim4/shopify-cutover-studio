import { lineOfIndex } from "./context.ts";
import type { CodeFile, Evidence, RepoContext, Rule } from "./types.ts";

/** Words that tie a line to Shopify data. Without one nearby an id comparison is probably about the app's own rows. */
const SHOPIFY_HINT =
  /gid:\/\/|shopify|webhook|payload|admin_graphql_api_id|legacyResourceId|\b(?:product|variant|order|customer|location|inventory|collection|fulfillment|line_?item|draft|metafield|subscription|checkout|refund|transaction|selling_?plan|discount)s?\b/i;

/** Matches whose line (or the 2 lines around it) mentions Shopify data. */
export function grepNearShopify(files: readonly CodeFile[], re: RegExp, limit = 10): Evidence[] {
  const out: Evidence[] = [];
  for (const f of files) {
    const lines = f.code.split("\n");
    const rx = new RegExp(re.source, re.flags.includes("g") ? re.flags : re.flags + "g");
    let last = -1;
    for (let m = rx.exec(f.code); m; m = rx.exec(f.code)) {
      const line = lineOfIndex(f.code, m.index);
      if (line === last) continue;
      const near = lines.slice(Math.max(0, line - 3), line + 2).join("\n");
      if (!SHOPIFY_HINT.test(near)) continue;
      last = line;
      out.push({ file: f.path, line, text: (f.text.split("\n")[line - 1] ?? "").trim().slice(0, 200) });
      if (out.length >= limit) return out;
    }
  }
  return out;
}

const result = (evidence: Evidence[], status: "fail" | "warn", hit: string, clean: string) =>
  evidence.length
    ? { status, message: hit.replace("{n}", String(evidence.length)), evidence }
    : { status: "pass" as const, message: clean, evidence: [] };

export const I01_SINCE_ID: Rule = {
  id: "I01",
  area: "ids",
  title: "No since_id / highest-id sync checkpoints",
  severity: "breaks",
  deadline: "idOrder",
  source: "ids",
  fix: `// REST: page by creation time instead of since_id = max(id)
GET /admin/api/2026-10/orders.json?created_at_min=\${lastSyncedAt}&order=created_at+asc
// GraphQL: orders(first: 100, sortKey: CREATED_AT, query: "created_at:>'\${lastSyncedAt}'")
// store lastSyncedAt (a timestamp), not the highest id you have seen`,
  check: (ctx) =>
    result(
      grepNearShopify(
        ctx.code,
        /\bsince_?[iI]d\b|\b(?:last|max|latest|highest|newest)_?(?:[sS]ynced_?)?[iI]d\b|\bMAX\s*\(\s*\w*id\b|_max\s*:\s*\{\s*\w*[iI]d\b/,
      ),
      "fail",
      "{n} place(s) use since_id or the highest stored id as a checkpoint. After Jan 18 2027 new ids are not bigger than old ones, so these syncs skip or repeat records.",
      "No since_id or highest-id checkpoints near Shopify data.",
    ),
};

export const I02_SORT_ID: Rule = {
  id: "I02",
  area: "ids",
  title: "No GraphQL sortKey: ID or ORDER BY shopify id",
  severity: "risk",
  deadline: "idOrder",
  source: "ids",
  fix: `products(first: 50, sortKey: CREATED_AT) { ... }   # was sortKey: ID
-- SQL: ORDER BY created_at, not ORDER BY shopify_product_id`,
  check: (ctx) =>
    result(
      grepNearShopify(
        ctx.code,
        /sortKey\s*:\s*\\?["']?ID\b|ORDER\s+BY\s+\w*\.?\w*(?:shopify|product|order|variant|customer)_?id\b|orderBy\s*:\s*\{\s*(?:shopify|product|order|variant|customer)\w*[iI]d\s*:/i,
      ),
      "warn",
      "{n} sort(s) by Shopify id. Today that is creation order; from Jan 18 2027 it is not.",
      "No sorting by Shopify id found.",
    ),
};

export const I03_ID_COMPARE: Rule = {
  id: "I03",
  area: "ids",
  title: "No 'newer = bigger id' comparisons",
  severity: "risk",
  deadline: "idOrder",
  source: "ids",
  fix: `// compare created_at / updated_at, never ids
const newer = new Date(a.created_at) > new Date(b.created_at);`,
  check: (ctx) =>
    result(
      grepNearShopify(
        ctx.code,
        /\b\w*\.\w*[iI]d\s*[<>]=?\s*\w+\.\w*[iI]d\b|\b\w+\.\w*[iI]d\s*-\s*\w+\.\w*[iI]d\b|\bMath\.(?:max|min)\([^)]*[iI]d\b|\bid\s*:\s*\{\s*(?:gt|gte|lt|lte)\s*:/,
      ),
      "warn",
      "{n} comparison(s) or arithmetic on Shopify ids. Check each: if it means 'newer', it breaks on Jan 18 2027.",
      "No id comparisons near Shopify data.",
    ),
};

const ID_WORD = String.raw`(?:\b(?:id|ids)\b|\w*(?:Id|ID|Ids|_id)\b|legacyResourceId|admin_graphql_api_id)`;

/** A plain member path that ends in an id: p.id, payload.product_id, variant?.legacyResourceId. */
const ID_PATH = String.raw`[\w$.?\[\]]*?${ID_WORD}`;

export const I04_NUMBER_IDS: Rule = {
  id: "I04",
  area: "ids",
  title: "Shopify ids are not turned into JS numbers",
  severity: "risk",
  deadline: "stringIds",
  source: "ids",
  fix: `// keep ids as strings end to end
const productId = String(payload.id);              // not Number(payload.id)
const numeric = gid.split("/").pop();               // still a string
// webhook bodies: from 2027-04 ids arrive as strings; JSON.parse loses digits past 2^53 before that`,
  check: (ctx) =>
    result(
      grepNearShopify(
        ctx.code.filter((f) => /\.(m?[jt]sx?|cjs|cts|mts)$/.test(f.path)),
        new RegExp(
          String.raw`\b(?:Number|parseInt|parseFloat)\s*\(\s*(?:${ID_PATH}|[\w$.]+\(\s*${ID_PATH}\s*\)|\(\s*${ID_PATH}(?:\s+as\s+\w+)?\s*\)(?:\.split\([^)]*\)\.pop\(\))?)\s*[,)]|\b(?:Number|parseInt)\s*\([^()]*gid`,
        ),
      ),
      "warn",
      "{n} place(s) convert Shopify ids to numbers. Ids above 2^53 lose digits, and from API 2027-04 REST/webhook ids are strings.",
      "No Number()/parseInt() on Shopify ids found.",
    ),
};

export const I05_INT_COLUMNS: Rule = {
  id: "I05",
  area: "ids",
  title: "Database columns for Shopify ids are strings",
  severity: "risk",
  deadline: "stringIds",
  source: "ids",
  fix: `model Order {
  shopifyOrderId String @unique   // was Int / BigInt
}
-- SQL: ALTER TABLE orders ALTER COLUMN shopify_order_id TYPE text USING shopify_order_id::text;`,
  check(ctx) {
    const hits: Evidence[] = [];
    let int = 0;
    const re =
      /^\s*(\w*(?:shopify|product|order|variant|customer|collection|location|inventory\w*|fulfillment|lineItem|line_item)\w*(?:Id|_id))\s+(Int|BigInt|Float|Decimal)\b(?!.*autoincrement)/gim;
    for (const s of ctx.prismaSchemas) {
      for (let m = re.exec(s.text); m; m = re.exec(s.text)) {
        if (m[2] === "Int") int++;
        const line = lineOfIndex(s.text, m.index + (m[0].length - m[0].trimStart().length));
        hits.push({ file: s.path, line, text: m[0].trim() });
      }
    }
    if (!ctx.prismaSchemas.length) return { status: "na", message: "No Prisma schema given.", evidence: [] };
    if (!hits.length)
      return { status: "pass", message: "No numeric Shopify id columns in the Prisma schema.", evidence: [] };
    return int
      ? {
          status: "fail",
          message: `${int} Int column(s) hold Shopify ids. Shopify ids are already above 2^31, so these overflow today.`,
          evidence: hits,
        }
      : {
          status: "warn",
          message: `${hits.length} BigInt/numeric column(s) hold Shopify ids. They work, but Shopify now says ids can have any length; strings are the safe type.`,
          evidence: hits,
        };
  },
};

export const I06_REST_IDS: Rule = {
  id: "I06",
  area: "ids",
  title: "REST / webhook code is ready for string ids (2027-04)",
  severity: "review",
  deadline: "stringIds",
  source: "ids",
  fix: `// when you move to 2027-04, REST and JSON webhook ids are strings:
const id = String(body.id);   // works for both number and string`,
  check(ctx) {
    const rest = grepNearShopify(
      ctx.code,
      /\badmin\s*\.\s*rest\b|\.rest\.resources\b|\/admin\/api\/[^'"`]*\.json/,
      8,
    );
    return rest.length
      ? {
          status: "manual",
          message: `${rest.length} REST call site(s). Check that ids from REST and webhook bodies are treated as opaque strings before you upgrade to 2027-04.`,
          evidence: rest,
        }
      : { status: "na", message: "No REST Admin API calls found.", evidence: [] };
  },
};

export const ID_RULES: readonly Rule[] = [
  I01_SINCE_ID,
  I02_SORT_ID,
  I03_ID_COMPARE,
  I04_NUMBER_IDS,
  I05_INT_COLUMNS,
  I06_REST_IDS,
];

export type { CodeFile, RepoContext };
