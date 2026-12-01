/* Isolated browser fixtures only. No production API, provider or shared database.
 * npm run build -w @demo/contracts && npm run build -w @demo/web
 * PLAYWRIGHT_MODULE=/path/to/playwright-core CHROME_PATH=/path/to/Chrome node apps/web/qa/checkout-login-gate.cjs
 * Own loopback web/API ports: 5470/5471 (override QA_PORT/QA_API_PORT).
 */
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright-core');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { availabilitySchema } = require('@demo/contracts');
const port = Number(process.env.QA_PORT || 5470), apiPort = Number(process.env.QA_API_PORT || 5471);
const base = `http://127.0.0.1:${port}`;
const out = path.resolve(process.env.QA_OUTPUT || 'apps/web/qa/output/login-gate');
const anna = { id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', name: 'Anna Lind', email: 'anna@demo.example' };
const owner = { id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', name: 'Fictional Owner', email: 'owner@demo.example' };
const erik = { id: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee', name: 'Erik', email: 'erik@demo.example' };
const listing = { id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd', title: 'Login gate fixture', description: 'Fictional isolated login checkout.', category: 'tools', city: 'Stockholm', dailyPriceSek: 270, owner };
const routePath = `/listings/${listing.id}`;
const publicKey = `demo-checkout:${listing.id}:public`, resumeKey = `demo-checkout-login:${listing.id}`;
const frozen = { selection: { startDate: '2026-11-28', endDate: '2026-11-28' }, userId: anna.id, bookingId: null, request: { listingId: listing.id, startDate: '2026-11-28', endDate: '2026-11-28', requestId: '12345678-1234-4234-8234-123456789abc', useBalance: false, paymentFlow: 'qr' } };
const results = [];
const fixtureApi = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://fixture');
  const reply = data => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(data)); };
  if (req.method === 'GET') {
    if (url.pathname === `/v1/listings/${listing.id}`) return reply(listing);
    if (url.pathname === '/v1/categories') return reply({ items: [{ slug: 'tools', name: 'Tools' }] });
    if (url.pathname === '/v1/catalogue') return reply({ items: [listing], total: 1, nextOffset: null, cities: ['Stockholm'], nextAvailable: {}, ranking: { source: 'none', completedRentals: 0 } });
  }
  res.writeHead(503, { 'Content-Type': 'application/json' }); res.end('{"error":{"code":"fixture","message":"Live API blocked"}}');
});
(async () => {
  fs.mkdirSync(out, { recursive: true });
  await new Promise(resolve => fixtureApi.listen(apiPort, '127.0.0.1', resolve));
  const log = fs.openSync(path.join(out, 'next.log'), 'w');
  const web = spawn(process.execPath, [path.resolve('node_modules/next/dist/bin/next'), 'start', '--hostname', '127.0.0.1', '--port', String(port)], { cwd: path.resolve('apps/web'), env: { ...process.env, API_BASE_URL: `http://127.0.0.1:${apiPort}` }, stdio: ['ignore', log, log] });
  let browser;
  try {
    for (let i = 0; ; i++) { try { const r = await fetch(base + routePath); if (r.ok) break; } catch {} if (i > 100) throw Error('Local web did not start'); await new Promise(r => setTimeout(r, 100)); }
    browser = await chromium.launch({ executablePath: process.env.CHROME_PATH, headless: true });
    async function fixture(width = 1280) {
      const context = await browser.newContext({ viewport: { width, height: 1000 }, isMobile: width < 600, hasTouch: width < 600, reducedMotion: 'reduce', serviceWorkers: 'block' });
      const page = await context.newPage(); page.setDefaultTimeout(7000);
      const state = { user: null, loginUser: anna, posts: [], today: '2026-11-27', sessionDelay: 0, sessionError: false, sessions: 0 };
      await context.route('**/api/**', async route => {
        const req = route.request(), endpoint = new URL(req.url()).pathname.replace('/api/market', '');
        const reply = (data, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(data) });
        if (endpoint === '/auth/session') { state.sessions++; if (state.sessionDelay) await new Promise(r => setTimeout(r, state.sessionDelay)); return state.sessionError ? reply({ error: { code: 'unavailable', message: 'Fixture session unavailable' } }, 503) : reply({ user: state.user }); }
        if (endpoint === '/auth/login' && req.method() === 'POST') { state.user = state.loginUser; return reply({ user: state.user }); }
        if (endpoint.endsWith('/availability')) return reply(availabilitySchema.parse({ listingId: listing.id, owner, blocked: [], today: state.today, maxDate: '2027-02-27', checkoutAvailable: true, checkoutMaxTotalSek: 1000 }));
        if (endpoint === '/bookings' && req.method() === 'GET') return reply({ items: [] });
        if (endpoint === '/wallet') return reply({ balanceOre: 50000, entries: [], payouts: [], payoutAvailable: false, maxPayoutOre: 100000 });
        if (!['GET', 'HEAD'].includes(req.method())) { state.posts.push({ endpoint, body: req.postDataJSON(), user: req.headers()['x-demo-expected-user'] }); return reply({ error: { code: 'fixture_rejection', message: 'Explicit Pay captured; no real booking' } }, 422); }
        return reply({ items: [] });
      });
      const dialog = page.getByRole('dialog');
      const methods = () => page.getByRole('group', { name: 'Payment method' });
      const day = () => page.getByRole('button', { name: /^Fri, 27 Nov 2026,/ }).filter({ visible: true });
      const storage = key => page.evaluate(key => sessionStorage.getItem(key), key);
      const gate = async (mobileDateStep = false, rangeEnd = false) => {
        await page.goto(base + routePath, { waitUntil: 'networkidle' });
        if (mobileDateStep) await page.locator('.hd-mbar').getByRole('button').click();
        await day().click(); if (rangeEnd) await page.getByRole('button', { name: /^Sat, 28 Nov 2026,/ }).filter({ visible: true }).click(); else await day().click();
        if (mobileDateStep) await dialog.getByRole('button', { name: 'Request to rent', exact: true }).click();
        else if (width < 600) await page.locator('.hd-mbar').getByRole('button').click();
        else await page.getByRole('complementary', { name: 'Booking' }).getByRole('button', { name: 'Request to rent', exact: true }).click();
        await dialog.getByRole('heading', { name: 'Log in to request', exact: true }).waitFor();
        assert.equal(await methods().count(), 0); assert.equal(await dialog.locator('[data-payment-submit]').count(), 0); assert.equal(state.posts.length, 0);
      };
      const loginPage = async () => {
        const link = dialog.getByRole('link', { name: 'Log in to continue', exact: true });
        const next = new URL(await link.getAttribute('href'), base).searchParams.get('next'); assert.equal(new URL(next, base).pathname, routePath);
        await link.click(); await page.getByRole('heading', { name: 'Sign in', exact: true }).waitFor();
        const marker = JSON.parse(await storage(resumeKey)); assert.deepEqual(marker.selection, JSON.parse(await storage(publicKey)).selection);
        assert.deepEqual(Object.keys(marker).sort(), ['createdAt', 'listingId', 'selection', 'token']);
      };
      const login = async () => { await page.getByRole('button', { name: /Anna Lind/ }).click(); await page.waitForURL(url => url.pathname === routePath); };
      return { context, page, state, dialog, methods, storage, gate, loginPage, login };
    }
    const test = async (name, fn) => { try { await fn(); results.push({ name, status: 'PASS' }); } catch (e) { results.push({ name, status: 'FAIL', error: e.stack }); } console.log(JSON.stringify(results.at(-1))); fs.writeFileSync(path.join(out, 'results.json'), JSON.stringify(results, null, 2)); };
    for (const width of [390, 1280]) {
      for (const dateStep of (width === 390 ? [false, true] : [false])) await test(`${width} guest ${dateStep ? 'date-step' : 'request button'} gates every payment and closes without mutation`, async () => {
        const f = await fixture(width); try {
          await f.gate(dateStep); assert.equal(await f.storage(resumeKey), null, 'Opening a gate alone does not arm a continuation');
          await f.page.screenshot({ path: path.join(out, `${width}-${dateStep ? 'date-step' : 'request'}-gate.png`), fullPage: true });
          await f.dialog.getByRole('button', { name: 'Close', exact: true }).click(); await f.dialog.waitFor({ state: 'hidden' }); assert.equal(f.state.posts.length, 0);
        } finally { await f.context.close(); }
      });
      await test(`${width} existing login returns same listing/dates, reset choice, explicit Pay only; reload never reopens`, async () => {
        const f = await fixture(width); try {
          await f.gate(); await f.loginPage(); await f.login();
          await f.dialog.getByRole('heading', { name: 'Choose payment', exact: true }).waitFor(); await f.methods().waitFor();
          assert.match(await f.dialog.innerText(), /27 Nov/); assert.equal(await f.storage(resumeKey), null); assert.equal(await f.storage(publicKey), null);
          assert(!f.page.url().includes('checkoutResume')); assert.equal(f.state.posts.length, 0); assert.equal(await f.dialog.locator('[aria-pressed="true"]').count(), 0);
          assert.equal(await f.dialog.locator('textarea[name="note"]').inputValue(), '');
          await f.page.screenshot({ path: path.join(out, `${width}-authenticated-resume.png`), fullPage: true });
          await f.methods().getByRole('button', { name: 'Swish', exact: true }).click();
          const digits = f.dialog.getByLabel('Demo mobile number', { exact: true }); if (await digits.isVisible()) await digits.fill('0701234567');
          const pay = f.dialog.locator('[data-payment-submit]'); await pay.click(); await f.dialog.getByText('Explicit Pay captured; no real booking', { exact: true }).waitFor();
          assert.equal(f.state.posts.length, 1); assert.equal(f.state.posts[0].endpoint, '/bookings'); assert.equal(f.state.posts[0].user, anna.id);
          assert.equal(f.state.posts[0].body.startDate, '2026-11-27'); assert.equal(f.state.posts[0].body.endDate, '2026-11-27'); assert(!JSON.stringify(f.state.posts[0]).includes('0701234567'));
          await f.page.reload({ waitUntil: 'networkidle' }); assert.equal(await f.dialog.isVisible(), false); assert.equal(f.state.posts.length, 1);
        } finally { await f.context.close(); }
      });
    }
    await test('multi-day selection survives login and revisiting the spent return URL never reopens', async () => {
      const f = await fixture(); try {
        await f.gate(false, true); await f.loginPage(); const target = new URL(f.page.url()).searchParams.get('next'); await f.login();
        await f.dialog.getByRole('heading', { name: 'Choose payment', exact: true }).waitFor();
        assert.match(await f.dialog.innerText(), /27 Nov.*28 Nov.*2 days/);
        assert.deepEqual(JSON.parse(await f.storage(`demo-checkout:${listing.id}:${anna.id}`)).selection, { startDate: '2026-11-27', endDate: '2026-11-28' });
        assert.equal(f.state.posts.length, 0);
        await f.page.goto(base + target, { waitUntil: 'networkidle' }); assert.equal(await f.dialog.isVisible(), false); assert.equal(f.state.posts.length, 0);
      } finally { await f.context.close(); }
    });
    await test('cancel login and return as guest never exposes methods or submits', async () => {
      const f = await fixture(); try { await f.gate(); await f.loginPage(); await f.page.goBack({ waitUntil: 'networkidle' }); assert.equal(await f.dialog.isVisible(), false); assert.equal(await f.methods().count(), 0); assert.equal(f.state.posts.length, 0); } finally { await f.context.close(); }
    });
    await test('owner login consumes return without opening payment; original renter data stays untouched', async () => {
      const f = await fixture(); try {
        await f.gate(); await f.page.evaluate(({ k, v }) => sessionStorage.setItem(k, JSON.stringify(v)), { k: `demo-checkout:${listing.id}:${anna.id}`, v: frozen });
        await f.loginPage(); f.state.loginUser = owner; await f.login(); await f.page.getByRole('button', { name: 'You can’t rent your own listing', exact: true }).waitFor();
        assert.equal(await f.methods().count(), 0); assert.equal(await f.dialog.isVisible(), false); assert.equal(await f.storage(resumeKey), null); assert.deepEqual(JSON.parse(await f.storage(`demo-checkout:${listing.id}:${anna.id}`)), frozen); assert.equal(f.state.posts.length, 0);
      } finally { await f.context.close(); }
    });
    for (const wrong of [false, true]) await test(`${wrong ? 'different-account' : 'same-account'} frozen unknown recovery wins over dates-only return`, async () => {
      const f = await fixture(); try {
        await f.gate(); await f.loginPage(); f.state.loginUser = wrong ? erik : anna;
        const key = `demo-checkout:${listing.id}:${f.state.loginUser.id}`;
        await f.page.evaluate(({ k, v }) => sessionStorage.setItem(k, JSON.stringify(v)), { k: key, v: frozen });
        await f.login(); await f.page.getByRole('button', { name: 'Recover saved request', exact: true }).waitFor();
        assert.equal(await f.dialog.isVisible(), false); assert.equal(await f.storage(resumeKey), null); assert.deepEqual(JSON.parse(await f.storage(key)), frozen); assert.equal(f.state.posts.length, 0);
        await f.page.getByRole('button', { name: 'Recover saved request', exact: true }).click();
        if (wrong) { await f.dialog.getByRole('link', { name: 'Sign in to the original renter account', exact: true }).waitFor(); assert.equal(await f.methods().count(), 0); }
        else assert.match(await f.dialog.innerText(), /uncertain|saved|checking|Retry/i);
        assert.equal(f.state.posts.length, 0);
      } finally { await f.context.close(); }
    });
    await test('expired dates refresh into review, not payment selection', async () => {
      const f = await fixture(); try { await f.gate(); await f.loginPage(); f.state.today = '2026-11-28'; await f.login(); await f.dialog.getByRole('heading', { name: 'Choose dates', exact: true }).waitFor(); assert.match(await f.dialog.innerText(), /fresh review|past/); assert.equal(await f.methods().count(), 0); assert.equal(f.state.posts.length, 0); } finally { await f.context.close(); }
    });
    await test('slow validated session keeps return marker and methods hidden until session settles', async () => {
      const f = await fixture(); try {
        await f.gate(); await f.loginPage(); f.state.user = anna; f.state.sessionDelay = 1400;
        const target = new URL(f.page.url()).searchParams.get('next'); await f.page.goto(base + target, { waitUntil: 'domcontentloaded' });
        await f.page.waitForResponse(r => r.url().endsWith('/availability'));
        assert.equal(await f.methods().count(), 0); assert(await f.storage(resumeKey)); assert.equal(f.state.posts.length, 0);
        await f.dialog.getByRole('heading', { name: 'Choose payment', exact: true }).waitFor(); assert.equal(await f.storage(resumeKey), null); assert.equal(f.state.posts.length, 0);
      } finally { await f.context.close(); }
    });
    await test('session error does not consume login continuation or show payment methods', async () => {
      const f = await fixture(); try {
        await f.gate(); await f.loginPage(); f.state.sessionError = true;
        const target = new URL(f.page.url()).searchParams.get('next'); await f.page.goto(base + target, { waitUntil: 'networkidle' });
        assert.equal(await f.methods().count(), 0); assert(await f.storage(resumeKey)); assert.equal(await f.dialog.isVisible(), false); assert.equal(f.state.posts.length, 0);
      } finally { await f.context.close(); }
    });
  } finally { if (browser) await browser.close(); web.kill('SIGTERM'); fixtureApi.close(); fs.closeSync(log); }
  assert(results.every(r => r.status === 'PASS'), JSON.stringify(results.filter(r => r.status !== 'PASS')));
})().catch(e => { console.error(e); process.exitCode = 1; });
