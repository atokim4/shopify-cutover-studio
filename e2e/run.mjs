// Smoke test on the built site, served by vite preview with the production _headers (CSP included).
// Fails on any console error, page error, CSP violation or request to another origin.
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { zipSync, strToU8 } from "fflate";
import { chromium } from "playwright-core";
import { preview } from "vite";

const SHOTS = resolve(process.cwd(), process.env.SHOTS_DIR ?? "../deliverables/screenshots");
mkdirSync(SHOTS, { recursive: true });
const CHROME = [
  process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH,
  "/usr/bin/google-chrome",
  "/usr/bin/chromium",
  "/usr/bin/chromium-browser",
].find(Boolean);

const checks = [];
const ok = (name, cond, detail = "") => {
  checks.push({ name, pass: Boolean(cond), detail });
  console.log(`${cond ? "PASS" : "FAIL"} ${name}${detail ? ` (${detail})` : ""}`);
};

const server = await preview({
  root: process.cwd(),
  logLevel: "silent",
  preview: { host: "127.0.0.1", port: 0 },
});
const BASE = server.resolvedUrls.local[0].replace(/\/$/, "");
const browser = await chromium.launch({
  headless: true,
  executablePath: CHROME,
  args: ["--no-sandbox", "--disable-dev-shm-usage"],
});
try {
  const res = await fetch(`${BASE}/`);
  const csp = res.headers.get("content-security-policy") ?? "";
  ok(
    "strict CSP served",
    csp.includes("connect-src 'self'") && csp.includes("style-src 'self'") && !csp.includes("unsafe"),
  );

  const ctx = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  const page = await ctx.newPage();
  const problems = [];
  const foreign = [];
  const github = [];
  page.on("console", (m) => m.type() === "error" && problems.push(m.text()));
  page.on("pageerror", (e) => problems.push(String(e)));
  page.on("request", (r) => {
    const u = new URL(r.url());
    if (
      !["127.0.0.1", "localhost"].includes(u.hostname) &&
      !u.protocol.startsWith("blob") &&
      !u.protocol.startsWith("data")
    ) {
      if (["api.github.com", "raw.githubusercontent.com"].includes(u.hostname)) github.push(r.url());
      else foreign.push(r.url());
    }
  });

  await page.goto(`${BASE}/`);
  await page.waitForSelector(".board__row");
  ok("empty state shows 11 deadline rows", (await page.locator(".board__row").count()) === 11);
  await page.screenshot({ path: `${SHOTS}/01-empty-desktop.png` });

  // sample repo
  await page.getByRole("button", { name: /ReturnEase/ }).click();
  await page.waitForSelector(".res__name");
  const name = await page.locator(".res__name").textContent();
  ok("sample loads", name?.includes("xaise-project/ReturnEase@4ba6243"), name ?? "");
  const t03 = page.locator("#f-T03");
  ok(
    "ReturnEase: T03 fails (adapter 6.0.9 drops refresh token)",
    (await t03.getAttribute("class"))?.includes("finding--fail"),
  );
  ok("evidence row shows file + line", (await t03.locator(".ev tbody tr").count()) > 0);
  ok("fix snippet shown", (await t03.locator(".fix__code").textContent())?.includes("8.0.0"));
  ok(
    "source link points at Shopify",
    (await t03.locator(".finding__src a").getAttribute("href"))?.startsWith("https://community.shopify.dev/"),
  );
  ok("board chips present", (await page.locator(".board .chip").count()) > 3);
  await page.screenshot({ path: `${SHOTS}/02-sample-returnease.png`, fullPage: false });

  // board chip jumps to the finding
  await page.locator('.board .chip[data-rule="V01"]').click();
  await page.waitForTimeout(400);
  ok(
    "chip opens + focuses its finding",
    await page.evaluate(() => document.activeElement?.closest("#f-V01") !== null),
  );

  // filter
  await page.locator('.filter[data-filter="pass"]').click();
  const shownPass = await page.locator(".finding").count();
  ok(
    "filter shows only passing findings",
    shownPass > 0 && (await page.locator(".finding--fail").count()) === 0,
    String(shownPass),
  );
  await page.locator('.filter[data-filter="all"]').click();

  // markdown download
  const [dl] = await Promise.all([
    page.waitForEvent("download"),
    page.getByRole("button", { name: "Download .md" }).click(),
  ]);
  const md = await (await dl.createReadStream()).toArray().then((c) => Buffer.concat(c).toString("utf8"));
  ok(
    "markdown report downloads",
    md.startsWith("# Shopify Jan 2027 cutover report") && md.includes("### FAIL T03"),
    dl.suggestedFilename(),
  );

  // print / PDF
  const pdf = await page.pdf({ format: "A4", printBackground: true });
  writeFileSync(`${SHOTS}/report-returnease.pdf`, pdf);
  ok("print to PDF renders", pdf.length > 20_000, `${Math.round(pdf.length / 1024)} KB`);

  // upload a ZIP through the file input
  const zip = zipSync({
    "my-app-main/package.json": strToU8(
      JSON.stringify({ dependencies: { "@shopify/shopify-app-react-router": "^4.0.7" } }),
    ),
    "my-app-main/package-lock.json": strToU8(
      JSON.stringify({
        packages: {
          "node_modules/@shopify/shopify-app-react-router": { version: "4.0.7" },
          "node_modules/@shopify/shopify-api": { version: "15.1.5" },
        },
      }),
    ),
    "my-app-main/app/shopify.server.ts": strToU8(
      "shopifyApp({ apiVersion: ApiVersion.January26, future: { expiringOfflineAccessTokens: true } });",
    ),
  });
  await page.setInputFiles("#repo-file", {
    name: "my-app-main.zip",
    mimeType: "application/zip",
    buffer: Buffer.from(zip),
  });
  await page.waitForFunction(() => document.querySelector(".res__name")?.textContent === "my-app-main");
  ok(
    "ZIP upload runs the checks",
    (await page.locator("#f-V01").getAttribute("class"))?.includes("finding--fail"),
  );

  // public GitHub URL (GitHub stubbed, so the run is hermetic; the CSP still has to allow both hosts)
  ok("nothing sent to GitHub before a URL is submitted", github.length === 0, github.slice(0, 2).join(" "));
  const SHA = "0123456789abcdef0123456789abcdef01234567";
  const RAW = {
    "package.json": JSON.stringify({ dependencies: { "@shopify/shopify-api": "15.1.4" } }),
    "package-lock.json": JSON.stringify({
      packages: { "node_modules/@shopify/shopify-api": { version: "15.1.4" } },
    }),
    "app/shopify.server.ts": "shopifyApp({ apiVersion: ApiVersion.October25 });",
  };
  const json = (body) => ({ status: 200, contentType: "application/json", body: JSON.stringify(body) });
  await page.route("https://api.github.com/**", (route) => {
    const u = new URL(route.request().url());
    if (u.pathname === "/repos/demo-org/demo-app") return route.fulfill(json({ default_branch: "main" }));
    if (u.pathname === "/repos/demo-org/demo-app/commits/main") return route.fulfill(json({ sha: SHA }));
    if (u.pathname === `/repos/demo-org/demo-app/git/trees/${SHA}`)
      return route.fulfill(
        json({
          truncated: false,
          tree: [
            ...Object.entries(RAW).map(([path, t]) => ({ path, type: "blob", size: t.length })),
            { path: "node_modules/x/package.json", type: "blob", size: 10 },
            { path: "app", type: "tree" },
          ],
        }),
      );
    return route.fulfill({ status: 404, body: "{}" });
  });
  await page.route("https://raw.githubusercontent.com/**", (route) => {
    const path = new URL(route.request().url()).pathname.split(`/${SHA}/`)[1];
    return RAW[path] ? route.fulfill({ status: 200, body: RAW[path] }) : route.fulfill({ status: 404 });
  });
  await page.fill("#repo-url", "nope.example.com/a/b");
  await page.getByRole("button", { name: "Check repo" }).click();
  ok(
    "non-GitHub URL is refused with a message",
    (await page.locator(".err").textContent())?.includes("github.com"),
  );
  await page.fill("#repo-url", "https://github.com/demo-org/demo-app");
  await page.getByRole("button", { name: "Check repo" }).click();
  await page.waitForFunction(() =>
    document.querySelector(".res__name")?.textContent?.startsWith("demo-org/demo-app@"),
  );
  ok(
    "GitHub URL reads only relevant files and runs the checks",
    (await page.locator("#f-V01").getAttribute("class"))?.includes("finding--fail") &&
      !github.some((u) => u.includes("node_modules")) &&
      github.filter((u) => u.includes("raw.githubusercontent.com")).length === 3,
    `${github.length} GitHub requests`,
  );
  await page.unrouteAll();

  // broken ZIP -> readable error
  await page.setInputFiles("#repo-file", {
    name: "broken.zip",
    mimeType: "application/zip",
    buffer: Buffer.from("not a zip"),
  });
  await page.waitForSelector(".err:not([hidden])");
  ok(
    "broken ZIP gives a readable error",
    (await page.locator(".err").textContent())?.includes("Could not read broken.zip"),
  );

  // paste
  await page.locator(".paste__wrap > summary").click();
  await page.fill("#p-pkg", JSON.stringify({ dependencies: { "@shopify/shopify-app-remix": "^4.0.0" } }));
  await page.getByRole("button", { name: "Check pasted files" }).click();
  await page.waitForFunction(() => document.querySelector(".res__name")?.textContent === "Pasted files");
  ok(
    "pasted package.json: old remix fails T01",
    (await page.locator("#f-T01").getAttribute("class"))?.includes("finding--fail"),
  );

  // lab
  await page.locator('a[data-tab="lab"]').click();
  await page.waitForSelector(".cmp tbody tr");
  ok("lab compares 6 strategies", (await page.locator(".cmp tbody tr").count()) === 6);
  ok("histogram rendered", (await page.locator(".hist .hist__bar").count()) > 0);
  await page.getByRole("button", { name: "Cron + webhook, same instant" }).click();
  await page.waitForFunction(() =>
    document.querySelector(".cmp caption")?.textContent?.startsWith("2 callers"),
  );
  const naiveRuns = await page.locator(".cmp tbody tr").first().locator("td").nth(1).textContent();
  ok("preset: no coordination fails in 100/100 runs", naiveRuns === "100/100", naiveRuns ?? "");
  await page.getByRole("button", { name: "20 jobs, pool of 10, slow endpoint" }).click();
  await page.waitForFunction(() =>
    document.querySelector(".cmp caption")?.textContent?.startsWith("20 callers"),
  );
  await page.screenshot({ path: `${SHOTS}/03-lab-desktop.png` });

  // sources
  await page.locator('a[data-tab="sources"]').click();
  await page.waitForSelector(".src table");
  ok(
    "sources tab lists 26 checks",
    (await page.locator(".src table").nth(1).locator("tbody tr").count()) === 26,
  );

  // fix
  await page.locator('a[data-tab="fix"]').click();
  await page.waitForSelector("#panel-fix table");
  ok("fix tab shows before/after rows", (await page.locator("#panel-fix tbody tr").count()) === 2);
  ok(
    "fix tab links the codemod repo",
    (await page.locator('#panel-fix a[href="https://github.com/atokim4/shopify-token-codemod"]').count()) === 1,
  );
  await page.screenshot({ path: `${SHOTS}/04-fix-desktop.png` });

  // attribution
  await page.goto(`${BASE}/?via=pph#check`);
  const foot = await page.locator("#foot").textContent();
  ok(
    "?via=pph shows only the PPH link",
    foot?.includes("PeoplePerHour") && !foot.includes("GitHub") && !foot.includes("Upwork"),
  );
  await page.goto(`${BASE}/`);
  ok("no ?via: repo link only", (await page.locator("#foot").textContent())?.includes("Source on GitHub"));

  // mobile
  const m = await browser.newContext({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 2,
    isMobile: true,
    hasTouch: true,
  });
  const mp = await m.newPage();
  mp.on("pageerror", (e) => problems.push(String(e)));
  await mp.goto(`${BASE}/`);
  await mp.getByRole("button", { name: /bundlekit/ }).click();
  await mp.waitForSelector(".res__name");
  const overflow = await mp.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  ok("mobile: no horizontal page overflow", overflow <= 0, `${overflow}px`);
  await mp.screenshot({ path: `${SHOTS}/04-mobile-results.png` });
  await mp.goto(`${BASE}/#lab`);
  await mp.waitForSelector(".cmp tbody tr");
  const overflowLab = await mp.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  ok("mobile lab: no horizontal page overflow", overflowLab <= 0, `${overflowLab}px`);
  await mp.screenshot({ path: `${SHOTS}/05-mobile-lab.png` });

  ok("no console / page / CSP errors", problems.length === 0, problems.slice(0, 3).join(" | "));
  ok("no requests to other origins", foreign.length === 0, foreign.slice(0, 3).join(" "));
} finally {
  await browser.close();
  await new Promise((r) => server.httpServer.close(r));
}
const failed = checks.filter((c) => !c.pass);
console.log(`\n${checks.length - failed.length}/${checks.length} checks passed`);
process.exit(failed.length ? 1 : 0);
