import { grep } from "./context.ts";
import type { Rule } from "./types.ts";

export const P01_SCRIPT_TAGS: Rule = {
  id: "P01",
  area: "platform",
  title: "No script tags",
  severity: "breaks",
  deadline: "scriptTags",
  source: "scriptTag",
  fix: `Move storefront JS into a theme app extension (app embed block):
shopify app generate extension --template theme_app_extension
Analytics / conversion scripts: a web pixel extension instead.`,
  check(ctx) {
    const ev = grep(
      ctx.code,
      /scriptTagCreate|scriptTagUpdate|scriptTags\s*\(|script_tags(?:\.json)?\b|ScriptTag\b/,
      8,
    );
    return ev.length
      ? {
          status: "fail",
          message: `${ev.length} script tag reference(s). Creating them already errors (since Oct 1 2026) and existing ones stop running on storefronts on Mar 1 2027.`,
          evidence: ev,
        }
      : { status: "pass", message: "No script tag API use found.", evidence: [] };
  },
};

export const P02_IP_ALLOWLIST: Rule = {
  id: "P02",
  area: "platform",
  title: "IP allowlist enforced in the Dev Dashboard",
  severity: "breaks",
  deadline: "ipAllowlist",
  source: "ipAllowlist",
  fix: `Dev Dashboard -> your app -> IP allowlist: turn enforcement on.
Static egress IPs: add the addresses / CIDR ranges.
Serverless (Vercel, Netlify, Cloudflare, Fly): allow the host's ASNs and list the countries you run in.`,
  check(ctx) {
    const hosts = [...ctx.files.keys()].filter((p) =>
      /(^|\/)(vercel\.json|netlify\.toml|wrangler\.(toml|jsonc?)|fly\.toml|render\.yaml|app\.yaml)$/.test(p),
    );
    const host = hosts.length
      ? ` Hosting config found (${hosts.join(", ")}): if egress IPs are not fixed, use the provider's ASNs.`
      : "";
    return {
      status: "manual",
      message: `Not visible in a repo. Public apps that don't enforce an allowlist by Jan 14 2027 23:59 ET are uninstalled from every store on Jan 15.${host}`,
      evidence: hosts.map((h) => ({ file: h, line: 1, text: h })),
    };
  },
};

export const PLATFORM_RULES: readonly Rule[] = [P01_SCRIPT_TAGS, P02_IP_ALLOWLIST];
