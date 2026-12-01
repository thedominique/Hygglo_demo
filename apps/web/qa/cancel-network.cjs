/* Focused cancellation network regression. Build web --webpack first.
 * All mutations mocked; fail-closed loopback API. No provider/live bookings/AI.
 * PLAYWRIGHT_MODULE=/path/to/playwright-core CHROME_PATH=/path/to/chrome node apps/web/qa/cancel-network.cjs
 */
const assert = require('node:assert/strict');
const http = require('node:http');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright-core');
const root = path.resolve(__dirname, '../../..');
const base = `http://127.0.0.1:${process.env.QA_PORT || 5240}`;
const renter = { id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', name: 'Fixture Renter', email: 'renter@demo.example' };
const owner = { id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', name: 'Fixture Owner', email: 'owner@demo.example' };
const listingId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', bid = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const listing = { id: listingId, title: 'Fixture camera', description: 'Fictional cancellation test.', category: 'tools', city: 'Stockholm', dailyPriceSek: 270, owner };
let preview, browser, logs = ''; const violations = [], results = [];
const api = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://fixture'); const reply = value => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(value)); };
  if (req.method === 'GET') {
    if (url.pathname === '/v1/categories') return reply({ items: [{ slug: 'tools', name: 'Tools' }] });
    if (url.pathname === '/v1/listings') return reply({ items: [listing], total: 1 });
    if (url.pathname === `/v1/listings/${listingId}`) return reply(listing);
    if (url.pathname === '/v1/catalogue') return reply({ items: [listing], total: 1, nextOffset: null, cities: ['Stockholm'], nextAvailable: {}, ranking: { source: 'none', completedRentals: 0 } });
  }
  violations.push(`server ${req.method} ${url.pathname}`); res.writeHead(503); res.end('{}');
});
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function start() {
  await new Promise(resolve => api.listen(Number(process.env.QA_API_PORT || 5241), '127.0.0.1', resolve));
  preview = spawn(process.execPath, [path.join(root, 'node_modules/next/dist/bin/next'), 'start', '--hostname', '127.0.0.1', '--port', new URL(base).port], { cwd: path.join(root, 'apps/web'), env: { ...process.env, API_BASE_URL: `http://127.0.0.1:${api.address().port}`, NEXT_TELEMETRY_DISABLED: '1' }, stdio: ['ignore', 'pipe', 'pipe'] });
  preview.stdout.on('data', b => logs += b); preview.stderr.on('data', b => logs += b);
  for (let i = 0; i < 100; i++) { if (preview.exitCode !== null) throw new Error(logs); try { if (/Ready in/.test(logs) && (await fetch(base + '/healthz')).ok) return; } catch {} await sleep(100); }
  throw new Error('Preview failed: ' + logs);
}
function booking(body) {
  return { id: bid, listingId, listingTitle: listing.title, renter, owner, startDate: body.startDate, endDate: body.endDate, days: 1, dailyPriceSek: 270, totalPriceSek: 270, totalOre: 27000, walletAppliedOre: 0, swishAmountOre: 27000, walletReturnedOre: 0, fundingSource: 'swish', status: 'pending_payment', paymentStatus: 'pending', paymentFlow: 'qr', paymentChoice: null, environment: 'mss', payment: null, ownerCredited: false, note: null, approvedAt: null, holdExpiresAt: '2030-12-02T12:00:00.000Z', createdAt: '2030-12-01T12:00:00.000Z', financialPolicyVersion: 'original-source-v1', refundPreference: 'original' };
}
async function fixture(width, options = {}) {
  const context = await browser.newContext({ viewport: { width, height: 1000 }, screen: { width, height: 1000 }, isMobile: width < 640, hasTouch: width < 640, reducedMotion: 'reduce', serviceWorkers: 'block' });
  let current = null, cancelled = false, offline = false, posts = [], cancels = [], reads = 0; const errors = [];
  await context.route('**/*', async route => {
    const req = route.request(), url = new URL(req.url()), method = req.method();
    const reply = (value, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(value) });
    if (url.hostname === 'fonts.googleapis.com' || url.hostname === 'fonts.gstatic.com') return route.fulfill({ contentType: 'text/css', body: '' });
    if (url.origin !== base) { violations.push('external ' + url.origin); return route.abort(); }
    if (!url.pathname.startsWith('/api/')) return route.continue();
    const ep = url.pathname.replace('/api/market', '');
    if (offline) return route.abort('internetdisconnected');
    if (ep === '/auth/session') return reply({ user: renter });
    if (ep === '/wallet') return reply({ balanceOre: 0, entries: [], payouts: [], payoutAvailable: false, maxPayoutOre: 100000 });
    if (ep.endsWith('/availability')) return reply({ listingId, owner, blocked: [], today: '2030-12-01', maxDate: '2031-12-01', checkoutAvailable: true, checkoutMaxTotalSek: 1000, dailyPriceSek: 270 });
    if (ep === '/bookings' && method === 'POST') {
      const body = req.postDataJSON(); posts.push(body); assert.equal(req.headers()['x-demo-expected-user'], renter.id);
      if (posts.length > 1) assert.deepEqual(body, posts[0], 'recovery uses exactly the same request');
      if (options.createUnknown && posts.length === 1) return reply({ error: { code: 'request_uncertain', message: 'Fixture lost response' } }, 503);
      if (options.createHang && posts.length === 1) return; // no headers or response
      if (options.createDelay) await sleep(options.createDelay);
      current = booking(body); return reply(current, 201);
    }
    if (ep === '/bookings') return reply({ items: current ? [current] : [] });
    if (ep === `/bookings/${bid}`) {
      reads++;
      if (options.readHang && cancels.length) return;
      if (options.readFail && cancels.length) return route.abort();
      return reply(current);
    }
    if (ep === `/bookings/${bid}/cancel-payment`) {
      assert.equal(method, 'POST'); assert.equal(req.headers()['x-demo-expected-user'], renter.id); assert.deepEqual(req.postDataJSON(), {}); cancels.push(url.pathname);
      if (options.cancelHang && cancels.length === 1) return;
      if (options.cancelDelay) await sleep(options.cancelDelay);
      if (options.paidRace) { current.status = 'pending_approval'; current.paymentStatus = 'paid'; current.paymentChoice = 'success'; return reply({ error: { code: 'payment_completed', message: 'Already paid' } }, 409); }
      if (options.startedRace) { current.paymentStatus = 'unknown'; current.paymentChoice = 'success'; return reply({ error: { code: 'cancellation_unavailable', message: 'Already processing' } }, 409); }
      if (options.cancelFail && cancels.length === 1) return reply({ error: { code: 'cancel_unavailable', message: 'Cancellation service unavailable.' } }, 503);
      if (options.cancelNetwork && cancels.length === 1) { current.status = 'cancelled'; current.paymentStatus = 'not_paid'; return route.abort(); }
      current.status = 'cancelled'; current.paymentStatus = 'not_paid'; cancelled = true; return reply(current);
    }
    if (ep === `/bookings/${bid}/payment-challenge`) return reply({ token: 'a'.repeat(64), amountOre: 27000, expiresAt: new Date(Date.now() + 600000).toISOString(), status: cancelled ? 'expired' : 'waiting', scenario: null });
    if (url.pathname === '/api/currency') return reply({ error: { code: 'fixture', message: 'SEK fallback' } }, 503);
    if (ep === '/profile-location') return reply({ manualCity: null, deviceCity: null, city: null, source: 'none', confidence: 'none', evidenceCount: 0, mismatch: false, cities: ['Stockholm'] });
    if (method === 'GET') return reply({ items: [] });
    violations.push(`browser ${method} ${ep}`); return reply({ error: { code: 'fixture_blocked', message: 'No unmocked mutations' } }, 501);
  });
  const page = await context.newPage(); page.setDefaultTimeout(15000); page.on('pageerror', error => errors.push(error.message));
  const dialog = page.getByRole('dialog');
  const open = async () => {
    await page.goto(`${base}/listings/${listingId}`, { waitUntil: 'networkidle' });
    if (width < 1024) { await page.locator('.hd-mbar').getByRole('button').click(); await dialog.getByRole('button', { name: /^Sun, 1 Dec 2030,/ }).click(); await dialog.getByRole('button', { name: 'Request to rent', exact: true }).click(); }
    else { await page.getByRole('button', { name: /^Sun, 1 Dec 2030,/ }).filter({ visible: true }).click(); await page.getByRole('button', { name: 'Request to rent', exact: true }).filter({ visible: true }).click(); }
    await dialog.getByRole('button', { name: 'Swish', exact: true }).waitFor();
  };
  // Phone rule: coarse + hover:none + min(screen) <= 500 needs a number; otherwise the field is hidden and Pay enables on selection.
    const submit = async () => { await dialog.getByRole('button', { name: 'Swish', exact: true }).click(); const input = dialog.getByLabel('Demo mobile number', { exact: true }), pay = dialog.locator('[data-payment-submit]'); if (await page.evaluate(() => matchMedia('(pointer: coarse)').matches && matchMedia('(hover: none)').matches && Math.min(screen.width, screen.height) <= 500)) await input.fill('0701234567'); else { assert(await input.isHidden() || await input.count() === 0, 'non-phone hides Demo mobile number'); assert(await pay.isEnabled(), 'non-phone Swish Pay enables on selection'); } await pay.click(); };
  const warning = async () => { await dialog.getByRole('button', { name: 'Close', exact: true }).click(); await dialog.getByRole('alertdialog').waitFor(); };
  const cancel = () => dialog.getByRole('button', { name: 'Cancel and close', exact: true }).click();
  const saved = () => page.evaluate(() => JSON.stringify(sessionStorage));
  return { page, dialog, context, open, submit, warning, cancel, saved, state: () => current, counts: () => ({ posts, cancels, reads }), offline: value => { offline = value; }, cleanup: async () => { await context.close(); assert.deepEqual(errors, []); } };
}
(async () => {
  try {
    await start(); browser = await chromium.launch({ executablePath: process.env.CHROME_PATH, headless: true });
    for (const width of (process.env.QA_WIDTHS || '390,1280').split(',').map(Number)) {
      const run = async (name, options, check) => { if (process.env.QA_CASE && !new RegExp(process.env.QA_CASE).test(name)) return; const f = await fixture(width, options); try { await check(f); assert(await f.page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)); results.push(`${width}: ${name}`); console.log('PASS', results.at(-1)); } finally { await f.cleanup(); } };
      await run('draft closes without server mutation', {}, async f => { await f.open(); await f.warning(); await f.cancel(); await f.dialog.waitFor({ state: 'hidden' }); assert.equal(f.counts().posts.length, 0); assert.equal(f.counts().cancels.length, 0); });
      await run('delayed cancel immediate accessible progress double click and Keep waiting', { cancelDelay: 1200 }, async f => {
        await f.open(); await f.submit(); await f.dialog.locator('[data-payment-qr]').waitFor(); await f.warning();
        await f.dialog.getByRole('button', { name: 'Cancel and close', exact: true }).evaluate(button => { button.click(); button.click(); });
        await f.dialog.getByRole('status').filter({ hasText: /Checking cancellation/ }).waitFor();
        assert(await f.dialog.getByRole('button', { name: 'Checking cancellation…', exact: true }).isDisabled());
        assert(await f.dialog.getByRole('button', { name: 'Keep waiting', exact: true }).isEnabled());
        await f.dialog.getByRole('button', { name: 'Keep waiting', exact: true }).click(); assert(await f.dialog.isVisible());
        await f.dialog.waitFor({ state: 'hidden' }); assert.equal(f.counts().cancels.length, 1); assert.equal(f.state().status, 'cancelled');
      });
      await run('pending submission explains refusal without losing request', { createDelay: 1200 }, async f => {
        await f.open(); await f.submit(); await f.dialog.locator('[data-payment-state="submitting"]').waitFor(); const saved = await f.saved(); await f.warning(); await f.cancel();
        await f.dialog.getByText(/Still submitting your saved request/).waitFor(); assert.equal(await f.saved(), saved); assert.equal(f.counts().cancels.length, 0);
        await f.dialog.getByRole('button', { name: 'Keep waiting', exact: true }).click(); await f.dialog.locator('[data-payment-qr]').waitFor(); assert.equal(f.counts().posts.length, 1);
      });
      await run('hanging submission times out into same immutable recovery request', { createHang: true }, async f => {
        await f.open(); await f.submit(); await f.warning(); await f.cancel(); await f.dialog.getByText(/Still submitting/).waitFor();
        await f.dialog.getByRole('button', { name: 'Keep waiting', exact: true }).click(); await f.dialog.getByRole('button', { name: 'Retry the same request', exact: true }).waitFor();
        await f.dialog.getByRole('button', { name: 'Retry the same request', exact: true }).click(); await f.dialog.locator('[data-payment-qr]').waitFor(); assert.equal(f.counts().posts.length, 2); assert.equal(f.counts().cancels.length, 0);
      });
      await run('hanging cancel and recovery bounded then same booking retry', { cancelHang: true, readHang: true }, async f => {
        await f.open(); await f.submit(); await f.dialog.locator('[data-payment-qr]').waitFor(); const saved = await f.saved(); await f.warning(); const started = Date.now(); await f.cancel();
        await f.dialog.getByText(/Cancellation is not confirmed/).waitFor(); await f.dialog.getByRole('button', { name: 'Cancel and close', exact: true }).waitFor();
        assert(Date.now() - started < 9500, 'both network legs bounded to eight seconds'); assert(await f.dialog.getByRole('button', { name: 'Cancel and close', exact: true }).isEnabled()); assert.equal(await f.saved(), saved);
        await f.cancel(); await f.dialog.waitFor({ state: 'hidden' }); assert.deepEqual(f.counts().cancels, [`/api/market/bookings/${bid}/cancel-payment`, `/api/market/bookings/${bid}/cancel-payment`]); assert.equal(f.counts().posts.length, 1);
      });
      await run('definitive failure shows actual reason and allows safe retry', { cancelFail: true }, async f => {
        await f.open(); await f.submit(); await f.dialog.locator('[data-payment-qr]').waitFor(); const saved = await f.saved(); await f.warning(); await f.cancel(); await f.dialog.getByText(/Cancellation service unavailable/).waitFor();
        assert.equal(await f.saved(), saved); assert(await f.dialog.isVisible()); await f.cancel(); await f.dialog.waitFor({ state: 'hidden' }); assert.equal(f.counts().posts.length, 1);
      });
      await run('paid wins cancellation conflict and receipt remains authoritative', { paidRace: true }, async f => {
        await f.open(); await f.submit(); await f.dialog.locator('[data-payment-qr]').waitFor(); await f.warning(); await f.cancel(); await f.dialog.getByRole('heading', { name: 'Payment received', exact: true }).waitFor(); assert.equal(await f.dialog.getByRole('alertdialog').count(), 0); assert.equal(f.state().paymentStatus, 'paid'); assert.equal(f.counts().posts.length, 1);
      });
      await run('unknown without booking cannot cancel but recovers original request', { createUnknown: true }, async f => {
        await f.open(); await f.submit(); await f.dialog.getByRole('button', { name: 'Retry the same request', exact: true }).waitFor(); const saved = await f.saved(); await f.warning(); await f.cancel(); await f.dialog.getByText(/payment result is uncertain/).waitFor(); assert.equal(await f.saved(), saved); assert.equal(f.counts().cancels.length, 0);
        await f.dialog.getByRole('button', { name: 'Keep waiting', exact: true }).click(); await f.dialog.getByRole('button', { name: 'Retry the same request', exact: true }).click(); await f.dialog.locator('[data-payment-qr]').waitFor(); assert.equal(f.counts().posts.length, 2);
      });
      await run('provider already processing cannot be cancelled again', { startedRace: true }, async f => {
        await f.open(); await f.submit(); await f.dialog.locator('[data-payment-qr]').waitFor(); await f.warning(); await f.cancel(); await f.dialog.getByText('Payment is already processing. Wait for its result.', { exact: true }).waitFor(); await f.cancel(); assert.equal(f.counts().cancels.length, 1); assert.equal(f.state().paymentStatus, 'unknown');
      });
      await run('lost cancellation response recovers authoritative cancellation', { cancelNetwork: true }, async f => {
        await f.open(); await f.submit(); await f.dialog.locator('[data-payment-qr]').waitFor(); await f.warning(); await f.cancel(); await f.dialog.waitFor({ state: 'hidden' }); assert.equal(f.state().status, 'cancelled'); assert(f.counts().reads > 0);
      });
      await run('offline cancellation keeps recovery and reconnect retries same booking', {}, async f => {
        await f.open(); await f.submit(); await f.dialog.locator('[data-payment-qr]').waitFor(); const saved = await f.saved(); f.offline(true); await f.context.setOffline(true); await f.warning(); await f.cancel(); await f.dialog.getByText(/Cancellation is not confirmed/).waitFor();
        assert(await f.dialog.isVisible()); assert.equal(await f.saved(), saved); assert.equal(f.counts().posts.length, 1);
        f.offline(false); await f.context.setOffline(false); await f.cancel(); await f.dialog.waitFor({ state: 'hidden' }); assert.equal(f.counts().cancels.length, 1); assert.equal(f.counts().posts.length, 1);
      });
    }
    assert.deepEqual(violations, []); console.log(`PASS ${results.length} cancellation network/browser cases; no live mutations.`);
  } finally { if (browser) await browser.close(); if (preview) preview.kill('SIGTERM'); api.close(); }
})().catch(error => { console.error(error); console.error(logs); process.exitCode = 1; });
