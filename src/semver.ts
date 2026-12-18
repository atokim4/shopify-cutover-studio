/** Just enough semver for "is the resolved version at least the patched one". Pre-release tags rank below the release. */
export type Version = readonly [number, number, number, string];

export function parseVersion(raw: string | undefined | null): Version | null {
  if (!raw) return null;
  const m = /(\d+)\.(\d+)(?:\.(\d+))?(?:-([0-9A-Za-z.-]+))?/.exec(raw);
  if (!m) return null;
  return [Number(m[1]), Number(m[2]), Number(m[3] ?? 0), m[4] ?? ""];
}

export function compareVersions(a: Version, b: Version): number {
  for (let i = 0; i < 3; i++) {
    const d = (a[i] as number) - (b[i] as number);
    if (d !== 0) return d < 0 ? -1 : 1;
  }
  if (a[3] === b[3]) return 0;
  if (a[3] === "") return 1;
  if (b[3] === "") return -1;
  return a[3] < b[3] ? -1 : 1;
}

export function atLeast(raw: string, min: string): boolean {
  const a = parseVersion(raw);
  const b = parseVersion(min);
  if (!a || !b) return false;
  return compareVersions(a, b) >= 0;
}

export function formatVersion(v: Version): string {
  return `${v[0]}.${v[1]}.${v[2]}${v[3] ? `-${v[3]}` : ""}`;
}

/**
 * Lowest version a package.json / composer / Gemfile range can resolve to. Used only when no lockfile exists,
 * and every finding based on it says so. Returns null for tags, URLs and workspace links.
 */
export function rangeFloor(range: string): string | null {
  const r = range.trim();
  if (/^(workspace:|file:|link:|git|https?:|github:|npm:.*@\D)/.test(r) || r === "*" || r === "latest")
    return null;
  const alternatives = r.split("||").map((s) => s.trim());
  let best: Version | null = null;
  for (const alt of alternatives) {
    const m = /(?:>=|\^|~>|~|=|v)?\s*(\d+(?:\.\d+){0,2}(?:-[0-9A-Za-z.-]+)?)/.exec(alt);
    const v = parseVersion(m?.[1] ?? null);
    if (v && (!best || compareVersions(v, best) < 0)) best = v;
  }
  return best ? formatVersion(best) : null;
}
