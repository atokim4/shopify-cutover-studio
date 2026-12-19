import { isLockfile, MAX_FILE_BYTES, MAX_LOCK_BYTES, relevant, type RepoFiles } from "./files";

/**
 * Read a public GitHub repo straight from the browser: one API call for the default branch, one for the
 * recursive tree, then the relevant files from raw.githubusercontent.com (CORS *, not API rate-limited).
 * Only the repo name goes out; nothing about the user's code is uploaded anywhere.
 */

export interface RepoRef {
  readonly owner: string;
  readonly repo: string;
  /** Branch, tag or commit; undefined = default branch. */
  readonly ref?: string;
  /** Limit the check to this folder (monorepos). */
  readonly subdir?: string;
}

export const MAX_REPO_FILES = 400;
const CONCURRENCY = 8;
const NAME = /^[A-Za-z0-9_.-]{1,100}$/;

export function parseRepoUrl(input: string): RepoRef {
  let s = input
    .trim()
    .replace(/\.git$/, "")
    .replace(/\/+$/, "");
  s = s.replace(/^git@github\.com:/, "https://github.com/");
  if (/^[\w.-]+\/[\w.-]+$/.test(s)) s = `https://github.com/${s}`;
  let url: URL;
  try {
    url = new URL(/^https?:\/\//.test(s) ? s : `https://${s}`);
  } catch {
    throw new Error("That does not look like a GitHub repo URL (try github.com/owner/repo).");
  }
  if (url.hostname !== "github.com" && url.hostname !== "www.github.com")
    throw new Error(
      "Only public github.com repos can be read by URL. For other hosts, download a ZIP and drop it.",
    );
  const parts = url.pathname.split("/").filter(Boolean).map(decodeURIComponent);
  const [owner, repo, kind, ref, ...rest] = parts;
  if (!owner || !repo || !NAME.test(owner) || !NAME.test(repo))
    throw new Error("Need both the owner and the repo name, like github.com/owner/repo.");
  if (kind === undefined) return { owner, repo };
  if ((kind === "tree" || kind === "commit") && ref) {
    const subdir = rest.join("/") || undefined;
    return subdir ? { owner, repo, ref, subdir } : { owner, repo, ref };
  }
  return { owner, repo };
}

type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

interface TreeEntry {
  path: string;
  type: string;
  size?: number;
}

async function api<T>(fetchFn: Fetch, path: string): Promise<T> {
  const res = await fetchFn(`https://api.github.com${path}`, {
    headers: { Accept: "application/vnd.github+json" },
  });
  if (res.status === 404)
    throw new Error("GitHub says not found. The repo may be private or the URL mistyped.");
  if (res.status === 403 || res.status === 429) {
    const left = res.headers.get("x-ratelimit-remaining");
    throw new Error(
      left === "0"
        ? "GitHub's limit of 60 unauthenticated requests per hour is used up from this network. Download the ZIP and drop it instead."
        : `GitHub refused the request (${res.status}).`,
    );
  }
  if (!res.ok) throw new Error(`GitHub API error ${res.status}.`);
  return (await res.json()) as T;
}

/** Order matters when we hit the file cap: manifests and lockfiles first, then app code, tests last. */
function priority(path: string): number {
  const base = path.slice(path.lastIndexOf("/") + 1);
  if (base === "package.json" || isLockfile(path) || /\.toml$/.test(base) || base === "composer.json") return 0;
  if (/\.prisma$|\.sql$/.test(base)) return 1;
  if (/(^|\/)(test|tests|__tests__|spec|e2e|fixtures?|examples?|docs?)\//.test(path)) return 3;
  return 2;
}

export function pickFiles(
  tree: readonly TreeEntry[],
  subdir?: string,
): { take: TreeEntry[]; skipped: { path: string; reason: string }[] } {
  const prefix = subdir ? `${subdir.replace(/\/+$/, "")}/` : "";
  const skipped: { path: string; reason: string }[] = [];
  const blobs = tree.filter((e) => e.type === "blob" && e.path.startsWith(prefix) && relevant(e.path));
  const sized = blobs.filter((e) => {
    const limit = isLockfile(e.path) ? MAX_LOCK_BYTES : MAX_FILE_BYTES;
    if ((e.size ?? 0) > limit) {
      skipped.push({ path: e.path.slice(prefix.length), reason: `larger than ${Math.round(limit / 1024)} KB` });
      return false;
    }
    return true;
  });
  sized.sort((a, b) => priority(a.path) - priority(b.path) || a.path.localeCompare(b.path));
  for (const e of sized.slice(MAX_REPO_FILES))
    skipped.push({
      path: e.path.slice(prefix.length),
      reason: `over the ${MAX_REPO_FILES}-file limit for URL reads`,
    });
  return { take: sized.slice(0, MAX_REPO_FILES), skipped };
}

export interface FetchProgress {
  (done: number, total: number): void;
}

export async function fromGitHub(
  ref: RepoRef,
  fetchFn: Fetch = (u, i) => fetch(u, i),
  onProgress?: FetchProgress,
): Promise<RepoFiles & { sha: string }> {
  const { owner, repo } = ref;
  const base = `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`;
  const branch = ref.ref ?? (await api<{ default_branch: string }>(fetchFn, base)).default_branch;
  const commit = await api<{ sha: string }>(fetchFn, `${base}/commits/${encodeURIComponent(branch)}`);
  const tree = await api<{ tree: TreeEntry[]; truncated: boolean }>(
    fetchFn,
    `${base}/git/trees/${commit.sha}?recursive=1`,
  );
  const { take, skipped } = pickFiles(tree.tree, ref.subdir);
  if (tree.truncated)
    skipped.push({
      path: "(tree)",
      reason: "GitHub truncated the file list for this very large repo; drop a ZIP for a full read",
    });
  if (!take.length) throw new Error("No package.json, lockfile or app source found in that repo (or folder).");

  const prefix = ref.subdir ? `${ref.subdir.replace(/\/+$/, "")}/` : "";
  const files = new Map<string, string>();
  let next = 0;
  let done = 0;
  const worker = async () => {
    while (next < take.length) {
      const e = take[next++]!;
      const url = `https://raw.githubusercontent.com/${owner}/${repo}/${commit.sha}/${e.path
        .split("/")
        .map(encodeURIComponent)
        .join("/")}`;
      const res = await fetchFn(url);
      if (res.ok) files.set(e.path.slice(prefix.length), await res.text());
      else skipped.push({ path: e.path.slice(prefix.length), reason: `download failed (${res.status})` });
      onProgress?.(++done, take.length);
    }
  };
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, take.length) }, worker));
  const label = `${owner}/${repo}${ref.subdir ? `/${ref.subdir}` : ""}@${commit.sha.slice(0, 7)}`;
  return { name: label, files, skipped, sha: commit.sha };
}
