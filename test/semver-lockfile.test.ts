import { describe, expect, it } from "vitest";
import { zipSync, strToU8 } from "fflate";
import { atLeast, compareVersions, parseVersion, rangeFloor } from "../src/semver.ts";
import {
  parseBunLock,
  parseComposerLock,
  parseGemfileLock,
  parseNpmLock,
  parsePnpmLock,
  parseYarnLock,
} from "../src/lockfile/parsers.ts";
import { copiesOf, inventory } from "../src/lockfile/index.ts";
import { fromTexts, fromZip, lineAt, MAX_FILE_BYTES } from "../src/ingest/files.ts";

const API = "@shopify/shopify-api";
const RR = "@shopify/shopify-app-react-router";

describe("semver", () => {
  it.each([
    ["4.0.7", "4.0.6", 1],
    ["4.0.6", "4.0.6", 0],
    ["4.0.6-rc.1", "4.0.6", -1],
    ["10.0.0", "9.9.9", 1],
    ["1.2", "1.2.0", 0],
  ])("compare %s vs %s", (a, b, want) => {
    expect(compareVersions(parseVersion(a)!, parseVersion(b)!)).toBe(want);
  });
  it("atLeast handles junk", () => {
    expect(atLeast("15.1.5", "15.1.4")).toBe(true);
    expect(atLeast("15.1.3", "15.1.4")).toBe(false);
    expect(atLeast("latest", "1.0.0")).toBe(false);
  });
  it.each([
    ["^4.0.6", "4.0.6"],
    ["~1.2.3", "1.2.3"],
    [">=6.0.0 <7", "6.0.0"],
    ["^3.0.0 || ^4.0.0", "3.0.0"],
    ["4.0.7", "4.0.7"],
    ["~> 16.4", "16.4.0"],
    ["v1.2.0", "1.2.0"],
    ["workspace:*", null],
    ["latest", null],
    ["*", null],
    ["github:Shopify/shopify-app-js", null],
  ])("rangeFloor(%s) = %s", (r, want) => {
    expect(rangeFloor(r)).toBe(want);
  });
});

describe("npm lockfile", () => {
  const v3 = JSON.stringify(
    {
      lockfileVersion: 3,
      packages: {
        "": { dependencies: { [RR]: "^4.0.6" } },
        [`node_modules/${RR}`]: { version: "4.0.6" },
        [`node_modules/${API}`]: { version: "15.1.5" },
        [`node_modules/some-lib/node_modules/${API}`]: { version: "12.0.0" },
      },
    },
    null,
    2,
  );
  it("v3: finds nested copies too", () => {
    const r = parseNpmLock(v3, "package-lock.json", [API, RR]);
    expect(r.map((x) => `${x.name}@${x.version}`).sort()).toEqual([
      `${API}@12.0.0`,
      `${API}@15.1.5`,
      `${RR}@4.0.6`,
    ]);
  });
  it("v3: line numbers point at the entry", () => {
    const r = parseNpmLock(v3, "package-lock.json", [RR]);
    expect(v3.split("\n")[r[0]!.line - 1]).toContain(RR);
  });
  it("v1: walks nested dependencies", () => {
    const v1 = JSON.stringify({
      lockfileVersion: 1,
      dependencies: { [RR]: { version: "1.0.0", dependencies: { [API]: { version: "11.0.0" } } } },
    });
    expect(
      parseNpmLock(v1, "package-lock.json", [API, RR])
        .map((x) => x.version)
        .sort(),
    ).toEqual(["1.0.0", "11.0.0"]);
  });
  it("broken JSON gives nothing instead of throwing", () => {
    expect(parseNpmLock("{nope", "package-lock.json", [API])).toEqual([]);
  });
});

describe("pnpm lockfile", () => {
  it("v9 keys with peer suffixes", () => {
    const t = `lockfileVersion: '9.0'\n\npackages:\n\n  '@shopify/shopify-api@15.1.4':\n    resolution: {integrity: x}\n\n  '@shopify/shopify-app-react-router@4.0.6(react-router@7.1.0)':\n    resolution: {integrity: y}\n`;
    const r = parsePnpmLock(t, "pnpm-lock.yaml", [API, RR]);
    expect(r.map((x) => `${x.name}@${x.version}`)).toEqual([`${API}@15.1.4`, `${RR}@4.0.6`]);
    expect(r[0]!.line).toBe(5);
  });
  it("v6 keys with leading slash", () => {
    const t = `lockfileVersion: '6.0'\npackages:\n  /@shopify/shopify-api@11.4.0:\n    resolution: {}\n`;
    expect(parsePnpmLock(t, "pnpm-lock.yaml", [API])[0]!.version).toBe("11.4.0");
  });
  it("v5 keys with slash separator", () => {
    const t = `lockfileVersion: 5.4\npackages:\n  /@shopify/shopify-api/7.0.0:\n    resolution: {}\n`;
    expect(parsePnpmLock(t, "pnpm-lock.yaml", [API])[0]!.version).toBe("7.0.0");
  });
  it("does not confuse a package with a longer name", () => {
    const t = `packages:\n  '@shopify/shopify-api-extra@1.0.0':\n    resolution: {}\n`;
    expect(parsePnpmLock(t, "pnpm-lock.yaml", [API])).toEqual([]);
  });
});

describe("yarn lockfile", () => {
  it("v1", () => {
    const t = `# yarn lockfile v1\n\n"@shopify/shopify-api@^15.1.0", "@shopify/shopify-api@^15.1.4":\n  version "15.1.4"\n  resolved "https://x"\n`;
    expect(parseYarnLock(t, "yarn.lock", [API])[0]).toMatchObject({ version: "15.1.4", line: 3 });
  });
  it("berry", () => {
    const t = `__metadata:\n  version: 8\n\n"@shopify/shopify-app-react-router@npm:^4.0.6":\n  version: 4.0.7\n  resolution: "x"\n`;
    expect(parseYarnLock(t, "yarn.lock", [RR])[0]!.version).toBe("4.0.7");
  });
  it("several copies", () => {
    const t = `"@shopify/shopify-api@^11":\n  version "11.0.0"\n\n"@shopify/shopify-api@^15":\n  version "15.1.5"\n`;
    expect(parseYarnLock(t, "yarn.lock", [API]).map((x) => x.version)).toEqual(["11.0.0", "15.1.5"]);
  });
});

describe("bun, composer, gem lockfiles", () => {
  it("bun.lock", () => {
    const t = `{\n  "packages": {\n    "@shopify/shopify-api": ["@shopify/shopify-api@15.1.5", "", {}, "sha"],\n  }\n}`;
    expect(parseBunLock(t, "bun.lock", [API])[0]).toMatchObject({ version: "15.1.5", line: 3 });
  });
  it("composer.lock strips the v", () => {
    const t = JSON.stringify(
      { packages: [{ name: "shopify/shopify-app-php", version: "v1.1.1" }], "packages-dev": [] },
      null,
      2,
    );
    expect(parseComposerLock(t, "composer.lock", ["shopify/shopify-app-php"])[0]).toMatchObject({
      version: "1.1.1",
      ecosystem: "composer",
    });
  });
  it("Gemfile.lock reads spec lines, not dependency lines", () => {
    const t = `GEM\n  remote: https://rubygems.org/\n  specs:\n    shopify_api (16.4.1)\n      activesupport\n    shopify_app (23.0.5)\n      shopify_api (>= 16.0)\n`;
    const r = parseGemfileLock(t, "Gemfile.lock", ["shopify_api", "shopify_app"]);
    expect(r.map((x) => `${x.name}@${x.version}`)).toEqual(["shopify_api@16.4.1", "shopify_app@23.0.5"]);
  });
});

describe("inventory", () => {
  it("uses the lockfile when there is one and records direct ranges", () => {
    const files = new Map([
      ["package.json", JSON.stringify({ dependencies: { [RR]: "^4.0.0" } }, null, 2)],
      ["package-lock.json", JSON.stringify({ packages: { [`node_modules/${RR}`]: { version: "4.0.7" } } })],
    ]);
    const inv = inventory(files);
    expect(copiesOf(inv, RR).map((c) => [c.version, c.via])).toEqual([["4.0.7", "lockfile"]]);
    expect(inv.direct.get(RR)).toMatchObject({ range: "^4.0.0", line: 3 });
    expect(inv.lockfiles).toEqual(["package-lock.json"]);
  });
  it("falls back to the range floor without a lockfile", () => {
    const inv = inventory(new Map([["package.json", JSON.stringify({ dependencies: { [RR]: "^1.1.0" } })]]));
    expect(copiesOf(inv, RR)[0]).toMatchObject({ version: "1.1.0", via: "range" });
  });
  it("Gemfile without lock", () => {
    const inv = inventory(
      new Map([["Gemfile", `source "https://rubygems.org"\ngem "shopify_app", "~> 22.0"\n`]]),
    );
    expect(copiesOf(inv, "shopify_app")[0]).toMatchObject({ version: "22.0.0", via: "range", line: 2 });
  });
  it("composer.json without lock", () => {
    const inv = inventory(
      new Map([["composer.json", JSON.stringify({ require: { "shopify/shopify-app-php": "^1.0" } })]]),
    );
    expect(copiesOf(inv, "shopify/shopify-app-php")[0]!.version).toBe("1.0.0");
  });
  it("monorepo: lockfile at root, package.json in a subfolder", () => {
    const inv = inventory(
      new Map([
        ["apps/shop/package.json", JSON.stringify({ dependencies: { [RR]: "^4" } })],
        ["pnpm-lock.yaml", `packages:\n  '@shopify/shopify-app-react-router@4.0.6':\n    resolution: {}\n`],
      ]),
    );
    expect(copiesOf(inv, RR).map((c) => c.via)).toEqual(["lockfile"]);
  });
});

describe("ingest", () => {
  it("strips GitHub's top folder and drops node_modules / binaries", () => {
    const zip = zipSync({
      "app-abc123/package.json": strToU8("{}"),
      "app-abc123/app/shopify.server.ts": strToU8("export {}"),
      "app-abc123/node_modules/x/index.js": strToU8("x"),
      "app-abc123/public/logo.png": new Uint8Array([1, 2, 3]),
    });
    const repo = fromZip("app.zip", zip);
    expect([...repo.files.keys()].sort()).toEqual(["app/shopify.server.ts", "package.json"]);
  });
  it("reports oversized files instead of silently dropping them", () => {
    const zip = zipSync({ "big.js": new Uint8Array(MAX_FILE_BYTES + 10).fill(97) });
    const repo = fromZip("x.zip", zip);
    expect(repo.files.size).toBe(0);
    expect(repo.skipped[0]!.path).toBe("big.js");
  });
  it("keeps paths when there is no shared root", () => {
    const repo = fromZip("x.zip", zipSync({ "package.json": strToU8("{}"), "app/a.ts": strToU8("1") }));
    expect([...repo.files.keys()].sort()).toEqual(["app/a.ts", "package.json"]);
  });
  it("pasted texts: trims ./ and ignores empty boxes", () => {
    const repo = fromTexts("paste", [
      { path: "./package.json", text: "{}" },
      { path: "shopify.app.toml", text: "   " },
    ]);
    expect([...repo.files.keys()]).toEqual(["package.json"]);
  });
  it("lineAt", () => {
    expect(lineAt("a\nb\nc", 4)).toBe(3);
    expect(lineAt("abc", 0)).toBe(1);
  });
});

describe("ingest errors", () => {
  it("rejects bytes that are not a ZIP", () => {
    expect(() => fromZip("x.zip", new TextEncoder().encode("not a zip"))).toThrow(/not a ZIP/);
  });
});
