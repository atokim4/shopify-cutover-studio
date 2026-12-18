export type Ecosystem = "npm" | "composer" | "gem";

export interface Resolved {
  readonly name: string;
  readonly version: string;
  readonly ecosystem: Ecosystem;
  readonly file: string;
  readonly line: number;
  /** "lockfile" = the exact installed version; "range" = lowest version a manifest range allows (no lockfile). */
  readonly via: "lockfile" | "range";
}
