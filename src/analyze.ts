import { fromTexts, fromZip, type RepoFiles } from "./ingest/files.ts";
import { audit } from "./rules/index.ts";
import { toView, type AuditView } from "./rules/view.ts";

export type AnalyzeInput =
  | { kind: "zip"; name: string; bytes: Uint8Array }
  | {
      kind: "texts";
      name: string;
      entries: { path: string; text: string }[];
      skipped?: { path: string; reason: string }[];
    };

export function analyze(input: AnalyzeInput): AuditView {
  let repo: RepoFiles;
  if (input.kind === "zip") {
    try {
      repo = fromZip(input.name.replace(/\.zip$/i, ""), input.bytes);
    } catch (e) {
      throw new Error(`Could not read ${input.name} as a ZIP archive (${(e as Error).message}).`, { cause: e });
    }
  } else repo = { ...fromTexts(input.name, input.entries), skipped: input.skipped ?? [] };
  if (!repo.files.size)
    throw new Error(
      "No files the checker can read: add package.json, a lockfile, shopify.app.toml or app code.",
    );
  return toView(audit(repo), repo.skipped);
}
