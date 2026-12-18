import { RULES } from "../rules/index.ts";
import { DEADLINES, SOURCES } from "../rules/sources.ts";
import { h } from "./dom.ts";

const AREA = {
  tokens: "Expiring tokens",
  versions: "API versions",
  security: "Security releases",
  ids: "IDs",
  platform: "Platform",
} as const;
const SEV = { breaks: "Breaks", risk: "Risk", review: "Review" } as const;

export function mountSources(root: HTMLElement): void {
  const deadlines = Object.values(DEADLINES).sort((a, b) => a.date.localeCompare(b.date));
  root.append(
    h(
      "div",
      { class: "src" },
      h("h1", { id: "h-sources", class: "title" }, "Deadlines and where they come from"),
      h(
        "p",
        { class: "lead" },
        "Every date and version below was checked against shopify.dev and community.shopify.dev on Dec 18 2026. If Shopify moves a date, the linked page wins over this tool.",
      ),
      h(
        "table",
        { class: "plain" },
        h("caption", { class: "sr" }, "Cutover dates"),
        h(
          "thead",
          {},
          h(
            "tr",
            {},
            h("th", { scope: "col" }, "Date"),
            h("th", { scope: "col" }, "What happens"),
            h("th", { scope: "col" }, "Source"),
          ),
        ),
        h(
          "tbody",
          {},
          ...deadlines.map((d) =>
            h(
              "tr",
              {},
              h("td", { class: "n" }, d.date),
              h("td", {}, d.label),
              h(
                "td",
                {},
                h(
                  "a",
                  { href: SOURCES[d.source].url, target: "_blank", rel: "noopener" },
                  SOURCES[d.source].title,
                ),
              ),
            ),
          ),
        ),
      ),
      h("h2", { class: "h2" }, `The ${RULES.length} checks`),
      h(
        "table",
        { class: "plain" },
        h("caption", { class: "sr" }, "Rule catalogue"),
        h(
          "thead",
          {},
          h(
            "tr",
            {},
            h("th", { scope: "col" }, "ID"),
            h("th", { scope: "col" }, "Check"),
            h("th", { scope: "col" }, "Area"),
            h("th", { scope: "col" }, "If it fails"),
            h("th", { scope: "col" }, "Date"),
          ),
        ),
        h(
          "tbody",
          {},
          ...RULES.map((r) =>
            h(
              "tr",
              {},
              h("td", { class: "n" }, r.id),
              h("td", {}, h("a", { href: SOURCES[r.source].url, target: "_blank", rel: "noopener" }, r.title)),
              h("td", {}, AREA[r.area]),
              h("td", {}, SEV[r.severity]),
              h("td", { class: "n" }, DEADLINES[r.deadline].date),
            ),
          ),
        ),
      ),
      h("h2", { class: "h2" }, "What this tool does not see"),
      h(
        "ul",
        { class: "bul" },
        h(
          "li",
          {},
          "Dashboard settings: the IP allowlist, the expiring-token declaration in the Dev Dashboard, app distribution.",
        ),
        h(
          "li",
          {},
          "Your production database: whether the refresh-token columns exist there, and what is stored.",
        ),
        h(
          "li",
          {},
          "Code paths that build Admin API calls in ways the patterns don't cover. Static checks read code; they don't run it.",
        ),
      ),
    ),
  );
}
