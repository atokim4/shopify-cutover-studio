import type { Inventory } from "../lockfile/index.ts";
import type { DeadlineKey, SourceKey } from "./sources.ts";

export type Severity = "breaks" | "risk" | "review";
export type Status = "fail" | "warn" | "pass" | "na" | "manual";
export type Area = "tokens" | "versions" | "security" | "ids" | "platform";

export interface Evidence {
  readonly file: string;
  readonly line: number;
  readonly text: string;
}

export interface RuleResult {
  readonly status: Status;
  /** One or two sentences, specific to this repo. */
  readonly message: string;
  readonly evidence: readonly Evidence[];
}

export interface Rule {
  readonly id: string;
  readonly area: Area;
  readonly title: string;
  /** What happens if a failing repo ships as is. */
  readonly severity: Severity;
  readonly deadline: DeadlineKey;
  readonly source: SourceKey;
  /** Fix snippet shown under a failing / warning result. */
  readonly fix: string;
  check(ctx: RepoContext): RuleResult;
}

export interface Finding extends RuleResult {
  readonly rule: Rule;
}

export type Framework = "react-router" | "remix" | "express" | "php" | "ruby" | null;

export interface CodeFile {
  readonly path: string;
  /** Original text. */
  readonly text: string;
  /** Same length and line breaks as text, comments blanked out with spaces. */
  readonly code: string;
  /** Lives in scripts/, tools/, a seed or a test: runs by hand, not in production requests. */
  readonly ops: boolean;
}

export interface RepoContext {
  readonly name: string;
  readonly files: ReadonlyMap<string, string>;
  readonly code: readonly CodeFile[];
  readonly inventory: Inventory;
  readonly framework: Framework;
  /** Framework package version actually used (lowest resolved copy), with where it came from. */
  readonly frameworkVersion: { version: string; via: "lockfile" | "range"; file: string; line: number } | null;
  readonly prismaSchemas: readonly { path: string; text: string }[];
  readonly tomls: readonly { path: string; text: string }[];
}
