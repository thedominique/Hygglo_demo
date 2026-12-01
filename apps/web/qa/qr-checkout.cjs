/* Isolated QR checkout/browser fixtures. Build web --webpack first.
 * PLAYWRIGHT_MODULE=/path/to/playwright-core CHROME_PATH=/path/to/chrome node apps/web/qa/qr-checkout.cjs
 * All browser APIs are mocked; server API is a fail-closed loopback fixture. No live bookings/provider/AI.
 * jsqr + pngjs decode the actual generated PNG. QA_PORT=4960 QA_API_PORT=4961.
 * QA_WIDTHS/QA_HEIGHT set the checkout viewport; QA_PHONE_WIDTH/QA_PHONE_HEIGHT set the phone viewport.
 * Narrow viewports emulate mobile touch input (supplemental browser QA, not a physical phone).
 */
const assert = require('node:assert/strict');
const http = require('node:http');
const path = require('node:path');
const fs = require('node:fs');
const { spawn } = require('node:child_process');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright-core');
const jsQR = require(process.env.JSQR_MODULE || 'jsqr');
const { PNG } = require(process.env.PNGJS_MODULE || 'pngjs');
const root = path.resolve(__dirname, '../../..'), base = `http://127.0.0.1:${process.env.QA_PORT || 4960}`;
const renter = { id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', name: 'Fixture Renter', email: 'renter@demo.example' };
const owner = { id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', name: 'Fixture Owner', email: 'owner@demo.example' };
const listingId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', bid = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const listing = { id: listingId, title: 'Fixture camera', description: 'Fictional item for isolated checkout tests.', category: 'tools', city: 'Stockholm', dailyPriceSek: 270, owner };
const violations = [], results = []; let preview, browser, logs = '';
const api = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://fixture'); const reply = value => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(value)); };
  if (req.method === 'GET') {
    if (url.pathname === '/v1/categories') return reply({ items: [{ slug: 'tools', name: 'Tools' }] });
    if (url.pathname === '/v1/listings') return reply({ items: [listing], total: 1 });
    if (url.pathname === `/v1/listings/${listingId}`) return reply(listing);
    if (url.pathname === '/v1/catalogue') return reply({ items: [listing], total: 1, nextOffset: null, cities: ['Stockholm'], nextAvailable: {}, ranking: { source: 'none', completedRentals: 0 } });
  }
  violations.push(`server ${req.method} ${url.pathname}`); res.writeHead(503, { 'Content-Type': 'application/json' }); res.end('{"error":{"code":"fixture","message":"No live API"}}');
});
async function start() {
  await new Promise(r => api.listen(Number(process.env.QA_API_PORT || 4961), '127.0.0.1', r));
  preview = spawn(process.execPath, [path.join(root, 'node_modules/next/dist/bin/next'), 'start', '--hostname', '127.0.0.1', '--port', new URL(base).port], { cwd: path.join(root, 'apps/web'), env: { ...process.env, API_BASE_URL: `http://127.0.0.1:${api.address().port}`, NEXT_TELEMETRY_DISABLED: '1' }, stdio: ['ignore', 'pipe', 'pipe'] });
  preview.stdout.on('data', b => logs += b); preview.stderr.on('data', b => logs += b);
  for (let i = 0; i < 100; i++) { if (preview.exitCode !== null) throw new Error(logs); try { if (/Ready in/.test(logs) && (await fetch(base + '/healthz')).ok) return; } catch {} await new Promise(r => setTimeout(r, 100)); }
  throw new Error('Preview failed: ' + logs);
}
function booking(body, balance = 0) {
  const wallet = body.useBalance ? Math.min(balance, 27000) : 0;
  const swish = 27000 - wallet;
  assert.equal(body.expectedWalletAppliedOre, wallet); assert.equal(body.expectedTotalOre, 27000);
  return { id: bid, listingId, listingTitle: listing.title, renter, owner, startDate: body.startDate, endDate: body.endDate, days: 1, dailyPriceSek: 270, totalPriceSek: 270, totalOre: 27000, walletAppliedOre: wallet, swishAmountOre: 27000 - wallet, walletReturnedOre: 0, fundingSource: wallet ? swish ? 'mixed' : 'wallet' : 'swish', status: swish ? 'pending_payment' : 'pending_approval', paymentStatus: swish ? 'pending' : 'paid', paymentFlow: swish ? 'qr' : 'direct', paymentChoice: null, environment: 'mss', payment: null, ownerCredited: false, note: body.note || null, approvedAt: null, holdExpiresAt: '2030-12-02T12:00:00.000Z', createdAt: '2030-12-01T12:00:00.000Z', financialPolicyVersion: 'original-source-v1', refundPreference: body.refundPreference || 'original' };
}
async function fixture(width, theme, options = {}) {
  let current = null, challengeStatus = options.expired ? 'expired' : 'waiting', scenario = null, identity = renter, mints = 0, posts = [], resolves = [], cancels = [], inspectCount = 0, phoneReads = [], bookingReads = 0;
  const errors = [], contexts = []; let token = 'a'.repeat(64); const expiresAt = options.expired ? '2020-01-01T00:00:00.000Z' : new Date(Date.now() + 600000).toISOString();
  const response = () => ({ token, amountOre: current?.swishAmountOre ?? 27000, expiresAt, status: challengeStatus, scenario });
  const context = await browser.newContext({ viewport: { width, height: Number(process.env.QA_HEIGHT || 1000) }, screen: { width, height: Number(process.env.QA_HEIGHT || 1000) }, isMobile: width < 640, hasTouch: width < 640, reducedMotion: options.motion || 'reduce', colorScheme: theme, serviceWorkers: 'block' }); contexts.push(context);
  const install = async (ctx, phone = false) => {
    await ctx.addInitScript(theme => { document.addEventListener('DOMContentLoaded', () => { document.documentElement.dataset.theme = theme; }); }, theme);
    await ctx.route('**/*', async route => {
      const req = route.request(), url = new URL(req.url()), method = req.method();
      const reply = (v, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(v) });
      if (url.hostname === 'fonts.googleapis.com' || url.hostname === 'fonts.gstatic.com') return route.fulfill({ body: '', contentType: 'text/css' });
      if (url.origin !== base) { violations.push('external ' + url.origin); return route.abort(); }
      assert(!url.search.includes(token) && !url.pathname.includes(token), 'capability never in path/query');
      if (!url.pathname.startsWith('/api/')) return route.continue();
      const ep = url.pathname.replace('/api/market', '');
      if (phone) phoneReads.push(ep);
      if (ep === '/auth/session') return reply({ user: identity });
      if (ep === '/auth/logout') { identity = null; return reply({ ok: true }); }
      if (ep === '/auth/login') { identity = options.loginAsOwner ? owner : renter; return reply({ user: identity }); }
      if (ep === '/catalogue') return reply({ items: [listing], total: 1, nextOffset: null, cities: ['Stockholm'], nextAvailable: {}, ranking: { source: 'none', completedRentals: 0 } });
      if (ep === '/wallet') return reply({ balanceOre: options.balance || 0, entries: [], payouts: [], payoutAvailable: false, maxPayoutOre: 100000 });
      if (ep.endsWith('/availability')) return reply({ listingId, owner, blocked: [], today: '2030-12-01', maxDate: '2031-12-01', checkoutAvailable: true, checkoutMaxTotalSek: 1000, dailyPriceSek: 270 });
      if (ep === '/bookings' && method === 'POST') {
        const body = req.postDataJSON(); posts.push(body); assert.equal(req.headers()['x-demo-expected-user'], renter.id);
        assert(!JSON.stringify(body).includes('0701234567')); assert(!('paymentScenario' in body));
        if (options.createUnknown && posts.length === 1) return reply({ error: { code: 'request_uncertain', message: 'Fixture lost response' } }, 503);
        if (posts.length > 1) assert.deepEqual(body, posts[0]);
        if (options.createDelay) await new Promise(resolve => setTimeout(resolve, options.createDelay));
        current = booking(body, options.balance || 0); return reply(current, 201);
      }
      if (ep === '/bookings') return reply({ items: current && identity?.id === renter.id ? [current] : [] });
      if (ep === `/bookings/${bid}`) { bookingReads++; if (options.cancelReadFail && cancels.length) return reply({ error: { code: 'offline', message: 'Fixture interrupted refresh' } }, 503); return identity?.id === renter.id ? reply(current) : reply({ error: { code: 'not_found', message: 'Not available' } }, 404); }
      if (ep === `/bookings/${bid}/cancel-payment`) {
        assert.equal(method, 'POST'); assert.equal(req.headers()['x-demo-expected-user'], renter.id); assert.deepEqual(req.postDataJSON(), {}); cancels.push(req.postDataJSON());
        if (options.cancelDelay) await new Promise(r => setTimeout(r, options.cancelDelay));
        if (options.cancelPaidRace) { current.status = 'pending_approval'; current.paymentStatus = 'paid'; current.paymentChoice = 'success'; challengeStatus = 'paid'; return reply({ error: { code: 'payment_completed', message: 'Already paid' } }, 409); }
        if (options.cancelStartedRace) { current.paymentChoice = 'success'; current.paymentStatus = 'unknown'; return reply({ error: { code: 'cancellation_unavailable', message: 'Already processing' } }, 409); }
        if (options.cancelNetwork && cancels.length === 1) { if (!options.cancelReadFail) { current.status = 'cancelled'; current.paymentStatus = 'not_paid'; challengeStatus = 'expired'; } return route.abort(); }
        current.status = 'cancelled'; current.paymentStatus = 'not_paid'; challengeStatus = 'expired'; return reply(current);
      }
      if (ep === `/bookings/${bid}/payment-challenge`) {
        mints++; if (mints > 1) token = 'b'.repeat(64); assert.equal(method, 'POST'); assert.equal(req.headers()['x-demo-expected-user'], renter.id); assert.deepEqual(req.postDataJSON(), {});
        if (options.mintRace) { current.paymentChoice = 'success'; current.paymentStatus = 'unknown'; return reply({ error: { code: 'challenge_not_available', message: 'Payment already started' } }, 409); }
        return reply(response());
      }
      if (ep === '/booking-payment-challenges/inspect') { inspectCount++; assert.equal(method, 'POST'); assert.deepEqual(req.postDataJSON(), { token }); const { token: _, ...r } = response(); return reply(r); }
      if (ep === '/booking-payment-challenges/resolve') {
        assert.equal(method, 'POST'); const body = req.postDataJSON(); resolves.push(body); assert.equal(body.token, token); scenario = body.scenario;
        current.paymentChoice = scenario; challengeStatus = options.processing ? 'processing' : options.unknown ? 'unknown' : scenario === 'success' ? 'paid' : 'failed';
        current.paymentStatus = options.processing ? 'pending' : options.unknown ? 'unknown' : scenario === 'success' ? 'paid' : 'failed'; current.status = options.processing || options.unknown ? 'pending_payment' : scenario === 'success' ? 'pending_approval' : 'payment_failed';
        if (current.paymentStatus === 'failed') current.walletReturnedOre = current.walletAppliedOre;
        const { token: _, ...r } = response(); return reply(r);
      }
      if (url.pathname === '/api/currency') return reply({ error: { code: 'fixture', message: 'SEK fallback' } }, 503);
      if (ep === '/profile-location') return reply({ manualCity: null, deviceCity: null, city: null, source: 'none', confidence: 'none', evidenceCount: 0, mismatch: false, cities: ['Stockholm'] });
      if (method === 'GET') return reply({ items: [] });
      violations.push(`browser ${method} ${ep}`); return reply({ error: { code: 'fixture_blocked', message: 'No unmocked writes' } }, 501);
    });
  };
  await install(context); const page = await context.newPage(); page.setDefaultTimeout(10000); page.on('pageerror', e => errors.push(e.message));
  const dialog = page.getByRole('dialog');
  const open = async () => { await page.goto(`${base}/listings/${listingId}`, { waitUntil: 'networkidle' }); if (width < 1024) await page.locator('.hd-mbar').getByRole('button').click(); else { const day = page.getByRole('button', { name: /^Sun, 1 Dec 2030,/ }).filter({ visible: true }); await day.click(); await page.getByRole('button', { name: 'Request to rent', exact: true }).filter({ visible: true }).click(); } if (width < 1024) { await dialog.getByRole('button', { name: /^Sun, 1 Dec 2030,/ }).click(); await dialog.getByRole('button', { name: 'Request to rent', exact: true }).click(); } await dialog.getByRole('button', { name: 'Swish', exact: true }).waitFor(); };
  // Phone rule: coarse pointer + no hover + min(screen dims) <= 500 needs a validated demo number; desktop never shows the field and Swish Pay enables on selection.
  const phoneRule = () => page.evaluate(() => matchMedia('(pointer: coarse)').matches && matchMedia('(hover: none)').matches && Math.min(screen.width, screen.height) <= 500);
  const swish = async () => { await dialog.getByRole('button', { name: 'Swish', exact: true }).click(); const input = dialog.getByLabel('Demo mobile number', { exact: true }), pay = dialog.locator('[data-payment-submit]'); if (await phoneRule()) { assert(await input.isVisible(), 'phone shows Demo mobile number'); assert(await pay.isDisabled(), 'phone Pay needs a number'); await input.fill('0701234567'); } else { assert.equal(await input.count() === 0 || await input.isHidden(), true, 'desktop hides Demo mobile number'); assert(await pay.isEnabled(), 'desktop Swish Pay enables on selection'); } await pay.click(); };
  const phone = async () => { const ctx = await browser.newContext({ viewport: { width: Number(process.env.QA_PHONE_WIDTH || 390), height: Number(process.env.QA_PHONE_HEIGHT || 844) }, isMobile: true, hasTouch: true, colorScheme: theme, reducedMotion: 'reduce' }); contexts.push(ctx); await install(ctx, true); const p = await ctx.newPage(); p.on('pageerror', e => errors.push(e.message)); p.setDefaultTimeout(10000); const href = await dialog.getByRole('link', { name: 'Open simulator on this device' }).getAttribute('href'); await p.goto(href, { waitUntil: 'networkidle' }); return p; };
  const cleanup = async () => { for (const ctx of contexts) await ctx.close(); assert.deepEqual(errors, []); };
  return { page, context, dialog, open, swish, phoneRule, phone, cleanup, counts: () => ({ mints, posts, resolves, cancels, inspectCount, phoneReads, bookingReads }), state: () => current, identity: value => identity = value };
}
(async () => {
  await start(); browser = await chromium.launch({ executablePath: process.env.CHROME_PATH, headless: true });
  try {
    for (const width of (process.env.QA_WIDTHS || '390,1280').split(',').map(Number)) for (const theme of (process.env.QA_THEMES || 'light,dark').split(',')) {
      const run = async (name, options, fn) => { if (process.env.QA_CASE && !new RegExp(process.env.QA_CASE).test(name)) return; const f = await fixture(width, theme, options); try { await fn(f); assert(await f.page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)); results.push(`${width}-${theme}: ${name}`); console.log('PASS', results.at(-1)); } finally { await f.cleanup(); } };
      const backdrop = f => f.page.mouse.click(2, 2);
      const warning = async f => { await f.dialog.getByRole('button', { name: 'Close', exact: true }).click(); await f.dialog.getByRole('alertdialog').waitFor(); };
      await run('close guard draft backdrop Escape confirmation and local cancel', {}, async f => {
        await f.open(); await backdrop(f); assert(await f.dialog.isVisible()); assert.equal(await f.dialog.getByRole('alertdialog').count(), 0);
        await f.page.keyboard.press('Escape'); const alert = f.dialog.getByRole('alertdialog'); await alert.waitFor();
        assert(await alert.getByRole('button', { name: 'Continue payment' }).evaluate(el => el === document.activeElement));
        await f.page.keyboard.press('Escape'); assert(await alert.isVisible()); await backdrop(f); assert(await alert.isVisible());
        await alert.getByRole('button', { name: 'Continue payment' }).click(); assert(await f.dialog.getByRole('button', { name: 'Close', exact: true }).evaluate(el => el === document.activeElement));
        await warning(f); await f.dialog.getByRole('button', { name: 'Cancel and close', exact: true }).click(); await f.dialog.waitFor({ state: 'hidden' }); assert.equal(f.counts().posts.length, 0); assert.equal(f.counts().cancels.length, 0);
      });
      await run('close guard awaiting QR keep waiting retains ID then authenticated cancel invalidates link', { cancelDelay: 350 }, async f => {
        await f.open(); await f.swish(); await f.dialog.locator('[data-payment-qr]').waitFor(); const href = await f.dialog.getByRole('link', { name: 'Open simulator on this device' }).getAttribute('href'), saved = await f.page.evaluate(() => JSON.stringify(sessionStorage));
        await backdrop(f); assert(await f.dialog.isVisible()); await warning(f); await f.dialog.getByRole('button', { name: 'Keep waiting', exact: true }).click(); assert.equal(await f.page.evaluate(() => JSON.stringify(sessionStorage)), saved); assert.equal(f.counts().mints, 1);
        await warning(f); fs.mkdirSync(path.join(root, 'test-results/checkout-close-guard'), { recursive: true }); await f.dialog.screenshot({ path: path.join(root, `test-results/checkout-close-guard/${width}-${theme}-confirmation.png`) });
        await f.dialog.getByRole('button', { name: 'Cancel and close', exact: true }).click(); assert(await f.dialog.getByRole('button', { name: 'Checking cancellation…', exact: true }).isDisabled()); await f.dialog.waitFor({ state: 'hidden' });
        assert.equal(f.counts().cancels.length, 1); assert.equal(f.counts().posts.length, 1); assert.equal(f.counts().resolves.length, 0); assert.equal(f.state().status, 'cancelled'); assert.equal(await f.page.evaluate(() => Object.keys(sessionStorage).filter(k => k.startsWith('demo-checkout:')).length), 0);
        const phone = await f.context.newPage(); await phone.goto(href, { waitUntil: 'networkidle' }); await phone.getByRole('heading', { name: 'Demo link expired' }).waitFor();
      });
      await run('close guard busy submission cannot hide or discard frozen request', { createDelay: 1400 }, async f => {
        await f.open(); await f.swish(); await f.dialog.locator('[data-payment-state="submitting"]').waitFor(); const saved = await f.page.evaluate(() => JSON.stringify(sessionStorage)); await warning(f); await f.dialog.getByRole('button', { name: 'Cancel and close', exact: true }).click(); await f.dialog.getByText(/Still submitting your saved request\. Cancellation is not available/).waitFor(); assert.equal(f.counts().cancels.length, 0, 'busy submission never cancels'); await backdrop(f); assert(await f.dialog.isVisible()); assert.equal(await f.page.evaluate(() => JSON.stringify(sessionStorage)), saved); await f.dialog.getByRole('button', { name: 'Keep waiting', exact: true }).click(); await f.dialog.locator('[data-payment-qr]').waitFor(); assert.equal(f.counts().posts.length, 1);
      });
      await run('close guard unknown without ID preserves immutable retry', { createUnknown: true }, async f => {
        await f.open(); await f.swish(); await f.dialog.getByRole('button', { name: 'Retry the same request' }).waitFor(); const saved = await f.page.evaluate(() => JSON.stringify(sessionStorage)); await warning(f); await f.dialog.getByRole('button', { name: 'Cancel and close', exact: true }).click(); await f.dialog.getByText(/The payment result is uncertain, so cancellation is not confirmed/).waitFor(); assert.equal(f.counts().cancels.length, 0); assert.equal(await f.page.evaluate(() => JSON.stringify(sessionStorage)), saved); await f.dialog.getByRole('button', { name: 'Keep waiting', exact: true }).click(); await f.dialog.getByRole('button', { name: 'Retry the same request' }).click(); await f.dialog.locator('[data-payment-qr]').waitFor(); assert.deepEqual(f.counts().posts[1], f.counts().posts[0]);
      });
      await run('close guard paid race409 shows real receipt without refund', { cancelPaidRace: true }, async f => {
        await f.open(); await f.swish(); await f.dialog.locator('[data-payment-qr]').waitFor(); await warning(f); await f.dialog.getByRole('button', { name: 'Cancel and close', exact: true }).click(); await f.dialog.getByRole('heading', { name: 'Payment received', exact: true }).waitFor(); assert.equal(await f.dialog.getByRole('alertdialog').count(), 0); assert.equal(f.counts().cancels.length, 1); assert.equal(f.state().paymentStatus, 'paid'); assert.equal(f.counts().resolves.length, 0); await backdrop(f); await f.dialog.waitFor({ state: 'hidden' });
      });
      await run('close guard started race409 stays open processing with original ID', { cancelStartedRace: true }, async f => {
        await f.open(); await f.swish(); await f.dialog.locator('[data-payment-qr]').waitFor(); const first = f.counts().posts[0].requestId; await warning(f); await f.dialog.getByRole('button', { name: 'Cancel and close', exact: true }).click(); await f.dialog.getByText('Payment is already processing. Wait for its result.', { exact: true }).waitFor(); await backdrop(f); assert(await f.dialog.isVisible()); await f.dialog.getByRole('button', { name: 'Keep waiting', exact: true }).click(); assert.equal(f.counts().posts[0].requestId, first); assert.equal(f.counts().posts.length, 1);
      });
      await run('close guard ambiguous cancellation recovers server cancellation', { cancelNetwork: true }, async f => {
        await f.open(); await f.swish(); await f.dialog.locator('[data-payment-qr]').waitFor(); await warning(f); await f.dialog.getByRole('button', { name: 'Cancel and close', exact: true }).click(); await f.dialog.waitFor({ state: 'hidden' }); assert.equal(f.state().status, 'cancelled'); assert.equal(f.counts().cancels.length, 1); assert(f.counts().bookingReads > 0);
      });
      await run('close guard ambiguous cancellation and refresh failure retain recovery', { cancelNetwork: true, cancelReadFail: true }, async f => {
        await f.open(); await f.swish(); await f.dialog.locator('[data-payment-qr]').waitFor(); const saved = await f.page.evaluate(() => JSON.stringify(sessionStorage)); await warning(f); await f.dialog.getByRole('button', { name: 'Cancel and close', exact: true }).click(); await f.dialog.getByText(/Cancellation is not confirmed/).waitFor(); assert(await f.dialog.isVisible()); assert.equal(await f.page.evaluate(() => JSON.stringify(sessionStorage)), saved); assert.equal(f.counts().posts.length, 1); await f.dialog.getByRole('button', { name: 'Keep waiting', exact: true }).click(); await f.dialog.locator('[data-payment-qr]').waitFor();
      });
      await run('close guard polling continues through confirmation and success timer closes', {}, async f => {
        await f.page.clock.install(); await f.open(); await f.swish(); await f.dialog.locator('[data-payment-qr]').waitFor(); await warning(f); f.state().status = 'pending_approval'; f.state().paymentStatus = 'paid'; await f.page.clock.runFor(8001); await f.dialog.getByRole('heading', { name: 'Payment received', exact: true }).waitFor(); assert.equal(await f.dialog.getByRole('alertdialog').count(), 0); assert.equal(f.counts().cancels.length, 0); await f.page.clock.runFor(29000); assert(await f.dialog.isVisible()); await f.page.clock.runFor(1100); await f.dialog.waitFor({ state: 'hidden' });
      });
      await run('close guard date chooser Close remains local but backdrop disabled', {}, async f => {
        await f.open(); await f.dialog.getByRole('button', { name: 'Change dates', exact: true }).click(); await backdrop(f); assert(await f.dialog.isVisible()); await f.dialog.getByRole('button', { name: 'Close', exact: true }).click(); await f.dialog.waitFor({ state: 'hidden' }); assert.equal(f.counts().cancels.length, 0); assert.equal(f.counts().posts.length, 0);
      });
      await run('close guard declined terminal timer remains ten seconds', {}, async f => {
        await f.page.clock.install(); await f.open(); await f.swish(); await f.dialog.locator('[data-payment-qr]').waitFor(); f.state().status = 'declined'; f.state().paymentStatus = 'refunded'; f.state().originalRefundOre = 27000; await f.page.clock.runFor(8001); await f.dialog.getByText(/Your request was declined\./).waitFor(); await f.dialog.getByText(/This window closes in 10 seconds/).waitFor(); await f.page.clock.runFor(9000); assert(await f.dialog.isVisible()); await f.page.clock.runFor(1100); await f.dialog.waitFor({ state: 'hidden' });
      });
      await run('close guard account switch rejects late cancellation response', { cancelDelay: 4000, loginAsOwner: true }, async f => {
        await f.open(); await f.swish(); await f.dialog.locator('[data-payment-qr]').waitFor(); const saved = await f.page.evaluate(() => sessionStorage.getItem(`demo-checkout:${location.pathname.split('/').pop()}:aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa`)); await warning(f);
        const cancelledResponse = f.page.waitForResponse(r => r.url().endsWith('/cancel-payment')).catch(() => null);
        await f.dialog.getByRole('button', { name: 'Cancel and close', exact: true }).click();
        // Another-tab account change is modeled by invoking the app's real logout handler while its modal is open.
        await f.page.evaluate(() => [...document.querySelectorAll('button')].find(b => b.textContent.trim() === 'Log out').click());
        await f.dialog.waitFor({ state: 'hidden' }); await f.page.locator('a[href^="/login"]').first().waitFor({ state: 'attached' }); await f.page.evaluate(() => document.querySelector('a[href^="/login"]').click()); await f.page.waitForURL('**/login**'); await f.page.getByLabel('Email', { exact: true }).fill(owner.email); await f.page.getByLabel('Password', { exact: true }).fill('fictional-password'); await f.page.getByRole('button', { name: 'Sign in', exact: true }).click(); await f.page.waitForURL('**/listings/' + listingId); await cancelledResponse; await f.page.waitForTimeout(100);
        assert.equal(await f.page.evaluate(key => sessionStorage.getItem(key), `demo-checkout:${listingId}:${renter.id}`), saved, 'old identity response cannot delete or overwrite its saved request after account switch'); assert.equal(await f.page.evaluate(key => sessionStorage.getItem(key), `demo-checkout:${listingId}:${owner.id}`), null); assert.equal(await f.dialog.count(), 0); assert.equal(f.counts().cancels.length, 1);
      });
      for (const motion of ['no-preference', 'reduce']) await run(`whole-popup loading: submit, pre-choice QR, processing, receipt and keyboard (${motion})`, { processing: true, createDelay: 1500, motion }, async f => {
        await f.open(); await f.swish();
        const waiting = 'Waiting for payment confirmation.';
        const submitting = f.dialog.locator('[data-payment-state="submitting"]'); await submitting.waitFor();
        assert.equal((await submitting.innerText()).trim(), waiting);
        assert.equal(await f.dialog.locator('dl, textarea, [data-payment-submit], details').count(), 0, 'no redundant review information while submitting');
        const snapshot = suffix => { const dir = path.join(root, 'test-results/payment-loading'); fs.mkdirSync(dir, { recursive: true }); return f.dialog.screenshot({ path: path.join(dir, `${width}-${theme}-${motion}-${suffix}.png`) }); };
        await snapshot('submitting');
        await f.dialog.locator('[data-payment-qr]').waitFor();
        assert.match(await f.dialog.innerText(), /Scan with your phone camera[\s\S]*Total[\s\S]*Demo · no real money/);
        { const q = await f.dialog.locator('[data-payment-qr]').boundingBox(), t = f.dialog.locator('[data-payment-total]'), tb = await t.boundingBox(); assert(tb.y >= q.y + q.height - 1 && tb.y - (q.y + q.height) < 48, 'total directly under QR'); assert.match(await t.innerText(), /^Total SEK/); assert(await t.locator('strong').count() === 1); assert(await f.dialog.locator('[data-camera-icon]').isVisible()); }
        assert.equal(await f.dialog.locator('[data-payment-state="checking"]').count(), 0, 'QR cannot be replaced before an explicit choice');
        await snapshot('qr');
        const phone = await f.phone(); await phone.getByRole('button', { name: 'Successful payment', exact: true }).click(); assert.equal(f.counts().resolves.length, 0, 'no resolve before simulated verification'); await phone.locator("[data-bankid-simulator]").waitFor(); await phone.getByRole("button", { name: "Simulate verification", exact: true }).click();
        const processing = f.dialog.locator('[data-payment-state="checking"]'); await processing.waitFor({ timeout: 12000 });
        assert.equal((await processing.innerText()).trim(), waiting);
        assert.equal(await f.dialog.locator('dl, textarea, details, [data-payment-qr], [data-receipt-badge]').count(), 0);
        assert.equal(await processing.locator('[data-animate] > span').count(), 3);
        const animation = await processing.locator('[data-animate] > span').first().evaluate(el => getComputedStyle(el).animationName);
        assert.equal(animation === 'none', motion === 'reduce', 'dots respect reduced motion');
        const layout = () => processing.evaluate(el => { const r = el.getBoundingClientRect(), d = el.closest('dialog').getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height, dialogHeight: d.height, dialogY: d.y, overflow: el.closest('dialog').scrollHeight > el.closest('dialog').clientHeight }; });
        const first = await layout(); assert(first.h >= 320); assert(first.dialogHeight < 600); assert(first.dialogY >= 0); assert.equal(first.overflow, false);
        await f.page.waitForTimeout(650); assert.deepEqual(await layout(), first, 'pulse never shifts content or dialog geometry');
        await snapshot('processing'); console.log('LOADING_GEOMETRY', width, theme, motion, JSON.stringify(first));
        await f.page.bringToFront();
        assert(await f.dialog.getByRole('button', { name: 'Close', exact: true }).evaluate(el => el === document.activeElement), 'removed Pay/QR never strands keyboard focus');
        await f.page.keyboard.press('Tab');
        assert(await f.dialog.evaluate(el => !document.hasFocus() || el.contains(document.activeElement)), 'native dialog keeps page content inert (browser chrome may receive Tab)');
        await f.page.keyboard.press('Shift+Tab');
        assert(await f.dialog.getByRole('button', { name: 'Close', exact: true }).evaluate(el => el === document.activeElement), 'keyboard returns to the Close control');
        await f.page.keyboard.press('Escape'); await f.dialog.getByRole('alertdialog').waitFor();
        await f.dialog.getByRole('button', { name: 'Keep waiting', exact: true }).click(); await processing.waitFor();
        assert.equal(f.counts().posts.length, 1); assert.equal(f.counts().resolves.length, 1); assert.equal(f.counts().mints, 1);
        f.state().status = 'pending_approval'; f.state().paymentStatus = 'paid';
        await f.dialog.getByRole('heading', { name: 'Payment received', exact: true }).waitFor({ timeout: 12000 });
        assert.equal(await f.dialog.locator('[data-payment-state]').count(), 0); await snapshot('receipt');
        assert.equal(await f.dialog.getByText('Awaiting owner approval', { exact: true }).count(), 1);
      });
      await run('method labels and intrinsic-height motion preserve geometry focus and typed phone', { balance: 50000, motion: 'no-preference' }, async f => {
        await f.open(); const pay = f.dialog.locator('[data-payment-submit]'), input = f.dialog.getByLabel('Demo mobile number', { exact: true });
        assert.equal(await pay.getAttribute('aria-label'), 'Pay'); assert(await pay.isDisabled()); assert.equal(await pay.locator('[data-brand-logo], [data-wallet-icon]').count(), 0);
        assert.equal(await f.dialog.locator('[data-payment-method][aria-pressed="true"]').count(), 0);
        assert(await f.dialog.evaluate(el => { const note = el.querySelector('[name=note]'), choices = el.querySelector('[data-payment-method]'), pay = el.querySelector('[data-payment-submit]'), refund = el.querySelector('input[type=checkbox]'); return Boolean(note.compareDocumentPosition(choices) & Node.DOCUMENT_POSITION_FOLLOWING) && Boolean(choices.compareDocumentPosition(refund) & Node.DOCUMENT_POSITION_FOLLOWING) && Boolean(refund.compareDocumentPosition(pay) & Node.DOCUMENT_POSITION_FOLLOWING) && refund.getBoundingClientRect().top >= choices.getBoundingClientRect().bottom && refund.getBoundingClientRect().bottom <= pay.getBoundingClientRect().top; }), 'refund is physically and in DOM below message and method and above primary Pay');
        assert.equal(await f.dialog.locator('[data-payment-submit]').count(), 1);
        assert.equal(await input.count() ? await input.getAttribute('aria-describedby') : null, null);
        assert.equal(await f.dialog.getByText(/Use a fictional Swedish number|Kept only on this screen/).count(), 0);
        if (!(await f.phoneRule())) {
          await f.dialog.getByRole('button', { name: 'Swish', exact: true }).click(); assert(await pay.isEnabled(), 'desktop Swish enables Pay with no number'); assert.equal(await pay.getAttribute('aria-label'), 'Pay with Swish'); assert(await input.isHidden() || await input.count() === 0, 'desktop never shows Demo mobile number');
          await f.dialog.getByRole('button', { name: 'Wallet', exact: true }).click(); assert(await pay.isEnabled()); assert(await input.isHidden() || await input.count() === 0); return;
        }
        await pay.evaluate(el => window.__paymentButton = el); await input.evaluate(el => window.__phoneInput = el);
        const initial = await pay.boundingBox();
        const sample = method => f.page.evaluate(async method => {
          const phone = document.querySelector('[data-checkout-reveal=phone]'), next = document.querySelector('[data-checkout-reveal=swish-refund]');
          const samples = [], start = performance.now();
          document.querySelector(`[data-payment-method=${method}]`).click();
          while (performance.now() - start < 360) { await new Promise(requestAnimationFrame); samples.push({ ms: performance.now() - start, h: phone.getBoundingClientRect().height, y: next.getBoundingClientRect().top }); }
          return samples;
        }, method);
        const expanding = await sample('swish'), end = expanding.at(-1).h;
        assert(end > 60, 'phone expanded to intrinsic height'); assert(expanding.some(s => s.h > 1 && s.h < end - 1), 'real intermediate expanding height');
        assert(new Set(expanding.map(s => Math.round(s.y))).size > 3, 'surrounding refund moves across frames, not instant reflow');
        assert.equal(await pay.getAttribute('aria-label'), 'Pay with Swish'); assert.equal(await pay.locator('[data-brand-logo]').count(), 0); assert.match(await pay.innerText(), /Pay with Swish/);
        await input.fill('0701234567'); await pay.focus();
        const collapsing = await sample('wallet'); assert(collapsing.some(s => s.h > 1 && s.h < end - 1), 'real intermediate collapsing height'); assert(collapsing.at(-1).h < 1);
        assert.equal(await pay.getAttribute('aria-label'), 'Pay with wallet'); assert.equal(await pay.locator('svg[data-wallet-icon]').count(), 1); assert.equal(await pay.locator('[data-brand-logo]').count(), 0);
        assert(await pay.evaluate(el => el === window.__paymentButton && document.activeElement === el), 'same focused button after method update');
        const walletBox = await pay.boundingBox(); assert(Math.abs(walletBox.width - initial.width) < 1); assert.equal(walletBox.height, initial.height);
        await f.page.evaluate(() => { for (const m of ['swish', 'wallet', 'swish', 'wallet', 'swish']) document.querySelector(`[data-payment-method=${m}]`).click(); });
        await f.page.waitForTimeout(300); assert.equal(await input.inputValue(), '0701234567'); assert(await input.evaluate(el => el === window.__phoneInput));
        const swishBox = await pay.boundingBox(); assert.equal(swishBox.height, initial.height); assert(Math.abs(swishBox.width - initial.width) < 1); assert.equal(f.counts().posts.length, 0);
        fs.mkdirSync(path.join(root, 'test-results/qr-checkout'), { recursive: true }); await f.dialog.screenshot({ path: path.join(root, `test-results/qr-checkout/${width}-${theme}-method-motion.png`) });
        await f.page.emulateMedia({ reducedMotion: 'reduce' }); await sample('wallet'); const reduced = await f.dialog.locator('[data-checkout-reveal=phone]').evaluate(el => ({ duration: getComputedStyle(el).transitionDuration, height: el.getBoundingClientRect().height }));
        assert.equal(reduced.duration, '0s'); assert.equal(reduced.height, 0); assert.equal(await pay.locator('span[aria-hidden]').evaluate(el => getComputedStyle(el).animationName), 'none');
        console.log('MOTION', width, theme, JSON.stringify({ expanded: end, expandingHeights: expanding.map(s => Math.round(s.h)), collapsingHeights: collapsing.map(s => Math.round(s.h)) }));
      });
      await run('dates→choice→phone validation→generated decoded QR→two-context success and reset', {}, async f => {
        await f.open(); assert.equal(await f.dialog.getByRole('button', { name: 'Wallet', exact: true }).count(), 0); assert.equal(await f.dialog.getByText('Successful', { exact: true }).count(), 0); assert(await f.dialog.getByLabel('Demo mobile number', { exact: true }).isHidden());
        await f.dialog.getByRole('button', { name: 'Swish', exact: true }).click(); const input = f.dialog.getByLabel('Demo mobile number', { exact: true }); const pay = f.dialog.locator('[data-payment-submit]');
        if (await f.phoneRule()) { for (const value of ['07e1234567', '070123']) { await input.fill(value); assert(await pay.isDisabled()); assert.equal(f.counts().posts.length, 0); } await input.fill('0701234567'); } else { assert(await input.isHidden() || await input.count() === 0, 'desktop hides number'); assert(await pay.isEnabled(), 'desktop Pay enabled by selection'); }
        await f.dialog.getByLabel('Message to the owner (optional)').fill('Private fixture note'); await pay.click();
        const image = f.dialog.locator('[data-payment-qr="true"]'); await image.waitFor(); fs.mkdirSync(path.join(root, 'test-results/qr-checkout'), { recursive: true }); await f.dialog.screenshot({ path: path.join(root, `test-results/qr-checkout/${width}-${theme}-qr.png`) }); const data = await image.getAttribute('src'); const png = PNG.sync.read(Buffer.from(data.split(',')[1], 'base64')); const decoded = jsQR(new Uint8ClampedArray(png.data), png.width, png.height); assert(decoded, 'Actual QR decodes'); assert.equal(decoded.data, await f.dialog.getByRole('link', { name: 'Open simulator on this device' }).getAttribute('href'));
        assert.equal(f.counts().mints, 1); assert.equal(f.counts().posts[0].paymentFlow, 'qr'); assert.equal(f.counts().resolves.length, 0); const p = await f.phone(); await p.getByRole('button', { name: 'Successful payment', exact: true }).waitFor(); assert.equal(f.counts().resolves.length, 0); await p.screenshot({ path: path.join(root, `test-results/qr-checkout/${width}-${theme}-phone.png`) }); assert(f.counts().phoneReads.every(ep => ep.startsWith('/booking-payment-challenges/')), 'phone has no session/private requests'); assert(!((await p.locator('main').innerText()).includes('Private fixture note')));
        await p.getByRole('button', { name: 'Successful payment', exact: true }).click(); await p.locator("[data-bankid-simulator]").waitFor(); await p.getByRole("button", { name: "Simulate verification", exact: true }).click(); await p.getByRole('heading', { name: 'Test payment verified' }).waitFor(); await f.dialog.getByRole('heading', { name: 'Payment received', exact: true }).waitFor({ timeout: 12000 }); assert.equal(f.counts().resolves.length, 1); await f.dialog.getByRole('button', { name: 'Close', exact: true }).click(); if (width >= 1024) await f.page.getByRole('button', { name: /^Mon, 2 Dec 2030, available/ }).filter({ visible: true }).waitFor();
      });
      await run('off-checkout logout and same-account login clears revoked QR cache', {}, async f => {
        await f.open(); await f.swish(); await f.dialog.locator('[data-payment-qr]').waitFor(); const first = await f.dialog.getByRole('link', { name: 'Open simulator on this device' }).getAttribute('href');
        // Simulate an SPA navigation, not a dismissal: pending checkout now has a close guard.
        await f.page.evaluate(() => { window.__qrSameDocument = true; document.querySelector('a[href="/about"]').click(); }); await f.page.waitForURL('**/about');
        if (width < 1024) await f.page.getByRole('button', { name: 'Menu', exact: true }).click(); else await f.page.getByLabel('Account menu for Fixture Renter').click();
        await f.page.getByRole('button', { name: 'Log out', exact: true }).filter({ visible: true }).click();
        if (width < 1024) await f.page.getByRole('button', { name: 'Menu', exact: true }).click();
        await f.page.getByRole('link', { name: 'Log in', exact: true }).filter({ visible: true }).click(); await f.page.getByLabel('Email', { exact: true }).fill(renter.email); await f.page.getByLabel('Password', { exact: true }).fill('fictional-password'); await f.page.getByRole('button', { name: 'Sign in', exact: true }).click(); await f.page.waitForURL('**/about');
        assert.equal(await f.page.evaluate(() => window.__qrSameDocument), true, 'client navigation preserved JS cache across logout/login');
        if (width < 1024) await f.page.getByRole('button', { name: 'Menu', exact: true }).click(); await f.page.getByRole('link', { name: 'Rent', exact: true }).filter({ visible: true }).click(); await f.page.waitForURL(base + '/'); await f.page.locator(`a[href="/listings/${listingId}"]`).filter({ visible: true }).first().click(); await f.page.waitForURL('**/listings/' + listingId);
        await f.page.getByRole('button', { name: /Check payment status|Recover saved request/ }).filter({ visible: true }).first().click(); await f.dialog.locator('[data-payment-qr]').waitFor(); assert.equal(f.counts().mints, 2); assert.notEqual(await f.dialog.getByRole('link', { name: 'Open simulator on this device' }).getAttribute('href'), first); assert.equal(f.counts().posts.length, 1);
      });
      await run('expired and invalid phone links show recovery without a resolve', { expired: true }, async f => {
        await f.open(); await f.swish(); await f.dialog.getByRole('button', { name: 'Refresh QR code' }).waitFor(); assert.equal(await f.dialog.locator('[data-payment-qr]').count(), 0);
        const p = await f.context.newPage(); await p.goto(base + '/pay#token=invalid', { waitUntil: 'networkidle' }); await p.getByText(/Link missing or invalid\. Scan the QR code/).waitFor(); assert.equal(f.counts().inspectCount, 0);
        await p.goto(base + '/pay#token=' + 'a'.repeat(64), { waitUntil: 'networkidle' }); await p.getByRole('heading', { name: 'Demo link expired' }).waitFor(); assert.equal(f.counts().resolves.length, 0);
      });
      const mixed = async f => {
        await f.dialog.getByRole('button', { name: 'Wallet', exact: true }).click();
        const pay = f.dialog.locator('[data-payment-submit]');
        assert.equal(await pay.getAttribute('aria-label'), 'Pay with wallet + Swish'); assert.equal(await pay.isDisabled(), await f.phoneRule(), 'mixed Wallet+Swish needs the number only on phones');
        assert.match(await f.dialog.locator('[data-checkout-reveal=mixed-summary]').innerText(), /Wallet pays SEK\s*100\. Pay the remaining SEK\s*170 with Swish/);
        if (await f.phoneRule()) await f.dialog.getByLabel('Demo mobile number', { exact: true }).fill('0701234567'); assert(await pay.isEnabled());
        await pay.click();
      };
      await run('positive short wallet can still choose Swish for the full amount', { balance: 10000 }, async f => {
        await f.open(); assert(await f.dialog.getByRole('button', { name: 'Wallet', exact: true }).isEnabled());
        await f.swish(); await f.dialog.locator('[data-payment-qr]').waitFor(); assert.equal(f.counts().posts[0].expectedWalletAppliedOre, 0);
      });
      for (const refundWallet of [false, true]) await run(`mixed wallet success reviews split and QR remainder; refund wallet=${refundWallet}`, { balance: 10000 }, async f => {
        await f.open(); if (refundWallet) await f.dialog.getByRole('checkbox').check(); await mixed(f);
        await f.dialog.locator('[data-payment-qr]').waitFor(); assert.match(await f.dialog.locator('[data-payment-total]').innerText(), /Total SEK\s*170/);
        const body = f.counts().posts[0]; assert.equal(body.useBalance, true); assert.equal(body.expectedWalletAppliedOre, 10000); assert.equal(body.expectedTotalOre, 27000); assert.equal(body.paymentFlow, 'qr'); assert.equal(body.refundPreference, refundWallet ? 'wallet' : 'original'); assert.equal(body.paymentIdentity, undefined);
        const p = await f.phone(); assert.match(await p.innerText('body'), /SEK\s*170/);
        await p.getByRole('button', { name: 'Successful payment', exact: true }).click(); await p.getByRole('button', { name: 'Simulate verification', exact: true }).click();
        await f.dialog.getByRole('heading', { name: 'Payment received', exact: true }).waitFor({ timeout: 12000 });
        assert.equal(await f.dialog.locator('[data-receipt-kind=swish]').count(), 1); assert.equal(f.counts().posts.length, 1); assert.equal(f.counts().resolves.length, 1);
      });
      await run('mixed failed payment restores wallet and retry requires payment review', { balance: 10000 }, async f => {
        await f.open(); await mixed(f); const p = await f.phone(); await p.getByRole('button', { name: 'Failed payment', exact: true }).click(); await p.getByRole('button', { name: 'Simulate verification', exact: true }).click();
        await f.dialog.getByRole('heading', { name: 'Payment failed', exact: true }).waitFor({ timeout: 12000 });
        assert.match(await f.dialog.innerText(), /Returned to wallet/); assert.equal(f.state().walletReturnedOre, 10000);
        await f.dialog.getByRole('button', { name: 'Try again', exact: true }).click(); await f.dialog.getByText('Payment details changed. Choose Payment options to review before paying.', { exact: true }).waitFor(); assert.equal(f.counts().posts.length, 1);
        await f.dialog.getByRole('button', { name: 'Payment options', exact: true }).click(); await f.dialog.getByRole('button', { name: 'Wallet', exact: true }).waitFor(); assert(await f.dialog.locator('[data-payment-submit]').isDisabled()); assert.equal(f.counts().posts.length, 1);
      });
      await run('mixed unknown create retries exact wallet and refund payload after reload', { balance: 10000, createUnknown: true }, async f => {
        await f.open(); await f.dialog.getByRole('checkbox').check(); await f.dialog.getByRole('textbox', { name: 'Message to the owner (optional)' }).fill('Mixed reviewed note'); await mixed(f);
        await f.dialog.getByRole('button', { name: 'Retry the same request' }).waitFor(); await f.page.reload({ waitUntil: 'networkidle' }); await f.page.getByRole('button', { name: /Recover saved request|Check payment status/ }).filter({ visible: true }).first().click(); await f.dialog.getByRole('button', { name: 'Retry the same request' }).click(); await f.dialog.locator('[data-payment-qr]').waitFor();
        assert.deepEqual(f.counts().posts[1], f.counts().posts[0]); assert.equal(f.counts().posts[1].expectedWalletAppliedOre, 10000); assert.equal(f.counts().posts[1].refundPreference, 'wallet'); assert.equal(f.counts().posts[1].note, 'Mixed reviewed note'); assert.match(await f.dialog.locator('[data-payment-total]').innerText(), /Total SEK\s*170/); assert(!(await f.page.evaluate(() => JSON.stringify(sessionStorage))).includes('0701234567'));
      });
      await run('full wallet creates no QR or simulator choice', { balance: 50000, createDelay: 1000 }, async f => { await f.open(); await f.dialog.getByRole('button', { name: 'Wallet', exact: true }).click(); assert(await f.dialog.getByLabel('Demo mobile number', { exact: true }).isHidden()); await f.dialog.locator('[data-payment-submit]').click(); await f.dialog.getByText('Sending your request…', { exact: true }).waitFor(); assert.equal(await f.dialog.getByText('Waiting for payment confirmation.', { exact: true }).count(), 0); await f.dialog.getByRole('heading', { name: 'Payment received', exact: true }).waitFor(); assert.equal(f.counts().mints, 0); assert.equal(f.counts().posts[0].expectedWalletAppliedOre, 27000); });
      await run('phone unsuccessful is authoritative, original failure has a safe new attempt', {}, async f => { await f.open(); await f.swish(); const p = await f.phone(); await p.getByRole('button', { name: 'Failed payment', exact: true }).click(); await p.locator("[data-bankid-simulator]").waitFor(); await p.getByRole("button", { name: "Simulate verification", exact: true }).click(); await p.getByRole('heading', { name: 'Payment failed' }).waitFor(); await f.dialog.getByRole('heading', { name: 'Payment failed' }).waitFor({ timeout: 12000 }); assert.equal(f.counts().resolves.length, 1); });
      await run('unknown choice stays frozen across phone and checkout reload, no remint/recreate', { unknown: true }, async f => { await f.open(); await f.swish(); const p = await f.phone(); await p.getByRole('button', { name: 'Successful payment', exact: true }).click(); await p.locator("[data-bankid-simulator]").waitFor(); await p.getByRole("button", { name: "Simulate verification", exact: true }).click(); await p.getByRole('heading', { name: 'Payment outcome unknown' }).waitFor(); await p.reload({ waitUntil: 'networkidle' }); assert.equal(await p.getByRole('button', { name: 'Failed payment' }).count(), 0); const before = f.counts().mints; await f.page.reload({ waitUntil: 'networkidle' }); await f.page.getByRole('button', { name: /Check payment status|Recover saved request/ }).filter({ visible: true }).first().click(); await f.dialog.getByText('Payment outcome unknown', { exact: true }).waitFor(); assert.equal(await f.dialog.locator('[data-animate="true"]').count(), 0, 'unknown never presents an endless activity indicator'); assert.match(await f.dialog.innerText(), /Payment status not confirmed yet[\s\S]*No new payment will be created/); assert.equal(f.counts().mints, before); assert.equal(f.counts().posts.length, 1); assert.equal(f.counts().resolves.length, 1); });
      await run('mint409 refreshes authoritative unknown state rather than re-mint loop', { mintRace: true }, async f => { await f.open(); await f.swish(); await f.dialog.getByText('Payment outcome unknown', { exact: true }).waitFor(); assert.equal(f.counts().mints, 1); assert.equal(f.counts().posts.length, 1); });
      await run('unknown create reload retries immutable payload without persisting phone', { createUnknown: true }, async f => { await f.open(); await f.swish(); await f.dialog.getByRole('button', { name: 'Retry the same request' }).waitFor(); await f.page.reload({ waitUntil: 'networkidle' }); await f.page.getByRole('button', { name: /Recover saved request|Check payment status/ }).filter({ visible: true }).first().click(); await f.dialog.getByRole('button', { name: 'Retry the same request' }).click(); await f.dialog.locator('[data-payment-qr]').waitFor(); assert.deepEqual(f.counts().posts[1], f.counts().posts[0]); const stored = await f.page.evaluate(() => JSON.stringify(sessionStorage)); assert(!stored.includes('0701234567')); });
    }
    assert.deepEqual(violations, []); console.log(`${results.length} isolated browser scenarios passed; no live/provider writes`);
  } finally { if (browser) await browser.close(); if (preview) preview.kill('SIGTERM'); await new Promise(r => api.close(r)); }
})().catch(error => { console.error(error); if (preview) preview.kill('SIGTERM'); api.close(); process.exitCode = 1; });
