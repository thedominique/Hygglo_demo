"use strict";
// QR checkout: actual React-Native-Web UI (390px) against loopback in-memory fixtures only.
// Supplemental UI verification, NOT an iOS/Android device test, and no provider/live call.
// node apps/mobile/qa/qr-checkout-flow.cjs [--no-build]   (ports 4964 UI, 4965 API; macOS swift decodes the QR)
const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { createMockApi } = require("./mock-api.cjs");
const UI_PORT = 4964, API_PORT = 4965;
const ROOT = path.resolve(__dirname, "../../..");
const OUT = path.resolve(__dirname, "../dist/qr-checkout-qa");
const DIST = path.join(OUT, "export");
const ORIGIN = `http://127.0.0.1:${UI_PORT}`, API = `http://127.0.0.1:${API_PORT}`;
const PW = process.env.PLAYWRIGHT_CORE || "/tmp/dominique-qa.oA3SuV/node_modules/playwright-core";
const CHROME = process.env.CHROME || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const PHONE = "0701234567";
const results = [], errors = [], blocked = [];
const button = (page, name) => page.getByRole("button", { name, exact: true }).first();
const visible = (locator, timeout = 8000) => locator.waitFor({ state: "visible", timeout });
const decode = (file) => { const r = spawnSync("swift", [path.join(__dirname, "decode-qr.swift"), file], { encoding: "utf8", timeout: 60000 }); return r.status === 0 ? r.stdout.trim() : null; };

async function main() {
  fs.mkdirSync(OUT, { recursive: true });
  if (!process.argv.includes("--no-build")) {
    const r = spawnSync(path.join(ROOT, "node_modules/.bin/expo"), ["export", "--platform", "web", "--output-dir", DIST], { cwd: path.join(ROOT, "apps/mobile"), env: { ...process.env, EXPO_PUBLIC_API_BASE_URL: API, EXPO_PUBLIC_WEB_BASE_URL: API, CI: "1", EXPO_NO_TELEMETRY: "1" }, encoding: "utf8", timeout: 180000 });
    fs.writeFileSync(path.join(OUT, "build.log"), `${r.stdout || ""}\n${r.stderr || ""}`);
    assert.equal(r.status, 0, "own Expo web export must succeed; inspect build.log");
  }
  const api = createMockApi({ port: API_PORT, origins: [ORIGIN, API] });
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
    api.reset(); const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const popups = [];
    context.on("page", p => popups.push(p));
    await context.route("**/*", async route => {
      const url = new URL(route.request().url());
      if (![ORIGIN, API].includes(url.origin)) { blocked.push(route.request().url()); return route.abort(); }
      return route.continue();
    });
    const page = await context.newPage(); page.setDefaultTimeout(8000);
    page.on("pageerror", e => errors.push(String(e)));
    const step = async (name, action) => {
      try { await action(); results.push({ step: name, status: "PASS" }); }
      catch (error) { results.push({ step: name, status: "FAIL", error: String(error) }); await page.screenshot({ path: path.join(OUT, "failure.png") }); fs.writeFileSync(path.join(OUT, "failure.txt"), await page.locator("body").innerText()); throw error; }
    };
    const radio = (name) => page.getByRole("radio", { name, exact: false }).first();
    const posts = (re) => api.log.filter(e => e.method === "POST" && re.test(e.path));
    const openListing = async () => { await page.getByRole("tab", { name: "Rent", exact: true }).click(); await page.getByRole("button", { name: /^Two-person tent\./ }).first().click(); await visible(page.getByText("Choose dates", { exact: true })); };
    const closeReceipt = async () => { await button(page, "Close · choose new dates").click(); };
    const storageDump = () => page.evaluate(() => JSON.stringify(Object.entries(localStorage)));
    const phoneField = () => page.getByLabel("Swish test number, digits only", { exact: true });
    const chooseSwish = async () => { await radio(/^Swish/).click(); await phoneField().fill(PHONE); await button(page, "Review payment").click(); };
    const openSimulator = async () => { const n = popups.length; await button(page, "Open payment simulator").click(); for (let i = 0; i < 50 && popups.length === n; i++) await page.waitForTimeout(100); const pay = popups.at(-1); assert.ok(pay && popups.length > n, "simulator opened"); await pay.waitForLoadState("load"); return pay; };
    await page.goto(ORIGIN, { waitUntil: "load" });

    await step("sign in; zero wallet offers Swish only and no outcome selector", async () => {
      api.state.walletOre = 0;
      await page.getByRole("tab", { name: "Account", exact: true }).click(); await button(page, "Sign in").click(); await button(page, "Anna Lind").click(); await visible(page.getByText("Demo Tester", { exact: true }).first());
      await openListing(); await button(page, "Sun, 29 Nov 2026").click(); await button(page, "Choose payment").click();
      await visible(radio(/^Swish/));
      assert.equal(await page.getByRole("radio", { name: /^Wallet/ }).count(), 0, "no wallet at zero balance");
      const text = await page.locator("body").innerText();
      assert.doesNotMatch(text, /Successful test payment|Unsuccessful test payment|Test outcome/i, "outcome selector removed");
      assert.equal(await button(page, "Review payment").isDisabled(), true, "method required");
    });
    await step("phone field is numeric, validates format, and Pay stays disabled until valid", async () => {
      await radio(/^Swish/).click();
      await phoneField().fill("07-12a"); assert.equal(await phoneField().inputValue(), "0712");
      await visible(page.getByText("Use 07 and 8 digits, or 467 and 8 digits.", { exact: true }));
      assert.equal(await phoneField().getAttribute("inputmode"), "numeric");
      await button(page, "Review payment").click();
      assert.equal(await button(page, "Pay with Swish · 200.00 SEK").isDisabled(), true);
      await phoneField().fill("4670123456"); assert.equal(await button(page, "Pay with Swish · 200.00 SEK").isDisabled(), true);
      await phoneField().fill("46701234567"); assert.equal(await button(page, "Pay with Swish · 200.00 SEK").isDisabled(), false);
      await phoneField().fill(PHONE);
    });
    let firstUrl;
    await step("Pay creates a pending QR gate and a genuine scannable /pay#token link; nothing paid yet", async () => {
      // Delayed auto-mint right after Pay: the booking GET changes the hook's status signature (data revision bump)
      // while the mint is in flight; the QR must still appear (only an auth-epoch change may discard it).
      api.state.mintDelayMs = 2500;
      await button(page, "Pay with Swish · 200.00 SEK").click();
      await visible(page.getByText("Creating payment link…", { exact: true }));
      await visible(button(page, "Open payment simulator")); api.state.mintDelayMs = 0;
      const body = posts(/^\/v1\/bookings$/)[0].body;
      assert.equal(body.paymentFlow, "qr"); assert.equal(body.paymentScenario, undefined); assert.equal(body.useBalance, false);
      assert.equal(posts(/payment-challenge$/).length, 1);
      const [token] = [...api.state.challenges.keys()];
      firstUrl = `${API}/pay#token=${token}`;
      assert.equal(await page.getByText("✓ Test payment verified", { exact: true }).count(), 0);
      const qrFile = path.join(OUT, "qr.png"); await page.getByTestId("payment-qr").screenshot({ path: qrFile });
      assert.equal(decode(qrFile), firstUrl, "on-screen QR decodes to the exact payment-page URL");
      const box = await page.getByTestId("payment-qr").boundingBox(); assert.ok(box.width >= 200, `QR large enough (${box.width}px)`);
      const logged = JSON.stringify(api.log) + await storageDump();
      assert.ok(!logged.includes(PHONE) && !logged.includes("46701234567"), "test phone number never sent or persisted");
      assert.ok(!(await storageDump()).includes(token), "capability token not persisted");
      assert.ok(api.log.every(e => !e.path.includes(token)), "token never in a path or query");
      await page.screenshot({ path: path.join(OUT, "qr-gate.png") });
    });
    await step("reload keeps the gate unpaid, never auto-mints, and an explicit tap re-mints", async () => {
      const mints = posts(/payment-challenge$/).length;
      await page.reload({ waitUntil: "load" }); await openListing(); await button(page, /*legacy recovery entry*/ "Recover saved payment").click();
      await visible(button(page, "Get payment link")); await page.waitForTimeout(500);
      assert.equal(posts(/payment-challenge$/).length, mints, "mount only reads");
      assert.equal(posts(/^\/v1\/bookings$/).length, 1, "no new booking on reload");
      api.state.mintDelayMs = 2500;
      await button(page, "Get payment link").click(); await visible(page.getByText("Creating payment link…", { exact: true }));
      await visible(button(page, "Open payment simulator"), 8000); api.state.mintDelayMs = 0;
      assert.equal(posts(/payment-challenge$/).length, mints + 1);
    });
    const relogin = async () => {
      await page.getByRole("button", { name: /^Close/ }).first().click();
      await page.getByRole("tab", { name: "Account", exact: true }).click(); await button(page, "Sign out").click();
      await visible(page.getByText("Find something to borrow, in a city near you.", { exact: true }));
      await page.getByRole("tab", { name: "Account", exact: true }).click(); await visible(button(page, "Sign in")); await button(page, "Sign in").click(); await button(page, "Anna Lind").click(); await visible(page.getByText("Demo Tester", { exact: true }).first());
      await openListing(); await button(page, "Recover saved payment").click();
    };
    await step("same-account relogin drops the old-session QR; a late mint answer after relogin is discarded", async () => {
      await visible(button(page, "Open payment simulator"));
      await relogin();
      await visible(button(page, "Get payment link")); assert.equal(await button(page, "Open payment simulator").count(), 0, "old-session token not reused");
      api.state.mintDelayMs = 3000; const mints = posts(/payment-challenge$/).length;
      await button(page, "Get payment link").click(); await visible(page.getByText("Creating payment link…", { exact: true }));
      await relogin(); await page.waitForTimeout(4000); api.state.mintDelayMs = 0;
      assert.equal(posts(/payment-challenge$/).length, mints + 1, "the slow mint did reach the server");
      assert.equal(await button(page, "Open payment simulator").count(), 0, "late answer from the previous login is discarded");
      await button(page, "Get payment link").click(); await visible(button(page, "Open payment simulator"));
    });
    await step("phone page success → app polls server → verified receipt", async () => {
      api.state.settleDelayMs = 3000;
      const pay = await openSimulator(); assert.match(pay.url(), /\/pay#token=[0-9a-f]{64}$/);
      await visible(pay.getByText(/waiting 200\.00 SEK/));
      await pay.getByRole("button", { name: "Successful test payment", exact: true }).click(); await visible(pay.getByText(/processing/));
      await page.waitForTimeout(1500);
      assert.equal(await page.getByText("✓ Test payment verified", { exact: true }).count(), 0, "processing is not paid");
      await visible(page.getByText("✓ Test payment verified", { exact: true }), 15000);
      await pay.close(); api.state.settleDelayMs = 0;
      await page.screenshot({ path: path.join(OUT, "qr-success.png") });
    });
    await step("phone page error → failed, never a receipt", async () => {
      await closeReceipt(); await button(page, "Mon, 30 Nov 2026").click(); await button(page, "Choose payment").click(); await chooseSwish();
      await button(page, "Pay with Swish · 200.00 SEK").click(); const pay = await openSimulator();
      await pay.getByRole("button", { name: "Unsuccessful test payment", exact: true }).click(); await pay.close();
      await visible(page.getByText(/The test payment failed/).first(), 15000);
      assert.equal(await page.getByText("✓ Test payment verified", { exact: true }).count(), 0);
      await page.screenshot({ path: path.join(OUT, "qr-failed.png") });
    });
    await step("mint failure shows recoverable error, then server chosen state is respected (409, no re-mint)", async () => {
      const ids = api.state.bookings.length;
      await page.reload({ waitUntil: "load" }); await openListing();
      await button(page, "Close receipt · choose new dates").click(); // saved failed attempt survives reload as a closable receipt
      await button(page, "Next month").click(); await button(page, "Tue, 1 Dec 2026").click(); await button(page, "Choose payment").click(); await chooseSwish();
      api.state.failNextMint = true; await button(page, "Pay with Swish · 200.00 SEK").click();
      await visible(page.getByText(/Could not create a payment link\. Nothing was paid here/));
      assert.equal(api.state.bookings.length, ids + 1);
      const bk = api.state.bookings.at(-1); bk.paymentChoice = "success"; bk.paymentStatus = "pending";
      await button(page, "Get payment link").click().catch(() => undefined);
      await visible(page.getByText(/Waiting for payment confirmation|Status is read from the server|unresolved/).first());
      await page.waitForTimeout(5000);
      assert.equal(await button(page, "Open payment simulator").count(), 0, "chosen gate never shows a link");
      bk.status = "pending_approval"; bk.paymentStatus = "paid";
      await visible(page.getByText("✓ Test payment verified", { exact: true }), 15000);
    });
    await step("wallet below total is shown disabled with reason; covering wallet pays immediately without QR", async () => {
      api.state.walletOre = 5000;
      await closeReceipt(); await page.reload({ waitUntil: "load" }); await openListing();
      await button(page, "Next month").click(); await button(page, "Wed, 2 Dec 2026").click(); await button(page, "Choose payment").click();
      await visible(page.getByRole("radio", { name: /^Wallet/ }));
      assert.equal(await page.getByRole("radio", { name: /^Wallet/ }).isDisabled(), true);
      await visible(page.getByText("Wallet 50.00 SEK cannot cover the full 200.00 SEK. Pay with Swish.", { exact: true }));
      await page.getByRole("button", { name: /^Close/ }).first().click().catch(() => undefined);
      api.state.walletOre = 30000; await page.reload({ waitUntil: "load" }); await openListing();
      await visible(button(page, "Choose payment")); await button(page, "Choose payment").click(); // reload restored the saved Wed 2 Dec draft
      const mints = posts(/payment-challenge$/).length;
      await radio(/^Wallet/).click(); assert.equal(await phoneField().count(), 0, "no phone field for wallet");
      await button(page, "Review payment").click(); await button(page, "Pay with wallet · 200.00 SEK").click();
      await visible(page.getByText("✓ Test payment verified", { exact: true }));
      const body = posts(/^\/v1\/bookings$/).at(-1).body;
      assert.equal(body.useBalance, true); assert.equal(body.expectedWalletAppliedOre, 20000); assert.equal(body.paymentFlow, undefined);
      assert.equal(posts(/payment-challenge$/).length, mints);
    });
    await step("replacement goes through the same QR gate", async () => {
      api.state.walletOre = 0;
      await button(page, "View request details").click(); await button(page, "Edit request").click();
      await visible(button(page, "Review replacement")); await button(page, "Review replacement").click();
      await radio(/^Swish/).click(); await phoneField().fill(PHONE); await button(page, "Review fresh replacement quote").click();
      await button(page, "Replace and pay with Swish · 200.00 SEK").click();
      await visible(button(page, "Open payment simulator"));
      const rep = posts(/\/replace$/).at(-1).body; assert.equal(rep.request.paymentFlow, "qr"); assert.equal(rep.request.paymentScenario, undefined);
      assert.equal(api.state.bookings.at(-1).replacesBookingId !== undefined, true);
      const pay = await openSimulator(); await pay.getByRole("button", { name: "Successful test payment", exact: true }).click(); await pay.close();
      await visible(page.getByText("✓ Test payment verified", { exact: true }), 15000);
    });
    await context.close();
    assert.deepEqual(errors, [], "no runtime page errors"); assert.deepEqual(api.violations, []); assert.deepEqual(api.schemaFailures, []);
  } finally {
    if (browser) await browser.close(); await new Promise(ok => ui.close(ok)); await api.stop();
    fs.writeFileSync(path.join(OUT, "report.json"), JSON.stringify({ generatedAt: new Date().toISOString(), note: "Actual RNWeb 390px UI; loopback in-memory providers only. Not native-device validation.", results, errors, externalBlocked: blocked, violations: api.violations, schemaFailures: api.schemaFailures }, null, 2));
    console.log(`PASS ${results.filter(x => x.status === "PASS").length} FAIL ${results.filter(x => x.status === "FAIL").length}; report ${path.join(OUT, "report.json")}`);
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
