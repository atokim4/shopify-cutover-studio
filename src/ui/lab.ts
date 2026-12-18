import { DEFAULT_CONFIG, STRATEGIES, type LabConfig, type LabSummary, type Strategy } from "../race/sim.ts";
import { clear, h, icon, s } from "./dom.ts";

export interface LabDeps {
  run(configs: LabConfig[]): Promise<LabSummary[]>;
}

interface Field {
  key: keyof LabConfig;
  label: string;
  min: number;
  max: number;
  step: number;
  unit?: string;
  help: string;
}

const FIELDS: Field[] = [
  {
    key: "workers",
    label: "Callers for one shop",
    min: 1,
    max: 50,
    step: 1,
    help: "Webhooks, cron jobs or unauthenticated.admin calls that load the same offline session.",
  },
  {
    key: "processes",
    label: "Instances",
    min: 1,
    max: 8,
    step: 1,
    help: "Node processes / containers the callers are spread over.",
  },
  {
    key: "arrivalSpreadMs",
    label: "Arrival spread",
    min: 0,
    max: 2000,
    step: 25,
    unit: "ms",
    help: "0 = all at once (a cron tick, a webhook burst).",
  },
  {
    key: "tokenMs",
    label: "Token endpoint latency",
    min: 10,
    max: 3000,
    step: 10,
    unit: "ms",
    help: "How long the refresh call takes.",
  },
  {
    key: "tokenJitterMs",
    label: "Latency jitter",
    min: 0,
    max: 500,
    step: 25,
    unit: "ms",
    help: "Random extra latency, so replies can overtake each other.",
  },
  {
    key: "writeMs",
    label: "Session write",
    min: 0,
    max: 500,
    step: 1,
    unit: "ms",
    help: "Time to store the new pair.",
  },
  {
    key: "pool",
    label: "DB pool size",
    min: 1,
    max: 50,
    step: 1,
    help: "Only matters for the row lock and lease rows.",
  },
];

const PRESETS: { label: string; cfg: Partial<LabConfig> }[] = [
  {
    label: "Cron + webhook, same instant",
    cfg: { workers: 2, processes: 1, arrivalSpreadMs: 0, tokenMs: 50, tokenJitterMs: 0, writeMs: 5, pool: 10 },
  },
  {
    label: "5 webhooks within 250 ms",
    cfg: {
      workers: 5,
      processes: 1,
      arrivalSpreadMs: 250,
      tokenMs: 50,
      tokenJitterMs: 100,
      writeMs: 5,
      pool: 10,
    },
  },
  {
    label: "20 jobs, pool of 10, slow endpoint",
    cfg: {
      workers: 20,
      processes: 1,
      arrivalSpreadMs: 0,
      tokenMs: 2000,
      tokenJitterMs: 0,
      writeMs: 5,
      pool: 10,
    },
  },
  {
    label: "3 instances, 12 webhooks",
    cfg: {
      workers: 12,
      processes: 3,
      arrivalSpreadMs: 200,
      tokenMs: 80,
      tokenJitterMs: 50,
      writeMs: 5,
      pool: 10,
    },
  },
];

/** Numbers measured on the real library (stub token endpoint), shown next to the model so nobody mistakes one for the other. */
const MEASURED: [string, string][] = [
  ["2 x unauthenticated.admin at once", "2 refresh calls; 1 of 2 throws a 500 Response in 100/100 runs"],
  ["5 x unauthenticated.admin at once", "5 calls; 4 of 5 throw (400 of 500 calls)"],
  ["5 x admin over 0-250 ms", "1-5 calls; 238 of 500 calls threw; 91/100 runs had a failure"],
  ["Cron + webhook at once", "webhook throws 500 in 100/100 runs"],
  ["Re-read storage, retry 2 x 50 ms", "0/100 runs fail"],
  ["In-process single-flight", "1 refresh call per run, 0 failures"],
  ["Postgres 18, 20 jobs, pool 10, 2 s endpoint: row lock", "other shop's query waits ~1.9 s"],
  ["Same with a lease", "19 of 20 jobs carry on at once; other shops wait 0 ms"],
];

function histogram(sum: LabSummary): SVGSVGElement {
  const max = Math.max(...Object.keys(sum.tokenCallHistogram).map(Number), 1);
  const bins = Array.from({ length: max }, (_, i) => sum.tokenCallHistogram[i + 1] ?? 0);
  const top = Math.max(...bins, 1);
  const W = 520;
  const H = 180;
  const padL = 34;
  const padB = 28;
  const padT = 18;
  const bw = (W - padL - 8) / bins.length;
  const y = (v: number) => H - padB - ((H - padB - padT) * v) / top;
  const svg = s("svg", {
    viewBox: `0 0 ${W} ${H}`,
    class: "hist",
    role: "img",
    "aria-label": `Token refresh calls per run for ${sum.config.strategy}: ${bins.map((b, i) => `${i + 1} call${i ? "s" : ""}: ${b} runs`).join(", ")}`,
  });
  for (const t of [0, Math.round(top / 2), top]) {
    svg.append(s("line", { x1: padL, x2: W - 4, y1: y(t), y2: y(t), class: "hist__grid" }));
    svg.append(s("text", { x: padL - 6, y: y(t) + 4, class: "hist__ax", "text-anchor": "end" }, String(t)));
  }
  bins.forEach((v, i) => {
    const x = padL + i * bw + 1;
    const w = Math.max(2, bw - 2);
    const g = s("g", { class: "hist__bin" });
    g.append(s("title", {}, `${i + 1} refresh call${i ? "s" : ""}: ${v} of ${sum.runs} runs`));
    g.append(s("rect", { x, y: padT, width: w, height: H - padB - padT, class: "hist__hit" }));
    if (v > 0) {
      const top = y(v);
      const hgt = H - padB - top;
      const r = Math.min(4, hgt / 2, w / 2);
      g.append(
        s("path", {
          class: "hist__bar",
          d: `M${x},${H - padB} V${top + r} Q${x},${top} ${x + r},${top} H${x + w - r} Q${x + w},${top} ${x + w},${top + r} V${H - padB} Z`,
        }),
      );
      g.append(s("text", { x: x + w / 2, y: top - 5, class: "hist__val", "text-anchor": "middle" }, String(v)));
    }
    g.append(
      s("text", { x: x + w / 2, y: H - padB + 17, class: "hist__ax", "text-anchor": "middle" }, String(i + 1)),
    );
    svg.append(g);
  });
  svg.append(s("line", { x1: padL, x2: W - 4, y1: H - padB, y2: H - padB, class: "hist__base" }));
  return svg;
}

const fmtMs = (n: number) =>
  n >= 1000 ? `${(n / 1000).toFixed(n % 1000 === 0 ? 0 : 2)} s` : `${Math.round(n)} ms`;
const rng = (a: number, b: number) => (a === b ? String(a) : `${a}-${b}`);

export function mountLab(root: HTMLElement, deps: LabDeps): void {
  const cfg: Record<string, number | string> = {
    ...DEFAULT_CONFIG,
    workers: 5,
    arrivalSpreadMs: 250,
    tokenJitterMs: 100,
  };
  let selected: Strategy = "naive";
  let seq = 0;

  const inputs = FIELDS.map((f) => {
    const range = h("input", {
      type: "range",
      id: `lab-${f.key}`,
      min: f.min,
      max: f.max,
      step: f.step,
      value: String(cfg[f.key]),
      "aria-describedby": `lab-${f.key}-h`,
    });
    const num = h("input", {
      type: "number",
      class: "num",
      min: f.min,
      max: f.max,
      step: f.step,
      value: String(cfg[f.key]),
      "aria-label": `${f.label}${f.unit ? ` in ${f.unit}` : ""}`,
    });
    const sync = (from: HTMLInputElement, to: HTMLInputElement) => {
      const v = Math.min(f.max, Math.max(f.min, Number(from.value)));
      if (!Number.isFinite(v)) return;
      to.value = String(v);
      cfg[f.key] = v;
      schedule();
    };
    range.addEventListener("input", () => sync(range, num));
    num.addEventListener("change", () => {
      sync(num, range);
      num.value = range.value;
    });
    return {
      f,
      range,
      num,
      el: h(
        "div",
        { class: "ctl" },
        h("label", { for: `lab-${f.key}`, class: "ctl__l" }, f.label),
        h("div", { class: "ctl__row" }, range, num, f.unit ? h("span", { class: "ctl__u" }, f.unit) : null),
        h("p", { class: "ctl__h", id: `lab-${f.key}-h` }, f.help),
      ),
    };
  });

  const radio = (name: string, key: keyof LabConfig, opts: [string, string][]) =>
    h(
      "fieldset",
      { class: "seg" },
      h("legend", {}, name),
      ...opts.map(([v, label]) => {
        const input = h("input", { type: "radio", name: key, value: v, checked: cfg[key] === v });
        input.addEventListener("change", () => {
          cfg[key] = v;
          schedule();
        });
        return h("label", { class: "seg__o" }, input, h("span", {}, label));
      }),
    );

  const presetBar = h(
    "div",
    { class: "presets", role: "group", "aria-label": "Scenarios" },
    ...PRESETS.map((p) =>
      h(
        "button",
        {
          type: "button",
          class: "btn btn--small",
          onclick: () => {
            Object.assign(cfg, p.cfg);
            for (const i of inputs) {
              i.range.value = String(cfg[i.f.key]);
              i.num.value = String(cfg[i.f.key]);
            }
            schedule(0);
          },
        },
        p.label,
      ),
    ),
  );

  const out = h("div", { class: "lab__out", "aria-live": "polite" });
  const err = h("p", { class: "err", role: "alert", hidden: true });

  root.append(
    h(
      "div",
      { class: "lab" },
      h(
        "div",
        { class: "lab__intro" },
        h("h1", { id: "h-lab", class: "title" }, "What happens when two jobs refresh the same token"),
        h(
          "p",
          { class: "lead" },
          "With expiring offline tokens, every refresh rotates the refresh token. Two callers that refresh with the same one at the same time: one wins, the other gets invalid_grant. This lab replays that against a stubbed token endpoint, 100 seeded runs per strategy, so you can size the risk for your own traffic.",
        ),
        presetBar,
      ),
      h(
        "form",
        { class: "lab__ctl", novalidate: true, onsubmit: (e: Event) => e.preventDefault() },
        ...inputs.map((i) => i.el),
        radio("Shopify's answer to a replaced refresh token", "model", [
          ["strict", "Strict: invalid_grant at once"],
          ["grace", "Grace: valid until the new one is used"],
        ]),
        radio("Access token when the jobs start", "tokenState", [
          ["in-window", "Still valid, inside the refresh window"],
          ["expired", "Already expired"],
        ]),
        h(
          "div",
          { class: "ctl ctl--inline" },
          h("label", { for: "lab-seed", class: "ctl__l" }, "Seed"),
          (() => {
            const seed = h("input", {
              type: "number",
              id: "lab-seed",
              class: "num",
              value: String(cfg.seed),
              min: 0,
              max: 999999,
              step: 1,
            });
            seed.addEventListener("change", () => {
              cfg.seed = Math.max(0, Math.floor(Number(seed.value) || 0));
              seed.value = String(cfg.seed);
              schedule(0);
            });
            return seed;
          })(),
          h("span", { class: "ctl__h" }, "Same seed, same numbers."),
        ),
      ),
      h("div", { class: "lab__res" }, err, out),
      h(
        "aside",
        { class: "measured" },
        h("h2", { class: "h3" }, "Measured on the real library"),
        h(
          "p",
          { class: "fine" },
          "@shopify/shopify-app-react-router 4.0.6 + shopify-api 15.1.4 with the expiring-token flag on, Node 22, stubbed token endpoint (strict model), 3 passes of 100 runs. The model above is simpler, so use these as the reference.",
        ),
        h(
          "table",
          { class: "mt" },
          h(
            "tbody",
            {},
            ...MEASURED.map(([k, v]) => h("tr", {}, h("th", { scope: "row" }, k), h("td", {}, v))),
          ),
        ),
      ),
    ),
  );

  let timer = 0;
  function schedule(delay = 180) {
    window.clearTimeout(timer);
    timer = window.setTimeout(run, delay);
  }

  async function run() {
    const id = ++seq;
    const configs = STRATEGIES.map((st) => ({ ...(cfg as unknown as LabConfig), strategy: st.id }));
    out.classList.add("is-stale");
    try {
      const results = await deps.run(configs);
      if (id !== seq) return;
      err.hidden = true;
      paint(results);
    } catch (e) {
      err.textContent = (e as Error).message;
      err.hidden = false;
    } finally {
      if (id === seq) out.classList.remove("is-stale");
    }
  }

  function paint(results: LabSummary[]) {
    clear(out);
    const sel = results.find((r) => r.config.strategy === selected) ?? results[0]!;
    const rows = results.map((r) => {
      const st = STRATEGIES.find((x) => x.id === r.config.strategy)!;
      const failPct = r.totalCallers ? Math.round((100 * r.failedCallers) / r.totalCallers) : 0;
      const tr = h(
        "tr",
        { class: `${r.config.strategy === selected ? "is-sel" : ""}${r.runsWithFailure ? " has-fail" : ""}` },
        h(
          "th",
          { scope: "row" },
          h(
            "button",
            {
              type: "button",
              class: "rowbtn",
              "aria-pressed": String(r.config.strategy === selected),
              title: st.note,
            },
            st.label,
          ),
        ),
        h("td", { class: "n" }, rng(r.tokenCalls.min, r.tokenCalls.max)),
        h("td", { class: `n${r.runsWithFailure ? " bad" : " good"}` }, `${r.runsWithFailure}/${r.runs}`),
        h("td", { class: "n" }, `${r.failedCallers} (${failPct}%)`),
        h("td", { class: "n" }, fmtMs(r.waitP50.mean)),
        h("td", { class: "n" }, r.otherShopWait ? fmtMs(r.otherShopWait.mean) : "–"),
        h("td", { class: "n" }, r.config.model === "grace" ? `${r.runsStoredPairDead}/${r.runs}` : "–"),
      );
      tr.querySelector("button")!.addEventListener("click", () => {
        selected = r.config.strategy;
        paint(results);
      });
      return tr;
    });
    const st = STRATEGIES.find((x) => x.id === sel.config.strategy)!;
    out.append(
      h(
        "table",
        { class: "cmp" },
        h("caption", {}, `${cfg.workers} callers × ${cfg.runs} runs, ${cfg.model} model, seed ${cfg.seed}`),
        h(
          "thead",
          {},
          h(
            "tr",
            {},
            h("th", { scope: "col" }, "Strategy"),
            h("th", { scope: "col", class: "n" }, "Refresh calls / run"),
            h("th", { scope: "col", class: "n" }, "Runs with a failed caller"),
            h("th", { scope: "col", class: "n" }, "Failed callers"),
            h("th", { scope: "col", class: "n" }, "Wait p50"),
            h("th", { scope: "col", class: "n" }, "Other shop waits"),
            h("th", { scope: "col", class: "n" }, "Dead stored pair"),
          ),
        ),
        h("tbody", {}, ...rows),
      ),
      h(
        "figure",
        { class: "fig" },
        h(
          "figcaption",
          {},
          h("b", {}, st.label),
          `: refresh calls per run (x) across ${sel.runs} runs (y). `,
          st.note,
        ),
        histogram(sel),
      ),
      h(
        "p",
        { class: "fine" },
        icon("alert"),
        " Model, not Shopify. The strict model matches what developers saw for a replaced refresh token (community.shopify.dev/t/40675). The grace model follows the Token Expiry FAQ wording; under it nothing throws, but a run can leave the shop with a stored refresh token Shopify no longer accepts.",
      ),
    );
  }

  run();
}
