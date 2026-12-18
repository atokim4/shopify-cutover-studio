import { baseName } from "../ingest/files.ts";
import { rangeFloor } from "../semver.ts";
import {
  parseBunLock,
  parseComposerLock,
  parseGemfileLock,
  parseNpmLock,
  parsePnpmLock,
  parseYarnLock,
} from "./parsers.ts";
import type { Resolved } from "./types.ts";

export type { Resolved } from "./types.ts";

export const NPM_PACKAGES = [
  "@shopify/shopify-api",
  "@shopify/shopify-app-react-router",
  "@shopify/shopify-app-remix",
  "@shopify/shopify-app-express",
  "@shopify/shopify-app-session-storage",
  "@shopify/shopify-app-session-storage-prisma",
  "@shopify/shopify-app-session-storage-drizzle",
  "@shopify/shopify-app-session-storage-mongodb",
  "@shopify/shopify-app-session-storage-postgresql",
  "@shopify/shopify-app-session-storage-mysql",
  "@shopify/shopify-app-session-storage-sqlite",
  "@shopify/shopify-app-session-storage-redis",
  "@shopify/shopify-app-session-storage-dynamodb",
  "@shopify/shopify-app-session-storage-kv",
  "@shopify/shopify-app-session-storage-memory",
] as const;
export const COMPOSER_PACKAGES = ["shopify/shopify-app-php", "shopify/shopify-api"] as const;
export const GEMS = ["shopify_api", "shopify_app"] as const;

export interface Inventory {
  /** Every resolved copy found in lockfiles, plus range floors for manifests whose ecosystem has no lockfile. */
  readonly packages: readonly Resolved[];
  readonly lockfiles: readonly string[];
  /** Direct dependency ranges from manifests: name -> {range, file, line}. */
  readonly direct: ReadonlyMap<string, { range: string; file: string; line: number }>;
}

function lineOfKey(text: string, key: string): number {
  const i = text.indexOf(`"${key}"`);
  return i < 0 ? 1 : text.slice(0, i).split("\n").length;
}

export function inventory(files: ReadonlyMap<string, string>): Inventory {
  const packages: Resolved[] = [];
  const lockfiles: string[] = [];
  const direct = new Map<string, { range: string; file: string; line: number }>();
  const locked = { npm: false, composer: false, gem: false };

  for (const [path, text] of files) {
    const base = baseName(path);
    let found: Resolved[] | null = null;
    if (base === "package-lock.json" || base === "npm-shrinkwrap.json")
      found = parseNpmLock(text, path, NPM_PACKAGES);
    else if (base === "pnpm-lock.yaml") found = parsePnpmLock(text, path, NPM_PACKAGES);
    else if (base === "yarn.lock") found = parseYarnLock(text, path, NPM_PACKAGES);
    else if (base === "bun.lock") found = parseBunLock(text, path, NPM_PACKAGES);
    else if (base === "composer.lock") found = parseComposerLock(text, path, COMPOSER_PACKAGES);
    else if (base === "Gemfile.lock") found = parseGemfileLock(text, path, GEMS);
    if (found) {
      lockfiles.push(path);
      packages.push(...found);
      if (base === "composer.lock") locked.composer = true;
      else if (base === "Gemfile.lock") locked.gem = true;
      else locked.npm = true;
    }
  }

  for (const [path, text] of files) {
    const base = baseName(path);
    if (base === "package.json" || base === "composer.json") {
      let json: Record<string, unknown>;
      try {
        json = JSON.parse(text) as Record<string, unknown>;
      } catch {
        continue;
      }
      const sections =
        base === "package.json" ? ["dependencies", "devDependencies"] : ["require", "require-dev"];
      const names: readonly string[] = base === "package.json" ? NPM_PACKAGES : COMPOSER_PACKAGES;
      for (const sec of sections) {
        const deps = json[sec];
        if (!deps || typeof deps !== "object") continue;
        for (const [name, range] of Object.entries(deps as Record<string, string>)) {
          if (!names.includes(name) || typeof range !== "string") continue;
          const line = lineOfKey(text, name);
          if (!direct.has(name)) direct.set(name, { range, file: path, line });
          const eco = base === "package.json" ? "npm" : "composer";
          const floor = rangeFloor(range);
          if (!locked[eco] && floor)
            packages.push({ name, version: floor, ecosystem: eco, file: path, line, via: "range" });
        }
      }
    } else if (base === "Gemfile") {
      for (const gem of GEMS) {
        const m = new RegExp(`^\\s*gem\\s+["']${gem}["']\\s*(?:,\\s*["']([^"']+)["'])?`, "m").exec(text);
        if (!m) continue;
        const line = text.slice(0, m.index).split("\n").length;
        direct.set(gem, { range: m[1] ?? "*", file: path, line });
        const floor = m[1] ? rangeFloor(m[1]) : null;
        if (!locked.gem && floor)
          packages.push({ name: gem, version: floor, ecosystem: "gem", file: path, line, via: "range" });
      }
    }
  }
  return { packages, lockfiles, direct };
}

/** All resolved copies of one package (a lockfile can hold several, e.g. a transitive older shopify-api). */
export function copiesOf(inv: Inventory, name: string): Resolved[] {
  return inv.packages.filter((p) => p.name === name);
}
