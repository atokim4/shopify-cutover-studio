import { unzipSync } from "fflate";

/** A repo as the checker sees it: normalised relative path -> UTF-8 text. */
export interface RepoFiles {
  readonly name: string;
  readonly files: ReadonlyMap<string, string>;
  /** Files the ingest step left out, with why. Shown in the report so nothing is silently ignored. */
  readonly skipped: readonly { path: string; reason: string }[];
}

export const MAX_FILE_BYTES = 600 * 1024;
export const MAX_LOCK_BYTES = 16 * 1024 * 1024;
export const MAX_TOTAL_BYTES = 80 * 1024 * 1024;

const SKIP_DIR =
  /(^|\/)(node_modules|vendor|dist|build|\.cache|\.next|\.output|coverage|\.git|\.shopify|\.react-router|\.vercel|\.netlify|tmp|public\/build)(\/|$)/;
const LOCKS = new Set([
  "package-lock.json",
  "npm-shrinkwrap.json",
  "pnpm-lock.yaml",
  "yarn.lock",
  "bun.lock",
  "composer.lock",
  "Gemfile.lock",
]);
const WANT =
  /\.(m?[jt]sx?|cjs|cts|mts|php|rb|py|prisma|sql|toml|json|ya?ml|graphql|gql)$|(^|\/)(Gemfile|Gemfile\.lock|composer\.lock|yarn\.lock)$/;

export function baseName(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1);
}

export function isLockfile(path: string): boolean {
  return LOCKS.has(baseName(path));
}

export function relevant(path: string): boolean {
  return !SKIP_DIR.test(path) && WANT.test(path);
}

/** GitHub ZIPs wrap everything in "<repo>-<sha>/". Strip one shared top folder so paths read like the repo. */
function stripSharedRoot(paths: string[]): (p: string) => string {
  const tops = new Set(paths.map((p) => (p.includes("/") ? p.slice(0, p.indexOf("/") + 1) : "")));
  if (tops.size === 1) {
    const [top] = [...tops];
    if (top) return (p) => p.slice(top.length);
  }
  return (p) => p;
}

const decoder = new TextDecoder("utf-8", { fatal: false });

export function fromZip(name: string, data: Uint8Array): RepoFiles {
  if (data.length < 4 || data[0] !== 0x50 || data[1] !== 0x4b) throw new Error("not a ZIP archive");
  const skipped: { path: string; reason: string }[] = [];
  let total = 0;
  const raw = unzipSync(data, {
    filter(file) {
      if (file.name.endsWith("/")) return false;
      if (!relevant(file.name)) return false;
      const limit = isLockfile(file.name) ? MAX_LOCK_BYTES : MAX_FILE_BYTES;
      if (file.originalSize > limit) {
        skipped.push({ path: file.name, reason: `larger than ${Math.round(limit / 1024)} KB` });
        return false;
      }
      if (total + file.originalSize > MAX_TOTAL_BYTES) {
        skipped.push({ path: file.name, reason: "archive budget of 80 MB reached" });
        return false;
      }
      total += file.originalSize;
      return true;
    },
  });
  const strip = stripSharedRoot(Object.keys(raw));
  const files = new Map<string, string>();
  for (const [path, bytes] of Object.entries(raw)) files.set(strip(path), decoder.decode(bytes));
  return { name, files, skipped: skipped.map((s) => ({ ...s, path: strip(s.path) })) };
}

/** Pasted text boxes / single dropped files. Paths are kept as given (e.g. "package.json"). */
export function fromTexts(name: string, entries: readonly { path: string; text: string }[]): RepoFiles {
  const files = new Map<string, string>();
  for (const e of entries) {
    const path = e.path.replace(/^\.?\/+/, "").trim();
    if (path && e.text.trim()) files.set(path, e.text);
  }
  return { name, files, skipped: [] };
}

/** 1-based line of a character offset. */
export function lineAt(text: string, index: number): number {
  let line = 1;
  for (let i = 0; i < index && i < text.length; i++) if (text.charCodeAt(i) === 10) line++;
  return line;
}

export function lineText(text: string, line: number): string {
  return (text.split("\n")[line - 1] ?? "").trim().slice(0, 200);
}
