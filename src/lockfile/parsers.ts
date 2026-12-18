import type { Resolved } from "./types.ts";

type Hit = { name: string; version: string; index: number };

function toLines(text: string): number[] {
  const starts = [0];
  for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) === 10) starts.push(i + 1);
  return starts;
}

function lineOf(starts: number[], index: number): number {
  let lo = 0;
  let hi = starts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if ((starts[mid] as number) <= index) lo = mid;
    else hi = mid - 1;
  }
  return lo + 1;
}

function finish(hits: Hit[], text: string, file: string, ecosystem: Resolved["ecosystem"]): Resolved[] {
  const starts = toLines(text);
  const seen = new Set<string>();
  const out: Resolved[] = [];
  for (const h of hits) {
    const key = `${h.name}@${h.version}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      name: h.name,
      version: h.version,
      ecosystem,
      file,
      line: lineOf(starts, h.index),
      via: "lockfile",
    });
  }
  return out;
}

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");

/** package-lock.json / npm-shrinkwrap.json, lockfileVersion 1, 2 and 3. Every installed copy, nested ones too. */
export function parseNpmLock(text: string, file: string, wanted: readonly string[]): Resolved[] {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return [];
  }
  const hits: Hit[] = [];
  const want = new Set(wanted);
  const findIndex = (name: string, version: string) => {
    const re = new RegExp(
      `"(?:[^"]*node_modules/)?${esc(name)}"\\s*:\\s*\\{[^{}]*?"version"\\s*:\\s*"${esc(version)}"`,
    );
    const m = re.exec(text);
    return m ? m.index : 0;
  };
  const root = data as {
    packages?: Record<string, { version?: string; name?: string }>;
    dependencies?: unknown;
  };
  if (root.packages) {
    for (const [key, entry] of Object.entries(root.packages)) {
      const i = key.lastIndexOf("node_modules/");
      if (i < 0) continue;
      const name = key.slice(i + "node_modules/".length);
      if (want.has(name) && entry?.version)
        hits.push({ name, version: entry.version, index: findIndex(name, entry.version) });
    }
  }
  const walk = (deps: unknown) => {
    if (!deps || typeof deps !== "object") return;
    for (const [name, entry] of Object.entries(
      deps as Record<string, { version?: string; dependencies?: unknown }>,
    )) {
      if (want.has(name) && entry?.version)
        hits.push({ name, version: entry.version, index: findIndex(name, entry.version) });
      walk(entry?.dependencies);
    }
  };
  if (!root.packages) walk(root.dependencies);
  return finish(hits, text, file, "npm");
}

/** pnpm-lock.yaml v5-v9. Reads package keys ("/name@1.2.3", "/name/1.2.3", "name@1.2.3(peer@x)"). */
export function parsePnpmLock(text: string, file: string, wanted: readonly string[]): Resolved[] {
  const hits: Hit[] = [];
  for (const name of wanted) {
    const re = new RegExp(`^ {2}['"]?/?${esc(name)}[@/](\\d[^\\s:'"(]*)`, "gm");
    for (let m = re.exec(text); m; m = re.exec(text))
      hits.push({ name, version: m[1] as string, index: m.index });
  }
  return finish(hits, text, file, "npm");
}

/** yarn.lock v1 ("version "1.2.3"") and berry ("version: 1.2.3"). */
export function parseYarnLock(text: string, file: string, wanted: readonly string[]): Resolved[] {
  const hits: Hit[] = [];
  for (const name of wanted) {
    const re = new RegExp(
      `^"?${esc(name)}@[^\\n]*:\\n(?:[ \\t]+[^\\n]*\\n)*?[ \\t]+version:?[ \\t]+"?(\\d[^"\\s]*)`,
      "gm",
    );
    for (let m = re.exec(text); m; m = re.exec(text))
      hits.push({ name, version: m[1] as string, index: m.index });
  }
  return finish(hits, text, file, "npm");
}

/** bun.lock (text, JSONC): "name": ["name@1.2.3", ...]. */
export function parseBunLock(text: string, file: string, wanted: readonly string[]): Resolved[] {
  const hits: Hit[] = [];
  for (const name of wanted) {
    const re = new RegExp(`"${esc(name)}"\\s*:\\s*\\[\\s*"${esc(name)}@(\\d[^"]*)"`, "g");
    for (let m = re.exec(text); m; m = re.exec(text))
      hits.push({ name, version: m[1] as string, index: m.index });
  }
  return finish(hits, text, file, "npm");
}

/** composer.lock: packages[] and packages-dev[] with "version": "v1.2.0". */
export function parseComposerLock(text: string, file: string, wanted: readonly string[]): Resolved[] {
  let data: {
    packages?: { name: string; version: string }[];
    "packages-dev"?: { name: string; version: string }[];
  };
  try {
    data = JSON.parse(text);
  } catch {
    return [];
  }
  const want = new Set(wanted);
  const hits: Hit[] = [];
  for (const p of [...(data.packages ?? []), ...(data["packages-dev"] ?? [])]) {
    if (!want.has(p.name)) continue;
    const version = p.version.replace(/^v/, "");
    const at = text.indexOf(`"name": "${p.name}"`);
    hits.push({ name: p.name, version, index: at < 0 ? 0 : at });
  }
  return finish(hits, text, file, "composer");
}

/** Gemfile.lock: "    shopify_api (16.4.1)" (4-space spec lines only, not the 6-space dependency lines). */
export function parseGemfileLock(text: string, file: string, wanted: readonly string[]): Resolved[] {
  const hits: Hit[] = [];
  for (const name of wanted) {
    const re = new RegExp(`^ {4}${esc(name)} \\((\\d[^)\\s-]*)(?:-[^)]*)?\\)`, "gm");
    for (let m = re.exec(text); m; m = re.exec(text))
      hits.push({ name, version: m[1] as string, index: m.index });
  }
  return finish(hits, text, file, "gem");
}
