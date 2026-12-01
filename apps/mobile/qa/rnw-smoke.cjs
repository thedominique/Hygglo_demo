"use strict";
// React-Native-Web smoke for apps/mobile. SUPPLEMENTAL: it exercises the real screens through
// react-native-web in Chrome against a loopback mock API. It does NOT validate native iOS/Android
// behaviour (gestures, keyboard, camera/photos, safe areas, storage). Use the simulator for that.
//
// Usage: node apps/mobile/qa/rnw-smoke.cjs [--no-build] [--out DIR] [--only name,name]
// Env: PLAYWRIGHT_CORE (path to playwright-core), CHROME (path to Chrome), UI_PORT (8088), API_PORT (4898)
const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { createMockApi } = require("./mock-api.cjs");

const UI_PORT = Number(process.env.UI_PORT || 8088), API_PORT = Number(process.env.API_PORT || 4898);
const CHROME = process.env.CHROME || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const PW = process.env.PLAYWRIGHT_CORE || "/tmp/dominique-qa.oA3SuV/node_modules/playwright-core";
const args = process.argv.slice(2);
const opt = (n, d) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : d; };
const OUT = path.resolve(opt("--out", "/tmp/native-parity-qa-out"));
const ONLY = opt("--only", "") ? opt("--only").split(",") : null;
const mobile = path.resolve(__dirname, "..");
const DIST = path.join(OUT, "dist");
const VIEWPORTS = [{ name: "phone390", width: 390, height: 844 }, { name: "tablet820", width: 820, height: 1180 }, { name: "narrow320", width: 320, height: 640 }];
const VP_ARG = opt("--viewports", "phone390,tablet820,narrow320").split(",");
const SCHEMES = opt("--schemes", "light,dark").split(",");
const T_MS = Number(opt("--wait-ms", "5000"));
const results = []; // {viewport, scheme, scenario, step, status, note}

function build() {
  const env = { ...process.env, EXPO_PUBLIC_API_BASE_URL: `http://127.0.0.1:${API_PORT}`, CI: "1", EXPO_NO_TELEMETRY: "1" };
  const r = spawnSync(path.join(mobile, "../../node_modules/.bin/expo"), ["export", "--platform", "web", "--output-dir", DIST], { cwd: mobile, env, encoding: "utf8" });
  if (r.status !== 0) { console.error(r.stdout, r.stderr); throw new Error("expo export failed"); }
}
function serve() {
  const types = { ".html": "text/html", ".js": "text/javascript", ".json": "application/json", ".png": "image/png", ".ttf": "font/ttf", ".css": "text/css" };
  const s = http.createServer((q, r) => {
    let p = decodeURIComponent(new URL(q.url, "http://x").pathname); let f = path.join(DIST, p);
    if (!f.startsWith(DIST) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) f = path.join(DIST, "index.html");
    r.writeHead(200, { "content-type": types[path.extname(f)] || "application/octet-stream" }); fs.createReadStream(f).pipe(r);
  });
  return new Promise((ok, no) => { s.once("error", no); s.listen(UI_PORT, "127.0.0.1", () => ok(s)); });
}
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");

// ---- scenarios -------------------------------------------------------------------------------
// Each step is [name, run(ctx)]. `Missing` = a control the web build has that native lacks (parity gap).
// A selector that cannot be found in an existing screen is a FAIL to investigate (app or harness).
class Missing extends Error {}
class Delegated extends Error {}
const T = T_MS;
const tab = (page, name) => page.getByRole("tab", { name, exact: true });
async function need(loc, what) { try { await loc.waitFor({ state: "visible", timeout: T }); } catch { throw new Error(`not found: ${what}`); } return loc; }
const btn = (page, name) => page.getByRole("button", { name, exact: true }).first();
const click = async (ctx, name) => (await need(btn(ctx.page, name), `button ${name}`)).click();
const goTab = async (ctx, name) => (await need(tab(ctx.page, name), `tab ${name}`)).click();
const text = (page, t) => page.getByText(t).first();
// Demo accounts are the native UI: one tap signs in. The mock API answers as "Demo Tester".
async function login(ctx, who = "Anna Lind") {
  await goTab(ctx, "Account"); await click(ctx, "Sign in"); await click(ctx, who);
  await need(text(ctx.page, "Demo Tester"), "signed-in name");
}
const card = (page, title) => page.getByRole("button", { name: new RegExp(`^${title}\\.`) }).first();
const open = async (ctx, title) => { await goTab(ctx, "Rent"); await (await need(card(ctx.page, title), `card ${title}`)).click(); await need(text(ctx.page, "Choose dates"), "calendar"); };
const days = (ctx, a, b) => ctx.page.getByRole("button", { name: a, exact: true }).first().click().then(() => b && ctx.page.getByRole("button", { name: b, exact: true }).first().click());

const scenarios = {
  catalogue: [
    ["loads cards", async ({ page }) => { await need(card(page, "Cordless drill set"), "listing card"); }],
    ["search filters and restores", async ({ page }) => {
      const box = page.getByPlaceholder(/What do you want to rent/).first(); await need(box, "search box"); await box.fill("tent"); await btn(page, "Search").click();
      await need(card(page, "Two-person tent"), "tent result");
      await card(page, "Cordless drill set").waitFor({ state: "hidden", timeout: T }).catch(() => { throw new Error("search did not filter"); });
      await box.fill(""); await btn(page, "Search").click(); await need(card(page, "Cordless drill set"), "results restored");
    }],
    ["category pill", async ({ page }) => { await btn(page, "Outdoor").click(); await need(card(page, "Two-person tent"), "outdoor"); await card(page, "Party speaker").waitFor({ state: "hidden", timeout: T }); await btn(page, "All categories").click(); }],
    ["filters panel", async (ctx) => { await click(ctx, "Filters, collapsed"); await need(text(ctx.page, "City"), "city filter"); }],
    ["search assistant (MOCK reply)", async (ctx) => {
      await click(ctx, "Ask the search assistant");
      const box = ctx.page.getByLabel("Describe what you need", { exact: true }).first(); await need(box, "assistant input");
      await box.fill("a tent for the weekend in Göteborg"); await click(ctx, "Ask the assistant");
      await need(text(ctx.page, /MOCK assistant/), "assistant reply from mock");
    }],
    ["open detail + calendar", async (ctx) => { await open(ctx, "Cordless drill set"); await need(text(ctx.page, "Fictional demo drill with two batteries."), "description"); }],
  ],
  session: [
    ["sign in via demo account", async (ctx) => { await login(ctx); }],
    ["server-side session change is noticed on refresh", async (ctx) => {
      await login(ctx); ctx.api.reset(); await click(ctx, "Refresh");
      await need(text(ctx.page, /sign in/i), "signed-out prompt after server session ended");
    }],
    ["sign out", async (ctx) => { await login(ctx); await click(ctx, "Sign out"); await goTab(ctx, "Account"); await need(btn(ctx.page, "Sign in"), "Sign in on Account after sign out"); }],
    ["bad credentials rejected", async (ctx) => {
      await goTab(ctx, "Account"); await click(ctx, "Sign in");
      await ctx.page.getByLabel("Email", { exact: true }).fill("anna@demo.example"); await ctx.page.getByLabel("Password", { exact: true }).fill("wrong-password");
      await ctx.page.getByRole("button", { name: "Sign in", exact: true }).last().click();
      await need(text(ctx.page, "Email or password is incorrect."), "401 message");
    }],
  ],
  checkout: [
    ["signed-out detail asks to sign in", async (ctx) => { await open(ctx, "Two-person tent"); await days(ctx, "Sun, 29 Nov 2026", "Mon, 30 Nov 2026"); await need(text(ctx.page, /sign in/i), "sign-in prompt after choosing dates"); }],
    ["pick two days", async (ctx) => { await login(ctx); await open(ctx, "Two-person tent"); await days(ctx, "Sun, 29 Nov 2026", "Mon, 30 Nov 2026"); await need(text(ctx.page, /29|30/), "range shown"); }],
    ["booking request, MOCK failure, retry (no real payment)", async (ctx) => {
      await login(ctx); await open(ctx, "Two-person tent"); await days(ctx, "Sun, 29 Nov 2026", "Mon, 30 Nov 2026");
      ctx.api.state.failNextBooking = true;
      throw new Delegated("booking submit/receipt/retry is covered by qa/native-booking-flow.cjs (session 229, c585df9), not by this file");
    }],
  ],
  profile: [
    ["account overview, wallet, my listings", async (ctx) => { await login(ctx); await need(text(ctx.page, "Demo wallet"), "wallet card"); await need(text(ctx.page, "My listings"), "my listings"); }],
    ["local demand + post wanted reachable", async (ctx) => { await login(ctx); await click(ctx, "Local demand"); await need(text(ctx.page, /demand|wanted/i), "demand screen"); }],
  ],
  create: [
    ["gated when signed out", async (ctx) => { await goTab(ctx, "Create"); await need(text(ctx.page, "Sign in to list an item"), "gate"); }],
    ["create form opens when signed in", async (ctx) => { await login(ctx); await goTab(ctx, "Create"); await need(ctx.page.getByLabel(/Title/).first(), "title field"); }],
  ],
  about: [
    ["about sections expand", async (ctx) => { await goTab(ctx, "About"); await need(text(ctx.page, "What this is"), "about"); await text(ctx.page, "Payments and Swish").click(); }],
    ["go to Tests", async (ctx) => { await goTab(ctx, "About"); await click(ctx, "Tests"); await need(text(ctx.page, "Manual checklist"), "tests screen"); await text(ctx.page, "Loading test report…").waitFor({ state: "hidden", timeout: T }).catch(() => { throw new Error("test report stuck loading"); }); }],
    ["go to Local demand", async (ctx) => { await goTab(ctx, "About"); await click(ctx, "Local demand"); await need(text(ctx.page, /demand|wanted/i), "demand"); }],
  ],
  guide: [
    ["test steps guide opens", async ({ page }) => { await page.getByTestId("native-test-steps-button").click(); await need(page.getByTestId("native-test-steps-sheet"), "sheet"); await page.getByTestId("native-test-steps-minimise").click(); }],
  ],
};

async function main() {
  fs.mkdirSync(OUT, { recursive: true });
  if (!args.includes("--no-build")) build();
  const api = createMockApi({ port: API_PORT, origins: [`http://127.0.0.1:${UI_PORT}`] });
  await api.start(); const ui = await serve();
  const { chromium } = require(PW);
  const browser = await chromium.launch({ executablePath: CHROME, headless: true });
  const external = new Set();
  try {
    for (const vp of VIEWPORTS.filter((v) => VP_ARG.includes(v.name))) for (const scheme of SCHEMES) {
      for (const [sname, steps] of Object.entries(scenarios)) {
        if (ONLY && !ONLY.includes(sname)) continue;
        api.reset();
        const context = await browser.newContext({ viewport: { width: vp.width, height: vp.height }, colorScheme: scheme });
        // Never touch the network beyond loopback: seeded photos live on the public site.
        await context.route((u) => !["127.0.0.1", "localhost"].includes(u.hostname), (route) => {
          external.add(route.request().url().slice(0, 100));
          return /\.(png|jpe?g|webp)(\?|$)/i.test(route.request().url()) ? route.fulfill({ status: 200, contentType: "image/png", body: PNG }) : route.abort();
        });
        const page = await context.newPage(); const errors = [];
        page.on("pageerror", (e) => errors.push(String(e).slice(0, 200)));
        await page.goto(`http://127.0.0.1:${UI_PORT}/`, { waitUntil: "load" });
        for (const [name, run] of steps) {
          api.reset(); await page.evaluate(() => { try { localStorage.clear(); sessionStorage.clear(); } catch {} }); await context.clearCookies(); await page.goto(`http://127.0.0.1:${UI_PORT}/`, { waitUntil: "load" });
          const row = { viewport: vp.name, scheme, scenario: sname, step: name, status: "PASS", note: "" };
          const shot = path.join(OUT, `${vp.name}-${scheme}-${sname}-${name.replace(/\W+/g, "_")}.png`);
          try { await run({ page, api, context, vp, scheme }); }
          catch (e) { row.status = e instanceof Missing ? "MISSING" : e instanceof Delegated ? "DELEGATED" : "FAIL"; row.note = String(e.message).split("\n")[0]; }
          await page.screenshot({ path: shot }).catch(() => {}); row.screenshot = shot; results.push(row);
          const over = await page.evaluate(() => { const w = window.innerWidth; const bad = []; for (const e of document.querySelectorAll("[data-testid],[role=button],[role=tab]")) { const r = e.getBoundingClientRect(); if (r.width && r.height && r.top < 90 && getComputedStyle(e).visibility !== "hidden" && e.offsetParent !== null && (r.right > w + 1 || r.left < -1)) bad.push(`${e.getAttribute("data-testid") || e.getAttribute("aria-label") || e.textContent.slice(0, 24)} [${Math.round(r.left)},${Math.round(r.right)}]`); } return { scrollW: document.documentElement.scrollWidth, w, bad: bad.slice(0, 4) }; }).catch(() => null);
          if (over && (over.bad.length || over.scrollW > over.w + 1)) results.push({ viewport: vp.name, scheme, scenario: sname, step: `layout after "${name}"`, status: "LAYOUT", note: `clipped: ${over.bad.join("; ")} scrollWidth ${over.scrollW} > ${over.w}`, screenshot: shot });
        }
        if (errors.length) results.push({ viewport: vp.name, scheme, scenario: sname, step: "page errors", status: "FAIL", note: errors.join(" | ") });
        await context.close();
      }
    }
  } finally { await browser.close(); ui.close(); }
  const report = { generatedAt: new Date().toISOString(), note: "react-native-web smoke; not native validation", results,
    api: { violations: api.violations, unmocked: [...new Set(api.unmocked)], schemaFailures: [...new Set(api.schemaFailures)], mutationsSeen: api.log.filter((l) => l.method !== "GET" && l.method !== "OPTIONS").map((l) => `${l.method} ${l.path} ${l.status}`) },
    externalBlocked: [...external] };
  await api.stop();
  fs.writeFileSync(path.join(OUT, "report.json"), JSON.stringify(report, null, 2));
  const c = (s) => results.filter((r) => r.status === s).length;
  console.log(`PASS ${c("PASS")} FAIL ${c("FAIL")} MISSING ${c("MISSING")} LAYOUT ${c("LAYOUT")}; blocked POSTs: ${api.violations.length}; unmocked GETs: ${report.api.unmocked.length}; schema failures: ${report.api.schemaFailures.length}`);
  for (const r of results.filter((r) => r.status !== "PASS")) console.log(`${r.status} ${r.viewport}/${r.scheme} ${r.scenario}: ${r.step} - ${r.note}`);
  console.log("report:", path.join(OUT, "report.json"));
  process.exitCode = c("FAIL") || api.violations.length ? 1 : 0;
}
main().catch((e) => { console.error(e); process.exit(2); });
