import { h } from "./dom.ts";

export const CODEMOD_URL = "https://github.com/atokim4/shopify-token-codemod";

/** The "Fix" tab: what to run once the check above finds raw stored-token Admin API calls or the refresh race. */
export function mountFix(root: HTMLElement): void {
  const row = (cells: string[], head = false) =>
    h(
      "tr",
      {},
      ...cells.map((c, i) => h(head ? "th" : "td", head ? { scope: "col" } : i ? { class: "n" } : {}, c)),
    );
  root.append(
    h(
      "div",
      { class: "src" },
      h("h1", { id: "h-fix", class: "title" }, "Fix it: shopify-token-codemod"),
      h(
        "p",
        { class: "lead" },
        "If the check flagged code that reads the offline token from your own table and calls the Admin API with it, that call starts failing an hour after the token was issued once expiring tokens are on. The codemod puts a refresh in front of each of those reads and sends the SDK's own refreshes through the same per-shop lease. Open source, MIT, runs on your machine.",
      ),
      h(
        "p",
        {},
        h(
          "a",
          { href: CODEMOD_URL, target: "_blank", rel: "noopener" },
          "github.com/atokim4/shopify-token-codemod",
        ),
      ),
      h("h2", { class: "h2" }, "Measured on a template app"),
      h(
        "p",
        {},
        "Stored token expired a minute ago, 8 calls at once (4 routes that read the token themselves, 4 unauthenticated.admin calls), 10 runs, real @shopify/shopify-app-react-router 4.0.6 with Prisma on SQLite and a strict-rotation token stub.",
      ),
      h(
        "table",
        { class: "plain" },
        h("caption", { class: "sr" }, "Before and after the codemod"),
        h(
          "thead",
          {},
          row(["", "Calls that failed", "Runs with a duplicate refresh", "invalid_grant replies"], true),
        ),
        h(
          "tbody",
          {},
          row(["Before (flag on, raw reads untouched)", "70/80", "10/10", "30"]),
          row(["After --write", "0/80", "0/10", "0"]),
        ),
      ),
      h("h2", { class: "h2" }, "Run it"),
      h(
        "pre",
        {},
        h(
          "code",
          {},
          [
            "git clone https://github.com/atokim4/shopify-token-codemod",
            "cd shopify-token-codemod && npm ci && npm run build",
            "node packages/codemod/dist/cli.js ../your-app            # report only",
            "node packages/codemod/dist/cli.js ../your-app --write    # apply",
          ].join("\n"),
        ),
      ),
      h("h2", { class: "h2" }, "What it will not do"),
      h(
        "ul",
        { class: "bul" },
        h(
          "li",
          {},
          "Rewrite scripts outside app/, or token copies in your own tables. Those are listed with file and line.",
        ),
        h(
          "li",
          {},
          "Wire apps that run two API keys on one session table, or storages that override storeSession(). The report says why.",
        ),
        h(
          "li",
          {},
          "Touch code that already gets its session from authenticate.admin or unauthenticated.admin.",
        ),
      ),
    ),
  );
}
