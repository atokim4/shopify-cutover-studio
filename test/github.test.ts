import { describe, expect, it } from "vitest";
import { fromGitHub, MAX_REPO_FILES, parseRepoUrl, pickFiles } from "../src/ingest/github.ts";

describe("parseRepoUrl", () => {
  it.each([
    ["https://github.com/acme/app", { owner: "acme", repo: "app" }],
    ["github.com/acme/app.git", { owner: "acme", repo: "app" }],
    ["acme/app", { owner: "acme", repo: "app" }],
    ["git@github.com:acme/app.git", { owner: "acme", repo: "app" }],
    ["https://github.com/acme/app/", { owner: "acme", repo: "app" }],
    ["https://github.com/acme/app/issues/4", { owner: "acme", repo: "app" }],
    ["https://github.com/acme/app/tree/dev", { owner: "acme", repo: "app", ref: "dev" }],
    [
      "https://github.com/acme/mono/tree/main/apps/shopify",
      { owner: "acme", repo: "mono", ref: "main", subdir: "apps/shopify" },
    ],
  ])("%s", (input, want) => expect(parseRepoUrl(input)).toEqual(want));

  it.each(["", "https://gitlab.com/a/b", "https://github.com/onlyowner", "github.com/a b/c"])(
    "rejects %j",
    (input) => expect(() => parseRepoUrl(input)).toThrow(),
  );
});

describe("pickFiles", () => {
  it("drops vendored and irrelevant files, keeps manifests first, honours subdir", () => {
    const { take } = pickFiles(
      [
        { path: "apps/shop/app/routes/a.tsx", type: "blob", size: 10 },
        { path: "apps/shop/package.json", type: "blob", size: 10 },
        { path: "apps/shop/node_modules/x/index.js", type: "blob", size: 10 },
        { path: "apps/shop/logo.png", type: "blob", size: 10 },
        { path: "apps/other/package.json", type: "blob", size: 10 },
        { path: "apps/shop/app", type: "tree" },
      ],
      "apps/shop",
    );
    expect(take.map((e) => e.path)).toEqual(["apps/shop/package.json", "apps/shop/app/routes/a.tsx"]);
  });

  it("reports oversized files and the file cap instead of hiding them", () => {
    const tree = [
      { path: "big.ts", type: "blob", size: 5_000_000 },
      { path: "package.json", type: "blob", size: 10 },
      ...Array.from({ length: MAX_REPO_FILES + 5 }, (_, i) => ({
        path: `src/f${i}.ts`,
        type: "blob",
        size: 1,
      })),
    ];
    const { take, skipped } = pickFiles(tree);
    expect(take).toHaveLength(MAX_REPO_FILES);
    expect(take[0]!.path).toBe("package.json");
    expect(skipped.filter((s) => /larger/.test(s.reason)).map((s) => s.path)).toEqual(["big.ts"]);
    expect(skipped.filter((s) => /limit/.test(s.reason))).toHaveLength(6);
  });
});

const SHA = "a".repeat(40);
function stub(routes: Record<string, { status?: number; body: unknown; headers?: Record<string, string> }>) {
  const seen: string[] = [];
  const fn = async (url: string) => {
    seen.push(url);
    const r = routes[url];
    if (!r) return new Response("missing", { status: 404 });
    const body = typeof r.body === "string" ? r.body : JSON.stringify(r.body);
    return new Response(body, { status: r.status ?? 200, headers: r.headers });
  };
  return { fn, seen };
}

describe("fromGitHub", () => {
  const API = "https://api.github.com/repos/acme/app";
  const RAW = `https://raw.githubusercontent.com/acme/app/${SHA}`;

  it("resolves the default branch to a commit and reads files at that commit", async () => {
    const { fn, seen } = stub({
      [API]: { body: { default_branch: "main" } },
      [`${API}/commits/main`]: { body: { sha: SHA } },
      [`${API}/git/trees/${SHA}?recursive=1`]: {
        body: {
          truncated: false,
          tree: [
            { path: "package.json", type: "blob", size: 2 },
            { path: "app/my route.ts", type: "blob", size: 2 },
            { path: "gone.ts", type: "blob", size: 2 },
          ],
        },
      },
      [`${RAW}/package.json`]: { body: "{}" },
      [`${RAW}/app/my%20route.ts`]: { body: "x" },
    });
    const progress: number[] = [];
    const repo = await fromGitHub({ owner: "acme", repo: "app" }, fn, (d) => progress.push(d));
    expect(repo.name).toBe("acme/app@aaaaaaa");
    expect([...repo.files.keys()].sort()).toEqual(["app/my route.ts", "package.json"]);
    expect(repo.skipped).toEqual([{ path: "gone.ts", reason: "download failed (404)" }]);
    expect(progress.sort()).toEqual([1, 2, 3]);
    expect(seen.every((u) => u.startsWith("https://api.github.com/") || u.startsWith(RAW))).toBe(true);
  });

  it("strips the subdir prefix and skips the default-branch call when a ref is given", async () => {
    const { fn, seen } = stub({
      [`${API}/commits/dev`]: { body: { sha: SHA } },
      [`${API}/git/trees/${SHA}?recursive=1`]: {
        body: { truncated: true, tree: [{ path: "web/package.json", type: "blob", size: 2 }] },
      },
      [`${RAW}/web/package.json`]: { body: "{}" },
    });
    const repo = await fromGitHub({ owner: "acme", repo: "app", ref: "dev", subdir: "web" }, fn);
    expect(seen[0]).toBe(`${API}/commits/dev`);
    expect([...repo.files.keys()]).toEqual(["package.json"]);
    expect(repo.name).toBe("acme/app/web@aaaaaaa");
    expect(repo.skipped.some((s) => /truncated/.test(s.reason))).toBe(true);
  });

  it("explains private/missing repos and the unauthenticated rate limit", async () => {
    await expect(fromGitHub({ owner: "acme", repo: "app" }, stub({}).fn)).rejects.toThrow(/private/);
    const limited = stub({ [API]: { status: 403, body: {}, headers: { "x-ratelimit-remaining": "0" } } });
    await expect(fromGitHub({ owner: "acme", repo: "app" }, limited.fn)).rejects.toThrow(/60 unauthenticated/);
  });

  it("refuses a repo with nothing to check", async () => {
    const { fn } = stub({
      [API]: { body: { default_branch: "main" } },
      [`${API}/commits/main`]: { body: { sha: SHA } },
      [`${API}/git/trees/${SHA}?recursive=1`]: {
        body: { truncated: false, tree: [{ path: "a.png", type: "blob" }] },
      },
    });
    await expect(fromGitHub({ owner: "acme", repo: "app" }, fn)).rejects.toThrow(/No package.json/);
  });
});
