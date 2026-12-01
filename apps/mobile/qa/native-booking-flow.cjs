"use strict";
// MOBILE-01: actual React-Native-Web booking controls, against loopback fixtures only.
// Supplemental UI verification, NOT an iOS/Android device or live-provider test.
// node apps/mobile/qa/native-booking-flow.cjs [--no-build] [--dark]
const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { createMockApi } = require("./mock-api.cjs");
const UI_PORT = 4964, API_PORT = 4965;
const ROOT = path.resolve(__dirname, "../../..");
const OUT = path.resolve(__dirname, "../dist/booking-flow-qa");
const DIST = path.join(OUT, "export");
const ORIGIN = `http://127.0.0.1:${UI_PORT}`, API = `http://127.0.0.1:${API_PORT}`;
const PW = process.env.PLAYWRIGHT_CORE || "/tmp/dominique-qa.oA3SuV/node_modules/playwright-core";
const CHROME = process.env.CHROME || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const results = [], errors = [], blocked = [], replacements = [];
const button = (page, name) => page.getByRole("button", { name, exact: true }).first();
const visible = (locator) => locator.waitFor({ state: "visible", timeout: 8000 });
async function main() {
  fs.mkdirSync(OUT, { recursive: true });
  if (!process.argv.includes("--no-build")) {
    const r = spawnSync(path.join(ROOT, "node_modules/.bin/expo"), ["export", "--platform", "web", "--output-dir", DIST], { cwd: path.join(ROOT, "apps/mobile"), env: { ...process.env, EXPO_PUBLIC_API_BASE_URL: API, CI: "1", EXPO_NO_TELEMETRY: "1" }, encoding: "utf8", timeout: 90000 });
    fs.writeFileSync(path.join(OUT, "build.log"), `${r.stdout || ""}\n${r.stderr || ""}`);
    assert.equal(r.status, 0, "own Expo web export must succeed; inspect build.log");
  }
  const api = createMockApi({ port: API_PORT, origins: [ORIGIN] });
  await api.start();
  const ui = http.createServer((req, res) => {
    const file = path.resolve(DIST, `.${new URL(req.url, ORIGIN).pathname}`);
    const safe = file.startsWith(`${DIST}/`) && fs.existsSync(file) && fs.statSync(file).isFile() ? file : path.join(DIST, "index.html");
    res.writeHead(200, { "content-type": ({ ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".png": "image/png" })[path.extname(safe)] || "application/octet-stream" });
    fs.createReadStream(safe).pipe(res);
  });
  await new Promise((ok, no) => { ui.once("error", no); ui.listen(UI_PORT, "127.0.0.1", ok); });
  let browser;
  try {
    browser = await require(PW).chromium.launch({ executablePath: CHROME, headless: true });
    for (const scheme of process.argv.includes("--dark") ? ["light", "dark"] : ["light"]) {
      api.reset(); const logStart = api.log.length; const context = await browser.newContext({ viewport: { width: 390, height: 844 }, colorScheme: scheme });
      await context.route("**/*", async route => {
        const req = route.request(), url = new URL(req.url());
        if (![ORIGIN, API].includes(url.origin)) { blocked.push(req.url()); return route.abort(); }
        if (url.origin === API && req.method() === "POST" && /\/bookings\/[^/]+\/replace$/.test(url.pathname)) {
          replacements.push(req.postDataJSON());
          return route.fulfill({ status: 409, contentType: "application/json", headers: { "access-control-allow-origin": ORIGIN, "access-control-allow-credentials": "true" }, body: JSON.stringify({ error: { code: "price_quote_changed", message: "MOCK price changed before commit" } }) });
        }
        if (url.origin === API && req.method() === "POST" && url.pathname === "/v1/bookings") {
          const response = await route.fetch();
          if (!response.ok()) return route.fulfill({ response });
          const b = await response.json(); const source = req.postDataJSON();
          // Enrich the shared minimal fixture with immutable fields needed by edit eligibility.
          Object.assign(b, { holdExpiresAt: "2099-11-29T10:00:00.000Z", note: source.note, refundPreference: source.refundPreference || "original", financialPolicyVersion: "original-source-v1" });
          Object.assign(api.state.bookings.find(item => item.id === b.id), b);
          return route.fulfill({ response, json: b });
        }
        return route.continue();
      });
      const page = await context.newPage(); page.setDefaultTimeout(8000);
      page.on("pageerror", e => errors.push(String(e)));
      const step = async (name, action) => {
        try { await action(); results.push({ scheme, step: name, status: "PASS" }); }
        catch (error) { results.push({ scheme, step: name, status: "FAIL", error: String(error) }); await page.screenshot({ path: path.join(OUT, `${scheme}-failure.png`) }); fs.writeFileSync(path.join(OUT, `${scheme}-failure.txt`), await page.locator("body").innerText()); throw error; }
      };
      // New checkout: choose Swish, enter a test number (UI only), review, pay, then resolve on the loopback phone page API.
      const swish = async () => { await page.getByRole("radio", { name: /^Swish/ }).first().click(); await page.getByLabel("Swish test number, digits only", { exact: true }).fill("0701234567"); };
      const phonePage = async (scenario) => { await page.getByRole("button", { name: "Open payment simulator", exact: true }).waitFor(); const [token] = [...api.state.challenges.keys()].slice(-1); const res = await fetch(`${API}/v1/booking-payment-challenges/resolve`, { method: "POST", headers: { "content-type": "application/json", origin: API }, body: JSON.stringify({ token, scenario }) }); assert.equal(res.status, 200); };
      const openListing = async () => { await page.getByRole("tab", { name: "Rent", exact: true }).click(); await page.getByRole("button", { name: /^Two-person tent\./ }).first().click(); await visible(page.getByText("Choose dates", { exact: true })); };
      const posts = () => api.log.slice(logStart).filter(e => e.method === "POST" && e.path === "/v1/bookings");
      await page.goto(ORIGIN, { waitUntil: "load" });
      await step("demo sign-in and empty calendar has no payment CTA", async () => {
        await page.getByRole("tab", { name: "Account", exact: true }).click(); await button(page, "Sign in").click(); await button(page, "Anna Lind").click(); await visible(page.getByText("Demo Tester", { exact: true }).first());
        await openListing(); assert.equal(await button(page, "Choose payment").count(), 0);
      });
      await step("single date quote, visible note, refund choice and reviewed submit", async () => {
        await button(page, "Sun, 29 Nov 2026").click(); await button(page, "Choose payment").click();
        await page.getByLabel("Message to the owner, optional, 1000 characters maximum", { exact: true }).fill("MOBILE-01 fictional hiking note");
        await swish(); await page.getByRole("radio", { name: /Return the funding to my demo wallet/ }).click();
        await button(page, "Review payment").click(); await button(page, "Pay with Swish · 200.00 SEK").click();
        await phonePage("success"); await visible(page.getByText("✓ Test payment verified", { exact: true }), 15000); await visible(page.getByText("Not booked until the owner approves.", { exact: true }));
        assert.equal(posts().length, 1); assert.equal(posts()[0].body.note, "MOBILE-01 fictional hiking note"); assert.equal(posts()[0].body.refundPreference, "wallet"); assert.equal(posts()[0].body.expectedTotalOre, 20000);
        assert.ok(api.log.some(e => e.method === "GET" && e.path === `/v1/bookings/${api.state.bookings[0].id}`), "receipt requires authoritative GET");
        await page.screenshot({ path: path.join(OUT, `${scheme}-verified-receipt.png`) });
      });
      await step("closing funded receipt permits a new date and fresh UUID; UNKNOWN is not paid", async () => {
        await button(page, "Close · choose new dates").click(); assert.equal(await button(page, "Choose payment").count(), 0);
        await button(page, "Mon, 30 Nov 2026").click(); await button(page, "Choose payment").click(); await swish(); await button(page, "Review payment").click(); api.state.failNextBooking = true;
        await button(page, "Pay with Swish · 200.00 SEK").click(); await visible(button(page, "Retry exact saved request"));
        assert.equal(posts().length, 2); assert.notEqual(posts()[0].body.requestId, posts()[1].body.requestId); assert.equal(await page.getByText("✓ Test payment verified", { exact: true }).count(), 0);
        await page.screenshot({ path: path.join(OUT, `${scheme}-unknown.png`) });
      });
      await step("restart restores frozen payload and retry uses exact UUID/details", async () => {
        const payload = JSON.stringify(posts()[1].body); await page.reload({ waitUntil: "load" }); await openListing(); await button(page, "Recover saved payment").click();
        assert.equal(posts().length, 2, "reload must not POST automatically"); await button(page, "Retry exact saved request").click(); await phonePage("success"); await visible(page.getByText("✓ Test payment verified", { exact: true }), 15000);
        assert.equal(posts().length, 3); assert.equal(JSON.stringify(posts()[2].body), payload);
      });
      await step("request editor reviews fresh quote and preserves draft on price409", async () => {
        await button(page, "View request details").click(); await button(page, "Edit request").click();
        await visible(button(page, "Review replacement")); await button(page, "Review replacement").click();
        await page.getByLabel("Message to the owner, optional, 1000 characters maximum", { exact: true }).fill("MOBILE-01 revised fictional note");
        await swish(); await button(page, "Review fresh replacement quote").click(); await button(page, "Replace and pay with Swish · 200.00 SEK").click();
        await visible(page.getByText(/Your draft is kept\. Review a fresh quote/).first());
        assert.equal(replacements.length, scheme === "light" ? 1 : 2); assert.equal(replacements.at(-1).expectedTotalOre, 20000); assert.equal(replacements.at(-1).request.note, "MOBILE-01 revised fictional note");
        assert.equal(api.state.bookings.at(-1).status, "pending_approval", "rejected replacement never cancels original");
        assert.equal(await page.getByLabel("Message to the owner, optional, 1000 characters maximum", { exact: true }).inputValue(), "MOBILE-01 revised fictional note");
        await page.screenshot({ path: path.join(OUT, `${scheme}-replacement-conflict.png`) });
      });
      await context.close();
    }
    assert.deepEqual(errors, [], "no runtime page errors"); assert.deepEqual(api.violations, []); assert.deepEqual(api.schemaFailures, []);
  } finally {
    if (browser) await browser.close(); await new Promise(ok => ui.close(ok)); await api.stop();
    fs.writeFileSync(path.join(OUT, "report.json"), JSON.stringify({ generatedAt: new Date().toISOString(), note: "Actual RNWeb 390px UI; loopback in-memory providers only. Not native-device validation.", results, errors, externalBlocked: blocked, violations: api.violations, schemaFailures: api.schemaFailures }, null, 2));
    console.log(`PASS ${results.filter(x => x.status === "PASS").length} FAIL ${results.filter(x => x.status === "FAIL").length}; report ${path.join(OUT, "report.json")}`);
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
