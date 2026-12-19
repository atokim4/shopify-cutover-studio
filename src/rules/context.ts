import { baseName, lineText, type RepoFiles } from "../ingest/files.ts";
import { copiesOf, inventory, type Inventory } from "../lockfile/index.ts";
import { compareVersions, parseVersion } from "../semver.ts";
import type { CodeFile, Evidence, Framework, RepoContext } from "./types.ts";

const CODE_EXT = /\.(m?[jt]sx?|cjs|cts|mts|php|rb|py)$/;
const TEST_PATH = /(^|\/)(tests?|__tests__|__mocks__|spec|e2e|fixtures?)(\/|$)|[._-](test|spec)\.[a-z]+$/;
const OPS_PATH =
  /(^|\/)(scripts?|tools|bin|seed|seeds|migrations?|debug)(\/|$)|(^|\/)(seed|debug)[^/]*\.[a-z]+$|^(test|check|clear|fix|debug|backfill|inspect|dump|reset|cleanup|list)[-_][^/]*\.(m?[jt]s|cjs)$/;
// The last branch: one-off scripts left in the repo root (`test-graphql.mjs`, `check-sessions.mjs`), not app code.
const GENERATED = /\.d\.ts$|\.generated\.|(^|\/)(extensions)\//;

/**
 * Blank out comments without moving anything: same length, same line breaks, so match offsets map straight back
 * to lines in the original file. Handles //, /* *\/, # (Ruby/Python/PHP when lang says so) and skips strings.
 */
export function blankComments(src: string, hashComments = false): string {
  const out = src.split("");
  let i = 0;
  const n = src.length;
  const blank = (from: number, to: number) => {
    for (let k = from; k < to; k++) if (out[k] !== "\n") out[k] = " ";
  };
  while (i < n) {
    const c = src[i];
    const next = src[i + 1];
    if (c === '"' || c === "'" || c === "`") {
      const q = c;
      i++;
      while (i < n && src[i] !== q) {
        if (src[i] === "\\") i++;
        else if (q !== "`" && src[i] === "\n") break;
        i++;
      }
      i++;
    } else if (c === "/" && next === "/") {
      const end = src.indexOf("\n", i);
      blank(i, end < 0 ? n : end);
      i = end < 0 ? n : end;
    } else if (c === "/" && next === "*") {
      const end = src.indexOf("*/", i + 2);
      blank(i, end < 0 ? n : end + 2);
      i = end < 0 ? n : end + 2;
    } else if (hashComments && c === "#" && next !== "{") {
      const end = src.indexOf("\n", i);
      blank(i, end < 0 ? n : end);
      i = end < 0 ? n : end;
    } else i++;
  }
  return out.join("");
}

function detectFramework(inv: Inventory): Framework {
  const has = (n: string) => inv.packages.some((p) => p.name === n) || inv.direct.has(n);
  if (has("@shopify/shopify-app-react-router")) return "react-router";
  if (has("@shopify/shopify-app-remix")) return "remix";
  if (has("@shopify/shopify-app-express")) return "express";
  if (has("shopify/shopify-app-php") || has("shopify/shopify-api")) return "php";
  if (has("shopify_app") || has("shopify_api")) return "ruby";
  return null;
}

export const FRAMEWORK_PACKAGE: Record<Exclude<Framework, null>, string> = {
  "react-router": "@shopify/shopify-app-react-router",
  remix: "@shopify/shopify-app-remix",
  express: "@shopify/shopify-app-express",
  php: "shopify/shopify-app-php",
  ruby: "shopify_api",
};

/** Lowest resolved copy of a package (the one that decides whether a fix is really installed). */
export function lowestCopy(inv: Inventory, name: string) {
  let best: ReturnType<typeof copiesOf>[number] | null = null;
  for (const c of copiesOf(inv, name)) {
    const v = parseVersion(c.version);
    const b = best && parseVersion(best.version);
    if (v && (!b || compareVersions(v, b) < 0)) best = c;
  }
  return best;
}

/** Bundled / minified output: a few very long lines. Rules would only find noise in it. */
export function isMinified(text: string): boolean {
  if (text.length < 4000) return false;
  const lines = text.split("\n").length;
  return text.length / lines > 400;
}

export function buildContext(repo: RepoFiles): RepoContext {
  const inv = inventory(repo.files);
  const code: CodeFile[] = [];
  const prismaSchemas: { path: string; text: string }[] = [];
  const tomls: { path: string; text: string }[] = [];
  for (const [path, text] of repo.files) {
    if (path.endsWith(".prisma")) prismaSchemas.push({ path, text });
    else if (/(^|\/)shopify\.app(\.[\w-]+)?\.toml$/.test(path)) tomls.push({ path, text });
    else if (CODE_EXT.test(path) && !TEST_PATH.test(path) && !GENERATED.test(path) && !isMinified(text)) {
      const hash = /\.(rb|py)$/.test(path) || (path.endsWith(".php") && text.includes("#"));
      code.push({ path, text, code: blankComments(text, hash), ops: OPS_PATH.test(path) });
    }
  }
  const framework = detectFramework(inv);
  const low = framework ? lowestCopy(inv, FRAMEWORK_PACKAGE[framework]) : null;
  return {
    name: repo.name,
    files: repo.files,
    code,
    inventory: inv,
    framework,
    frameworkVersion: low ? { version: low.version, via: low.via, file: low.file, line: low.line } : null,
    prismaSchemas,
    tomls,
  };
}

export function lineOfIndex(text: string, index: number): number {
  let line = 1;
  for (let i = 0; i < index; i++) if (text.charCodeAt(i) === 10) line++;
  return line;
}

/** All matches of re in comment-free code, as evidence lines (deduplicated per line). */
export function grep(files: readonly CodeFile[], re: RegExp, limit = 12): Evidence[] {
  const flags = re.flags.includes("g") ? re.flags : re.flags + "g";
  const out: Evidence[] = [];
  for (const f of files) {
    const rx = new RegExp(re.source, flags);
    let lastLine = -1;
    for (let m = rx.exec(f.code); m; m = rx.exec(f.code)) {
      if (m[0] === "") rx.lastIndex++;
      const line = lineOfIndex(f.code, m.index);
      if (line === lastLine) continue;
      lastLine = line;
      out.push({ file: f.path, line, text: lineText(f.text, line) });
      if (out.length >= limit) return out;
    }
  }
  return out;
}

export function filesMatching(files: readonly CodeFile[], re: RegExp): CodeFile[] {
  return files.filter((f) => re.test(f.code));
}

export function isJsFile(path: string): boolean {
  return /\.(m?[jt]sx?|cjs|cts|mts)$/.test(path);
}

export function fileEvidence(path: string, text: string, re: RegExp): Evidence | null {
  const m = re.exec(text);
  if (!m) return null;
  const line = lineOfIndex(text, m.index);
  return { file: path, line, text: lineText(text, line) };
}

export { baseName };
