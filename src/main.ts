import "@fontsource/ibm-plex-sans/400.css";
import "@fontsource/ibm-plex-sans/600.css";
import "@fontsource/ibm-plex-sans-condensed/500.css";
import "@fontsource/ibm-plex-sans-condensed/700.css";
import "@fontsource/jetbrains-mono/400.css";
import "./styles.css";
import type { AnalyzeInput } from "./analyze.ts";
import type { LabConfig, LabSummary } from "./race/sim.ts";
import type { AuditView } from "./rules/view.ts";
import { door, readVia, REPO_URL } from "./ui/attribution.ts";
import { h } from "./ui/dom.ts";
import { mountCheck } from "./ui/check.ts";
import { mountLab } from "./ui/lab.ts";
import { mountFix } from "./ui/fix.ts";
import { mountSources } from "./ui/sources.ts";

/** One request/response channel per worker, matched by id. */
function channel<Req, Res>(make: () => Worker) {
  let worker: Worker | null = null;
  let id = 0;
  const pending = new Map<number, { ok: (v: Res) => void; no: (e: Error) => void }>();
  return (payload: Req): Promise<Res> => {
    if (!worker) {
      worker = make();
      worker.onmessage = (
        e: MessageEvent<{ id: number; ok: boolean; error?: string } & Record<string, unknown>>,
      ) => {
        const p = pending.get(e.data.id);
        if (!p) return;
        pending.delete(e.data.id);
        if (e.data.ok) p.ok((e.data.view ?? e.data.results) as Res);
        else p.no(new Error(e.data.error ?? "worker failed"));
      };
      worker.onerror = (e) => {
        for (const p of pending.values()) p.no(new Error(e.message || "worker crashed"));
        pending.clear();
        worker?.terminate();
        worker = null;
      };
    }
    const n = ++id;
    return new Promise<Res>((ok, no) => {
      pending.set(n, { ok, no });
      worker!.postMessage({ id: n, ...(payload as object) });
    });
  };
}

const analyze = channel<{ input: AnalyzeInput }, AuditView>(
  () => new Worker(new URL("./analyze.worker.ts", import.meta.url), { type: "module" }),
);
const lab = channel<{ configs: LabConfig[] }, LabSummary[]>(
  () => new Worker(new URL("./race/worker.ts", import.meta.url), { type: "module" }),
);

const panels = {
  check: document.getElementById("panel-check")!,
  lab: document.getElementById("panel-lab")!,
  fix: document.getElementById("panel-fix")!,
  sources: document.getElementById("panel-sources")!,
};
type Tab = keyof typeof panels;
const mounted = new Set<Tab>();

function mount(tab: Tab) {
  if (mounted.has(tab)) return;
  mounted.add(tab);
  if (tab === "check") mountCheck(panels.check, { run: (input) => analyze({ input }) });
  if (tab === "lab") mountLab(panels.lab, { run: (configs) => lab({ configs }) });
  if (tab === "fix") mountFix(panels.fix);
  if (tab === "sources") mountSources(panels.sources);
}

function route() {
  const tab = (location.hash.slice(1) as Tab) in panels ? (location.hash.slice(1) as Tab) : "check";
  mount(tab);
  for (const [k, el] of Object.entries(panels)) el.hidden = k !== tab;
  for (const a of document.querySelectorAll<HTMLAnchorElement>("[data-tab]")) {
    if (a.dataset.tab === tab) a.setAttribute("aria-current", "page");
    else a.removeAttribute("aria-current");
  }
}

window.addEventListener("hashchange", () => {
  route();
  document.getElementById("main")?.focus({ preventScroll: true });
  window.scrollTo(0, 0);
});
route();

const via = readVia(location.search);
const d = door(via);
const foot = document.getElementById("foot")!;
foot.append(
  h(
    "p",
    {},
    "Built by Sunnatulla E., a full-stack developer working on Shopify apps. Free to use, MIT licensed.",
  ),
  d
    ? h(
        "p",
        { class: "foot__door" },
        d.text,
        " ",
        h("a", { href: d.url, target: "_blank", rel: "noopener", class: "foot__cta" }, d.label),
      )
    : h(
        "p",
        {},
        h("a", { href: REPO_URL, target: "_blank", rel: "noopener" }, "Source on GitHub"),
        " · No tracking, no cookies, no uploads.",
      ),
);
