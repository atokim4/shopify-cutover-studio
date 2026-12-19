# Shopify Cutover Studio

A free check for Shopify app repos before the January 2027 changes. Give it a public GitHub repo URL, drop in your repo ZIP, or paste `package.json`, the lockfile and `shopify.app.toml`. It tells you what breaks, on which date, in which file and line, and how to fix it. It runs in your browser and nothing is uploaded. The only outside requests are the GitHub reads when you use a repo URL (api.github.com for the file list, raw.githubusercontent.com for up to 400 relevant files, pinned to one commit).

Live: https://shopify-cutover-studio.netlify.app

![Findings for a sample repo on the deadlines board](docs-shot.png)

## Why I built it

Several Shopify deadlines land within a few weeks of each other, and each one hits a different part of an app:

| Date                  | What happens                                                                                                   |
| --------------------- | -------------------------------------------------------------------------------------------------------------- |
| Dec 9 and Dec 17 2026 | Security releases for the official app packages (ID token validation, app proxy signatures and more)           |
| Jan 1 2027            | Public apps still on non-expiring offline tokens get delisted and blocked from new installs                    |
| Jan 15 2027           | Apps without an IP allowlist get uninstalled from every store; merchants see token warnings                    |
| Jan 16 2027           | API 2026-01 stops being accessible and requests fall forward to a newer version                                |
| Jan 18 2027           | New Shopify IDs no longer increase over time                                                                   |
| Mar 1 2027            | Script tags stop running on storefronts                                                                        |
| Apr 1 2027            | Admin API calls with non-expiring offline tokens return 403; API 2027-04 sends REST and webhook IDs as strings |

Every date links to Shopify's own page in the app, and I checked each one against shopify.dev on Dec 18 2026. If Shopify moves a date, their page wins.

Before writing the checks I read 160 open-source Shopify Node apps by hand. The flag was the easy part: 88 of the 100 recently active ones had it on, with a package version and session storage that support it. The problems were in the places the flag doesn't reach. Some apps read a stored access token and call the Admin API themselves, which stops working an hour after the first refresh. One used a session adapter version that silently drops the refresh token on save. And 43 of those 88 call the Admin API outside a page load (webhooks, cron, `unauthenticated.admin`) with nothing stopping two of them from refreshing at the same moment.

## What it checks

26 checks in five groups. Each one has a severity, a deadline, the file and line it matched, a fix snippet and a source link.

- **Expiring offline tokens:** package version, the `expiringOfflineAccessTokens` flag, whether session storage keeps the refresh token (including the Prisma adapter before 8.0.0), Prisma columns and migrations, stored tokens used outside the library, refresh coordination for background work, `invalid_grant` handling and token rotation in hand-written refresh code, `expiring=1` on hand-written token exchange.
- **API versions:** pinned versions in code, in `shopify.app.toml` webhooks and in hard-coded `/admin/api/<version>/` URLs.
- **Security releases:** every resolved copy in the lockfile, transitive ones too, against the Dec 9 and Dec 17 patched versions. Also app proxy routes on an unpatched signature check, and the Ruby `shopify_api` critical fixes. Lockfiles from npm, pnpm, yarn (v1 and berry), bun, Composer and Bundler are supported.
- **IDs:** `since_id` and highest-id checkpoints, `sortKey: ID`, "newer means bigger id" comparisons, `Number()`/`parseInt()` on IDs, Int columns that hold Shopify IDs, and REST call sites to review before 2027-04.
- **Platform:** script tags, and a reminder for the IP allowlist, which lives in the Dev Dashboard where no repo check can see it.

Findings export as Markdown or print to PDF, so you can attach them to a ticket or send them to a client.

It is a static check. It reads code and never runs it, so treat a pass as "the pattern wasn't found in the files you gave it", not as a guarantee.

## The refresh race lab

With expiring tokens every refresh rotates the refresh token. If a webhook and a cron job both see a token near expiry, both refresh with the same refresh token. One wins and the other gets `invalid_grant`. The lab replays that against a stubbed token endpoint for six strategies: no coordination, re-read once, re-read with short waits, in-process single-flight, a database row lock held across the call, and a lease taken before the call. It does 100 seeded runs each, with your numbers for callers, instances, timing and pool size.

The lab is a model. Next to it are numbers I measured on the real `@shopify/shopify-app-react-router` 4.0.6 with a stubbed endpoint. Two callers at the same instant failed one of them in 100 of 100 runs. A row lock held across a 2-second token call made another shop's query wait about 1.9 s for a pool connection. A lease kept 19 of 20 jobs going with the still-valid token.

## How accurate the checks are

The token checks run against the 160 apps from that census, each pinned to a commit, and match my hand-read verdicts on all of them: ready or not, raw token use, refresh lock. I wrote the rules against that same set, so that's a regression test, not an independent benchmark. For an independent check I then took 22 more public apps from the same templates, pushed between Dec 10 and Dec 19 and never seen by the census, labelled them by hand first and only then ran the checker. It got the ready verdict right on 22 of 22, the raw-token verdict on 18 of the 19 ready apps (it counted a throwaway script in the repo root as app code) and the refresh-lock verdict on 21 of 22 (it missed an in-process single flight keyed by shop). Both misses are fixed now, so those two are regression cases too. The `Number()`-on-IDs check was compared with a separate hand-read census and gave 1 hit that the census hadn't confirmed. Those fixtures are excerpts of other people's repos without a license, so they stay out of this repo; the test skips when they're missing.

The three samples in the app are open-source apps under the MIT license, pinned to a commit. Their license text ships with each sample.

## Run it locally

```sh
npm ci
npm run dev        # http://localhost:5173
npm run check      # types, lint, format, 178 unit tests, build
npm run e2e        # Playwright smoke test on the built site with the production CSP
```

Node 22.18 or newer. The site is static (`dist/`). `public/_headers` sets a strict Content-Security-Policy: no inline scripts or styles, `connect-src 'self'`, fonts bundled.

## Layout

```
src/ingest/      ZIP, pasted-file and public GitHub URL input
src/lockfile/    npm, pnpm, yarn, bun, composer and Gemfile lockfile parsers
src/rules/       the 26 checks, their sources and deadlines
src/race/        discrete-event simulator, token endpoint stub, Web Worker
src/report/      Markdown export
src/ui/          the three screens
```

## License

MIT. Made by Sunnatulla E.
