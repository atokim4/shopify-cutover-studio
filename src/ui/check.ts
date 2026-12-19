import type { AnalyzeInput } from "../analyze.ts";
import { renderMarkdown } from "../report/markdown.ts";
import { DEADLINES, SOURCES } from "../rules/sources.ts";
import type { Status } from "../rules/types.ts";
import { ruleById, type AuditView, type FindingView } from "../rules/view.ts";
import { fromGitHub, parseRepoUrl } from "../ingest/github.ts";
import { departureBoard } from "./board.ts";
import { announce, clear, h, icon } from "./dom.ts";

const STATUS_LABEL: Record<Status, string> = {
  fail: "Fails",
  warn: "Risk",
  manual: "Check by hand",
  pass: "OK",
  na: "Not applicable",
};
const STATUS_ICON: Record<Status, string> = {
  fail: "x",
  warn: "alert",
  manual: "eye",
  pass: "check",
  na: "dash",
};
const AREA_LABEL = {
  tokens: "Expiring tokens",
  versions: "API versions",
  security: "Security releases",
  ids: "IDs",
  platform: "Platform",
} as const;

const SAMPLES = [
  {
    slug: "returnease",
    repo: "xaise-project/ReturnEase",
    sha: "4ba62433e7b679666a2a13de383da96591ea9dad",
    label: "Remix app, older session adapter",
  },
  {
    slug: "bundlekit",
    repo: "noobieottawa-dot/bundlekit",
    sha: "d08125583298a806f0bf85479d83f2ed747fe9e7",
    label: "React Router 4.0.4 app",
  },
  {
    slug: "post-purchase",
    repo: "SyedJunaid92/Post-Purchase-Shopify-App",
    sha: "f33a054118aac6f71a72431abeb461567ca3b4b0",
    label: "React Router app, no lockfile",
  },
] as const;

type Sample = { repo: string; sha: string; files: { path: string; text: string }[] };

const loaders: Record<string, () => Promise<Sample>> = {
  returnease: () => import("../samples/returnease.json").then((m) => m.default as Sample),
  bundlekit: () => import("../samples/bundlekit.json").then((m) => m.default as Sample),
  "post-purchase": () => import("../samples/post-purchase.json").then((m) => m.default as Sample),
};

const PASTE = [
  {
    id: "p-pkg",
    path: "package.json",
    label: "package.json",
    hint: '{ "dependencies": { "@shopify/shopify-app-react-router": "^4.0.7" } }',
  },
  {
    id: "p-lock",
    path: "",
    label: "Lockfile",
    hint: "package-lock.json, pnpm-lock.yaml, yarn.lock, bun.lock, composer.lock or Gemfile.lock",
  },
  {
    id: "p-toml",
    path: "shopify.app.toml",
    label: "shopify.app.toml",
    hint: '[webhooks]\napi_version = "2026-01"',
  },
  {
    id: "p-server",
    path: "app/shopify.server.ts",
    label: "shopify.server.ts",
    hint: "shopifyApp({ future: { expiringOfflineAccessTokens: true } })",
  },
] as const;

/** Name a pasted lockfile from its content so the right parser picks it up. */
export function guessLockName(text: string): string {
  const t = text.trimStart();
  if (/^lockfileVersion:|^\s*'?\/?@?[\w-]+.*:\n\s+resolution:/m.test(t) && /lockfileVersion/.test(t))
    return "pnpm-lock.yaml";
  if (/^# yarn lockfile|^__metadata:/m.test(t) || /^"?@?[\w/.-]+@[^\n]*:\n\s+version/m.test(t))
    return "yarn.lock";
  if (/^GEM\b|^\s{2}specs:/m.test(t)) return "Gemfile.lock";
  if (/"content-hash"|"packages-dev"/.test(t)) return "composer.lock";
  if (/"lockfileVersion"\s*:\s*\d/.test(t)) return "package-lock.json";
  if (/"workspaces"\s*:\s*\{[\s\S]*"packages"\s*:/.test(t)) return "bun.lock";
  return "package-lock.json";
}

export interface CheckDeps {
  run(input: AnalyzeInput): Promise<AuditView>;
}

export function mountCheck(root: HTMLElement, deps: CheckDeps): { show(view: AuditView): void } {
  const live = h("p", { class: "sr", "aria-live": "polite" });
  const error = h("p", { class: "err", role: "alert", hidden: true });
  const fileInput = h("input", {
    type: "file",
    id: "repo-file",
    class: "drop__input",
    accept: ".zip,.json,.yaml,.lock,.toml,.ts,.js,.prisma,Gemfile.lock",
    multiple: true,
  });
  const drop = h(
    "label",
    { class: "drop", for: "repo-file" },
    icon("upload", "ic drop__ic"),
    h("span", { class: "drop__big" }, "Drop your repo ZIP here"),
    h(
      "span",
      { class: "drop__small" },
      'or click to choose. GitHub\'s "Download ZIP" works. Single files too: package.json, lockfile, toml.',
    ),
    fileInput,
  );
  const urlInput = h("input", {
    type: "text",
    id: "repo-url",
    name: "repo-url",
    inputmode: "url",
    autocomplete: "off",
    spellcheck: "false",
    placeholder: "github.com/owner/repo",
  });
  const urlForm = h(
    "form",
    { class: "repourl", novalidate: true },
    h("label", { for: "repo-url" }, "Public GitHub repo"),
    h(
      "div",
      { class: "repourl__row" },
      urlInput,
      h("button", { type: "submit", class: "btn btn--primary" }, icon("play"), "Check repo"),
    ),
    h(
      "p",
      { class: "fine" },
      "Your browser reads the files from GitHub directly. Only the repo name leaves this page. Branch or folder links work too.",
    ),
  );
  const busy = h(
    "p",
    { class: "busy", hidden: true, "aria-hidden": "true" },
    h("span", { class: "busy__bar" }),
    "Reading files",
  );

  const textareas = PASTE.map((p) =>
    h(
      "div",
      { class: "field" },
      h("label", { for: p.id }, p.label),
      h("textarea", {
        id: p.id,
        rows: 4,
        spellcheck: "false",
        autocomplete: "off",
        placeholder: p.hint,
        "data-path": p.path,
      }),
    ),
  );
  const pasteForm = h(
    "form",
    { class: "paste", novalidate: true },
    ...textareas,
    h("button", { type: "submit", class: "btn btn--primary" }, icon("play"), "Check pasted files"),
  );
  const paste = h("details", { class: "paste__wrap" }, h("summary", {}, "Or paste files instead"), pasteForm);

  const sampleList = h(
    "ul",
    { class: "samples" },
    ...SAMPLES.map((sm) =>
      h(
        "li",
        {},
        h(
          "button",
          { type: "button", class: "sample", "data-sample": sm.slug },
          h("span", { class: "sample__repo" }, sm.repo),
          h("span", { class: "sample__meta" }, `${sm.label} · @${sm.sha.slice(0, 7)}`),
        ),
      ),
    ),
  );

  const results = h("div", { class: "results", id: "results", tabindex: "-1" });
  const intake = h(
    "div",
    { class: "intake" },
    h("h1", { id: "h-check", class: "title" }, "What breaks in your Shopify app, and when"),
    h(
      "p",
      { class: "lead" },
      "25 checks for the Jan 2027 cutovers: expiring offline tokens, the API 2026-01 sunset, unordered IDs and the December security releases. Each finding shows the file and line, the deadline, a fix and Shopify's own source.",
    ),
    urlForm,
    drop,
    busy,
    error,
    paste,
    h("h2", { class: "h3" }, "Try a public sample"),
    h("p", { class: "fine" }, "Open-source apps (MIT) at a pinned commit, the way they looked when checked."),
    sampleList,
    live,
  );
  root.append(h("div", { class: "check" }, intake, results));

  let filter: Status | "all" = "all";

  const setBusy = (on: boolean) => {
    busy.hidden = !on;
    root.setAttribute("aria-busy", on ? "true" : "false");
    for (const b of root.querySelectorAll<HTMLButtonElement>(".sample, .paste button, .repourl button"))
      b.disabled = on;
  };
  const fail = (msg: string) => {
    error.textContent = msg;
    error.hidden = false;
  };

  async function go(input: AnalyzeInput) {
    error.hidden = true;
    setBusy(true);
    try {
      show(await deps.run(input));
      results.focus({ preventScroll: true });
      results.scrollIntoView({
        behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth",
        block: "start",
      });
    } catch (e) {
      fail((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function fromFiles(list: FileList | File[]) {
    const files = [...list];
    if (!files.length) return;
    const zip = files.find((f) => /\.zip$/i.test(f.name));
    if (zip) return go({ kind: "zip", name: zip.name, bytes: new Uint8Array(await zip.arrayBuffer()) });
    const entries = await Promise.all(files.map(async (f) => ({ path: f.name, text: await f.text() })));
    return go({ kind: "texts", name: files.length === 1 ? files[0]!.name : `${files.length} files`, entries });
  }

  fileInput.addEventListener("change", () => {
    if (fileInput.files) void fromFiles(fileInput.files);
    fileInput.value = "";
  });
  for (const ev of ["dragenter", "dragover"])
    drop.addEventListener(ev, (e) => {
      e.preventDefault();
      drop.classList.add("is-over");
    });
  for (const ev of ["dragleave", "drop"]) drop.addEventListener(ev, () => drop.classList.remove("is-over"));
  drop.addEventListener("drop", (e) => {
    e.preventDefault();
    if (e.dataTransfer?.files.length) void fromFiles(e.dataTransfer.files);
  });
  pasteForm.addEventListener("submit", (e) => {
    e.preventDefault();
    const entries: { path: string; text: string }[] = [];
    for (const t of pasteForm.querySelectorAll("textarea")) {
      const text = t.value;
      if (!text.trim()) continue;
      entries.push({ path: t.dataset.path || guessLockName(text), text });
    }
    if (!entries.length)
      return fail("Paste at least one file first (package.json and the lockfile give the most).");
    void go({ kind: "texts", name: "Pasted files", entries });
  });
  urlForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    error.hidden = true;
    let ref;
    try {
      ref = parseRepoUrl(urlInput.value);
    } catch (err) {
      return fail((err as Error).message);
    }
    setBusy(true);
    const label = busy.lastChild!;
    try {
      const repo = await fromGitHub(ref, undefined, (done, total) => {
        label.textContent = `Reading ${done} of ${total} files from GitHub`;
      });
      label.textContent = "Reading files";
      await go({
        kind: "texts",
        name: repo.name,
        entries: [...repo.files].map(([path, text]) => ({ path, text })),
        skipped: [...repo.skipped],
      });
    } catch (err) {
      label.textContent = "Reading files";
      fail((err as Error).message);
      setBusy(false);
    }
  });
  sampleList.addEventListener("click", async (e) => {
    const btn = (e.target as Element).closest<HTMLButtonElement>("[data-sample]");
    if (!btn) return;
    setBusy(true);
    try {
      const sm = await loaders[btn.dataset.sample!]!();
      await go({ kind: "texts", name: `${sm.repo}@${sm.sha.slice(0, 7)}`, entries: sm.files });
    } catch (err) {
      fail(`Could not load the sample (${(err as Error).message}).`);
      setBusy(false);
    }
  });

  function renderFinding(f: FindingView): HTMLElement {
    const rule = ruleById(f.ruleId);
    const d = DEADLINES[rule.deadline];
    const src = SOURCES[rule.source];
    const open = f.status === "fail" || f.status === "warn";
    const body = h(
      "div",
      { class: "finding__body" },
      h("p", { class: "finding__msg" }, f.message),
      f.evidence.length
        ? h(
            "table",
            { class: "ev" },
            h("caption", { class: "sr" }, `Evidence for ${rule.id}`),
            h(
              "thead",
              {},
              h(
                "tr",
                {},
                h("th", { scope: "col" }, "File"),
                h("th", { scope: "col" }, "Line"),
                h("th", { scope: "col" }, "Code"),
              ),
            ),
            h(
              "tbody",
              {},
              ...f.evidence.map((e) =>
                h(
                  "tr",
                  {},
                  h("td", { class: "ev__file" }, e.file),
                  h("td", { class: "ev__line" }, e.line),
                  h("td", {}, h("code", {}, e.text)),
                ),
              ),
            ),
          )
        : null,
      open
        ? h(
            "div",
            { class: "fix" },
            h("p", { class: "fix__h" }, "Fix"),
            h("pre", { class: "fix__code" }, h("code", {}, rule.fix)),
          )
        : null,
      h(
        "p",
        { class: "finding__src" },
        icon("link"),
        h("a", { href: src.url, target: "_blank", rel: "noopener" }, src.title),
      ),
    );
    return h(
      "details",
      { class: `finding finding--${f.status}`, id: `f-${rule.id}`, open },
      h(
        "summary",
        {},
        h("span", { class: `badge badge--${f.status}` }, icon(STATUS_ICON[f.status]!), STATUS_LABEL[f.status]),
        h("span", { class: "finding__id" }, rule.id),
        h("span", { class: "finding__title" }, rule.title),
        h("span", { class: "finding__meta" }, `${AREA_LABEL[rule.area]} · ${d.date}`),
      ),
      body,
    );
  }

  function download(view: AuditView) {
    const md = renderMarkdown(view, { generatedAt: new Date() });
    const url = URL.createObjectURL(new Blob([md], { type: "text/markdown" }));
    const a = h("a", {
      href: url,
      download: `cutover-report-${view.name.replace(/[^\w.-]+/g, "-").slice(0, 60)}.md`,
    });
    document.body.append(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function show(view: AuditView) {
    filter = "all";
    clear(results);
    const c = view.counts;
    const fw = view.framework
      ? `${view.framework}${view.frameworkVersion ? ` ${view.frameworkVersion.version}${view.frameworkVersion.via === "range" ? " (from the package.json range, no lockfile)" : ""}` : ""}`
      : "framework not detected";
    const copyBtn = h("button", { type: "button", class: "btn" }, icon("copy"), "Copy Markdown");
    copyBtn.addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(renderMarkdown(view, { generatedAt: new Date() }));
        announce(live, "Report copied");
        copyBtn.lastChild!.textContent = "Copied";
        window.setTimeout(() => (copyBtn.lastChild!.textContent = "Copy Markdown"), 1600);
      } catch {
        fail("The browser blocked clipboard access. Use Download instead.");
      }
    });
    const list = h("div", { class: "findings" });
    const filters = h(
      "div",
      { class: "filters", role: "group", "aria-label": "Show findings" },
      ...(["all", "fail", "warn", "manual", "pass", "na"] as const).map((k) =>
        h(
          "button",
          {
            type: "button",
            class: "filter",
            "aria-pressed": k === filter ? "true" : "false",
            "data-filter": k,
          },
          k === "all" ? "All" : STATUS_LABEL[k],
          h("span", { class: "filter__n" }, k === "all" ? view.findings.length : c[k]),
        ),
      ),
    );
    const paint = () => {
      clear(list);
      const shown = view.findings.filter((f) => filter === "all" || f.status === filter);
      for (const f of shown) list.append(renderFinding(f));
      if (!shown.length) list.append(h("p", { class: "empty" }, "No findings with this status."));
      for (const b of filters.querySelectorAll<HTMLButtonElement>(".filter"))
        b.setAttribute("aria-pressed", String(b.dataset.filter === filter));
    };
    filters.addEventListener("click", (e) => {
      const b = (e.target as Element).closest<HTMLButtonElement>("[data-filter]");
      if (!b) return;
      filter = b.dataset.filter as Status | "all";
      paint();
    });
    const pick = (ruleId: string) => {
      if (filter !== "all") {
        filter = "all";
        paint();
      }
      const el = document.getElementById(`f-${ruleId}`) as HTMLDetailsElement | null;
      if (!el) return;
      el.open = true;
      el.scrollIntoView({
        block: "start",
        behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth",
      });
      el.querySelector("summary")?.focus({ preventScroll: true });
    };
    results.append(
      h(
        "div",
        { class: "res__head" },
        h(
          "div",
          {},
          h("h2", { class: "res__name" }, view.name),
          h(
            "p",
            { class: "res__meta" },
            `${fw} · ${view.fileCount} files read · ${view.lockfiles.length ? view.lockfiles.join(", ") : "no lockfile"}`,
          ),
        ),
        h(
          "div",
          { class: "res__actions" },
          h(
            "button",
            { type: "button", class: "btn", onclick: () => download(view) },
            icon("download"),
            "Download .md",
          ),
          copyBtn,
          h(
            "button",
            { type: "button", class: "btn", onclick: () => window.print() },
            icon("print"),
            "Print / PDF",
          ),
        ),
      ),
      h(
        "p",
        { class: "tally" },
        ...(["fail", "warn", "manual", "pass"] as const).map((k) =>
          h(
            "span",
            { class: `tally__i tally__i--${k}` },
            h("b", {}, c[k]),
            ` ${STATUS_LABEL[k].toLowerCase()}`,
          ),
        ),
      ),
      view.skipped.length
        ? h(
            "p",
            { class: "fine" },
            `${view.skipped.length} file(s) skipped as too large: ${view.skipped
              .slice(0, 3)
              .map((s) => s.path)
              .join(", ")}${view.skipped.length > 3 ? "…" : ""}`,
          )
        : "",
      h("h3", { class: "h3" }, "Deadlines"),
      departureBoard(view, new Date(), pick),
      h("h3", { class: "h3" }, "Findings"),
      filters,
      list,
      h(
        "p",
        { class: "fine" },
        "Static checks read your code; they don't run it. A pass means the pattern wasn't found in the files given, so a partial upload can miss things.",
      ),
    );
    paint();
    announce(live, `${c.fail} failing, ${c.warn} risks, ${c.manual} to check by hand`);
  }

  // printing (PDF export) should show every finding, not just the open ones
  const opened: HTMLDetailsElement[] = [];
  window.addEventListener("beforeprint", () => {
    for (const d of results.querySelectorAll<HTMLDetailsElement>("details.finding:not([open])")) {
      d.open = true;
      opened.push(d);
    }
  });
  window.addEventListener("afterprint", () => {
    for (const d of opened.splice(0)) d.open = false;
  });

  // empty state: the board with no repo yet
  results.append(
    h("h2", { class: "h3" }, "The dates"),
    departureBoard(null),
    h("p", { class: "fine" }, "Load a repo and each row lists the findings that hit that date."),
  );
  return { show };
}
