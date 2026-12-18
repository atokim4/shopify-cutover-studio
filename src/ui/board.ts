import { DEADLINES, SOURCES, type DeadlineKey } from "../rules/sources.ts";
import { ruleById, type AuditView } from "../rules/view.ts";
import { countdown, daysUntil, shortDate } from "./dates.ts";
import { h } from "./dom.ts";

const ORDERED = (Object.entries(DEADLINES) as [DeadlineKey, (typeof DEADLINES)[DeadlineKey]][]).sort((a, b) =>
  a[1].date.localeCompare(b[1].date),
);

/**
 * The departures board: every cutover as a row, in date order, with the repo's findings that "board" that date.
 * The next date still ahead is the highlighted row.
 */
export function departureBoard(
  view: AuditView | null,
  now = new Date(),
  onPick?: (ruleId: string) => void,
): HTMLElement {
  const byKey = new Map<DeadlineKey, AuditView["findings"][number][]>();
  for (const f of view?.findings ?? []) {
    if (f.status !== "fail" && f.status !== "warn" && f.status !== "manual") continue;
    const key = ruleById(f.ruleId).deadline;
    byKey.set(key, [...(byKey.get(key) ?? []), f]);
  }
  const nextIdx = ORDERED.findIndex(([, d]) => daysUntil(d.date, now) >= 0);
  const rows = ORDERED.map(([key, d], i) => {
    const days = daysUntil(d.date, now);
    const date = shortDate(d.date);
    const hits = byKey.get(key) ?? [];
    const worst = hits.some((f) => f.status === "fail")
      ? "fail"
      : hits.some((f) => f.status === "warn")
        ? "warn"
        : hits.length
          ? "manual"
          : "clear";
    const status = view
      ? hits.length
        ? h(
            "ul",
            { class: "board__hits" },
            ...hits.map((f) =>
              h(
                "li",
                {},
                h(
                  "button",
                  {
                    type: "button",
                    class: `chip chip--${f.status}`,
                    "data-rule": f.ruleId,
                    title: ruleById(f.ruleId).title,
                    onclick: () => onPick?.(f.ruleId),
                  },
                  f.ruleId,
                ),
              ),
            ),
          )
        : h("span", { class: "board__clear" }, "nothing found")
      : h("span", { class: "board__muted" }, "load a repo");
    return h(
      "tr",
      {
        class: `board__row board__row--${worst}${i === nextIdx ? " is-next" : ""}${days < 0 ? " is-past" : ""}`,
      },
      h(
        "th",
        { scope: "row", class: "board__date" },
        h(
          "time",
          { datetime: d.date },
          h("span", { class: "board__d" }, date.day),
          h("span", { class: "board__m" }, `${date.month} ${date.year}`),
        ),
      ),
      h("td", { class: "board__eta" }, countdown(days)),
      h(
        "td",
        { class: "board__what" },
        h("a", { href: SOURCES[d.source].url, target: "_blank", rel: "noopener" }, d.label),
      ),
      h("td", { class: "board__status" }, status),
    );
  });
  return h(
    "div",
    { class: "board" },
    h(
      "table",
      { class: "board__t" },
      h("caption", { class: "sr" }, "Shopify cutover dates and the findings that hit each one"),
      h(
        "thead",
        {},
        h(
          "tr",
          {},
          h("th", { scope: "col" }, "Date"),
          h("th", { scope: "col" }, "When"),
          h("th", { scope: "col" }, "What happens"),
          h("th", { scope: "col" }, view ? "Your findings" : "Status"),
        ),
      ),
      h("tbody", {}, ...rows),
    ),
  );
}
