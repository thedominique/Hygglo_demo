/* Isolated immutable-replacement browser fixtures. Build with --webpack first.
 * node apps/web/qa/request-replacement.cjs; QA_PORT=4750 QA_API_PORT=4751.
 * All browser APIs are intercepted. Server requests go only to a fail-closed
 * loopback fixture. No real accounts, bookings, payments, providers or AI writes.
 */
const assert = require('node:assert/strict');
const http = require('node:http');
const path = require('node:path');
const fs = require('node:fs');
const { spawn } = require('node:child_process');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright-core');
const root = path.resolve(__dirname, '../../..');
const base = `http://127.0.0.1:${process.env.QA_PORT || 4750}`;
const renter = { id: '10000000-0000-4000-8000-000000000001', name: 'Fixture Renter', email: 'renter@demo.example' };
const owner = { id: '10000000-0000-4000-8000-000000000002', name: 'Fixture Owner', email: 'owner@demo.example' };
const listingId = '10000000-0000-4000-8000-000000000003';
const oldId = '10000000-0000-4000-8000-00000000000a', newId = '10000000-0000-4000-8000-000000000005';
function booking(patch = {}) { return { id: oldId, listingId, listingTitle: 'Fixture camera', startDate: '2030-12-01', endDate: '2030-12-02', note: 'Original note', renter, owner, days: 2, dailyPriceSek: 50, totalPriceSek: 100, status: 'pending_approval', paymentStatus: 'paid', environment: 'mss', payment: null, financialPolicyVersion: 'original-source-v1', refundPreference: 'original', totalOre: 10000, walletAppliedOre: 3000, swishAmountOre: 7000, walletReturnedOre: 0, fundingSource: 'mixed', ownerCredited: false, approvedAt: null, holdExpiresAt: '2030-12-20T12:00:00.000Z', createdAt: '2030-11-30T12:00:00.000Z', replacesBookingId: null, replacementBookingId: null, ...patch }; }
const wallet = { balanceOre: 5000, entries: [], payouts: [], payoutAvailable: false, maxPayoutOre: 100000 };
const violations = []; let preview, browser, logs = '';
const listing = { id: listingId, title: 'Fixture camera', description: 'Fictional camera for isolated UI tests.', category: 'tools', city: 'Stockholm', dailyPriceSek: 50, owner };
const api = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://fixture');
  const reply = value => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(value)); };
  // Next prefetches visible navigation links. Only these public reads are admitted.
  if (req.method === 'GET') {
    if (url.pathname === '/v1/categories') return reply({ items: [{ slug: 'tools', name: 'Tools' }] });
    if (url.pathname === '/v1/catalogue') return reply({ items: [listing], total: 1, nextOffset: null, cities: ['Stockholm'], nextAvailable: {}, ranking: { source: 'none', completedRentals: 0 } });
    if (url.pathname === `/v1/listings/${listingId}`) return reply(listing);
    if (url.pathname === '/v1/listings') return reply({ items: [listing], total: 1 });
  }
  violations.push(`unexpected server API ${req.method} ${req.url}`); res.writeHead(503, { 'Content-Type': 'application/json' }); res.end('{"error":{"code":"qa_blocked","message":"No live API"}}');
});
const delay = ms => new Promise(r => setTimeout(r, ms));
async function start() {
  await new Promise(resolve => api.listen(Number(process.env.QA_API_PORT || 4751), '127.0.0.1', resolve));
  preview = spawn(process.execPath, [path.join(root, 'node_modules/next/dist/bin/next'), 'start', '--hostname', '127.0.0.1', '--port', new URL(base).port], { cwd: path.join(root, 'apps/web'), env: { ...process.env, API_BASE_URL: `http://127.0.0.1:${api.address().port}`, NEXT_TELEMETRY_DISABLED: '1' }, stdio: ['ignore', 'pipe', 'pipe'] });
  preview.stdout.on('data', c => { logs += c; }); preview.stderr.on('data', c => { logs += c; });
  for (let i = 0; i < 100; i++) { if (preview.exitCode !== null) throw new Error(logs); try { if (/Ready in/.test(logs) && (await fetch(base + '/healthz')).ok) return; } catch {} await delay(100); }
  throw new Error('Preview did not start: ' + logs);
}
async function fixture(width, options = {}) {
  const context = await browser.newContext({ viewport: { width, height: 1000 }, reducedMotion: 'reduce', serviceWorkers: 'block' });
  let identity = options.identity === undefined ? renter : options.identity;
  let current = booking(options.booking), child = null, price = options.price === undefined ? 150 : options.price, mode = options.mode || 'success';
  const mutations = [], pageErrors = [];
  await context.route('**/*', async route => {
    const req = route.request(), url = new URL(req.url()), method = req.method();
    const reply = (v, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(v) });
    if (url.hostname === 'fonts.googleapis.com' || url.hostname === 'fonts.gstatic.com') return route.fulfill({ body: '', contentType: 'text/css' });
    if (url.origin !== base) { violations.push(`external ${url.href}`); return route.abort(); }
    if (!url.pathname.startsWith('/api/')) return route.continue();
    const ep = url.pathname.replace('/api/market', '');
    if (method === 'GET') {
      if (ep === '/auth/session') return reply({ user: identity });
      if (ep === '/bookings') return reply({ items: [current, ...(child ? [child] : [])] });
      if (ep === `/bookings/${oldId}`) return reply(current);
      if (ep === `/bookings/${newId}` && child) return reply(child);
      if (ep === '/wallet') return reply(wallet);
      if (ep === `/listings/${listingId}/availability`) return reply({ listingId, owner, blocked: [], today: '2030-12-01', maxDate: '2031-12-01', checkoutAvailable: true, checkoutMaxTotalSek: 1000, ...(price === null ? {} : { dailyPriceSek: price }) });
      if (ep === '/profile-location') return reply({ manualCity: null, deviceCity: null, city: null, source: 'none', confidence: 'none', evidenceCount: 0, mismatch: false, cities: ['Stockholm'] });
      if (url.pathname === '/api/currency') return reply({ error: { code: 'fixture', message: 'SEK fallback' } }, 503);
    }
    if (method === 'POST' && ep === `/bookings/${oldId}/replace`) {
      const body = req.postData(); mutations.push({ ep, body, headers: req.headers() });
      assert.equal(req.headers()['x-demo-expected-user'], renter.id);
      // Simulate a changed HttpOnly cookie while React still holds the prior renter.
      if (identity?.id !== renter.id) return reply({ error: { code: 'account_changed', message: 'The signed-in account changed.' } }, 409);
      if (child) { assert.equal(body, mutations[0].body, 'Committed replacement is replayed exactly, never created twice'); return reply(child); }
      if (mode === 'unknown') return reply({ error: { code: 'request_uncertain', message: 'Response lost' } }, 503);
      if (mode === 'approval-first') { current = { ...current, status: 'confirmed', approvedAt: '2030-12-01T12:00:00.000Z' }; return reply({ error: { code: 'request_not_editable', message: 'Owner already approved the original request.' } }, 409); }
      if (mode === 'price-changed') { price = 200; mode = 'success'; return reply({ error: { code: 'price_quote_changed', message: 'Current price changed. Review it again.' } }, 409); }
      if (mode === 'wallet-changed') { mode = 'success'; return reply({ error: { code: 'wallet_quote_changed', message: 'Wallet quote changed. Review it again.' } }, 409); }
      const payload = JSON.parse(body), r = payload.request;
      child = booking({ id: newId, replacesBookingId: oldId, startDate: r.startDate, endDate: r.endDate, note: r.note, totalOre: payload.expectedTotalOre, totalPriceSek: payload.expectedTotalOre / 100, dailyPriceSek: price, walletAppliedOre: r.expectedWalletAppliedOre, swishAmountOre: payload.expectedTotalOre - r.expectedWalletAppliedOre, status: 'pending_payment', paymentStatus: 'unknown', refundPreference: r.refundPreference });
      current = { ...current, status: 'cancelled', paymentStatus: 'refunded', replacementBookingId: newId, walletReturnedOre: 3000, originalRefundOre: 7000 };
      if (mode === 'unknown-committed') return reply({ error: { code: 'request_uncertain', message: 'Replacement committed, response lost' } }, 503);
      return reply(child, 201);
    }
    if (method === 'POST' && ep === `/bookings/${oldId}/cancel`) { mutations.push({ ep, headers: req.headers() }); assert.equal(req.headers()['x-demo-expected-user'], renter.id); current = { ...current, status: 'cancelled', paymentStatus: 'refunded' }; return reply(current); }
    violations.push(`unmocked ${method} ${url.pathname}`); return reply({ error: { code: 'qa_blocked', message: 'Unmocked request' } }, 501);
  });
  const page = await context.newPage(); page.setDefaultTimeout(7000); page.on('pageerror', e => pageErrors.push(e.message));
  const open = async (id = oldId) => { await page.goto(`${base}/account/requests/${id}`, { waitUntil: 'networkidle' }); await page.getByRole('heading', { name: 'Request details', exact: true }).waitFor(); };
  const edit = async () => { await page.getByRole('button', { name: 'Edit request', exact: true }).click(); };
  const review = async () => { await page.getByRole('button', { name: 'Review new quote', exact: true }).click(); await page.getByRole('heading', { name: 'Review replacement', exact: true }).waitFor(); const mobile = page.getByLabel('Demo mobile number', { exact: true }); if (await mobile.isVisible()) await mobile.fill('0701234567'); };
  const replace = () => page.getByRole('button', { name: /^Replace request · confirm/ }).click();
  const overflow = async () => assert(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth), `${width}: horizontal overflow`);
  return { context, page, mutations, pageErrors, open, edit, review, replace, overflow, identity: x => { identity = x; }, mode: x => { mode = x; }, current: x => { current = { ...current, ...x }; }, child: x => { child = { ...child, ...x }; } };
}
(async () => {
  await start(); browser = await chromium.launch({ executablePath: process.env.CHROME_PATH, headless: true });
  const results = [];
  try {
    for (const width of (process.env.QA_WIDTHS || '390,1280').split(',').map(Number)) {
      const run = async (name, opts, fn) => { const f = await fixture(width, opts); try { await fn(f); await f.overflow(); assert.deepEqual(f.pageErrors, []); results.push(`${width}: ${name}`); console.log('PASS', results.at(-1)); } finally { await f.context.close(); } };
      await run('explicit review, no typing payment, same-price/note replacement, actual payment polling', { price: 50 }, async f => {
        await f.open(oldId.toUpperCase()); assert.equal(await f.page.locator('details[open]').count(), 0); assert.equal(f.mutations.length, 0);
        await f.edit(); await f.page.getByLabel('Request note (optional)').fill('Changed note'); assert.equal(f.mutations.length, 0);
        await f.review(); assert.match(await f.page.locator('main').innerText(), /Projected after original return:.*80/); assert.equal(f.mutations.length, 0);
        await f.replace(); await f.page.waitForURL(`**/account/requests/${newId}`); await f.page.getByRole('button', { name: 'Check payment status', exact: true }).waitFor();
        assert.equal(f.mutations.length, 1); assert.equal(await f.page.getByRole('button', { name: 'Edit request', exact: true }).count(), 0);
        assert.match(await f.page.locator('main').innerText(), /Payment outcome unknown/);
        f.child({ status: 'pending_approval', paymentStatus: 'paid' }); await f.page.getByRole('button', { name: 'Check payment status', exact: true }).click(); await f.page.getByRole('button', { name: 'Edit request', exact: true }).waitFor();
        f.child({ status: 'confirmed', paymentStatus: 'paid' }); await f.page.reload({ waitUntil: 'networkidle' }); assert.equal(await f.page.getByRole('button', { name: 'Edit request', exact: true }).count(), 0);
        await f.open(); await f.page.getByRole('link', { name: 'View replacement request' }).click(); await f.page.waitForURL(`**/${newId}`); assert.equal(f.mutations.length, 1);
      });
      await run('approval-first conflict preserves draft and shows approved original', { mode: 'approval-first' }, async f => {
        await f.open(); await f.edit(); await f.page.getByLabel('Request note (optional)').fill('Preserve approval conflict draft'); await f.review(); await f.replace();
        await f.page.getByText(/Owner already approved the original request/).waitFor(); assert.equal(await f.page.getByLabel('Request note (optional)').inputValue(), 'Preserve approval conflict draft');
        assert.match(await f.page.locator('main').innerText(), /Booking confirmed/); assert.equal(await f.page.getByRole('button', { name: /^Replace request · confirm/ }).count(), 0);
        await f.page.reload({ waitUntil: 'networkidle' }); assert.equal(await f.page.getByLabel('Request note (optional)').inputValue(), 'Preserve approval conflict draft'); assert.equal(f.mutations.length, 1);
      });
      await run('unknown outcome exact retry survives refresh, logout and identity switch', { mode: 'unknown-committed' }, async f => {
        await f.open(); await f.edit(); await f.page.getByLabel('Request note (optional)').fill('Frozen private draft'); await f.page.getByLabel('New request refund choice').selectOption('wallet'); await f.review(); await f.replace();
        await f.page.getByRole('button', { name: 'Retry saved replacement', exact: true }).waitFor(); const exact = f.mutations[0].body;
        f.identity(null); await f.page.reload({ waitUntil: 'networkidle' }); assert.equal(await f.page.getByLabel('Request note (optional)').count(), 0);
        f.identity(owner); await f.page.reload({ waitUntil: 'networkidle' }); assert.doesNotMatch(await f.page.locator('main').innerText(), /Frozen private draft/); assert.equal(await f.page.getByRole('button', { name: 'Retry saved replacement', exact: true }).count(), 0);
        f.identity(renter); await f.page.reload({ waitUntil: 'networkidle' }); await f.page.getByRole('button', { name: 'Retry saved replacement', exact: true }).waitFor(); assert.equal(await f.page.getByLabel('Request note (optional)').inputValue(), 'Frozen private draft'); assert.equal(await f.page.getByLabel('Request note (optional)').isDisabled(), true);
        f.mode('success'); await f.page.getByRole('button', { name: 'Retry saved replacement', exact: true }).click(); await f.page.waitForURL(`**/${newId}`); assert.equal(f.mutations[1].body, exact);
      });
      await run('committed unknown then stale-cookie account_changed preserves exact frozen retry', { mode: 'unknown-committed' }, async f => {
        await f.open(); await f.edit(); await f.page.getByLabel('Request note (optional)').fill('Keep frozen across account_changed'); await f.review(); await f.replace();
        await f.page.getByRole('button', { name: 'Retry saved replacement', exact: true }).waitFor();
        const exact = f.mutations[0].body;
        const storageKey = `request-replacement:v1:${renter.id}:${oldId}`;
        const storedBefore = await f.page.evaluate(key => JSON.parse(sessionStorage.getItem(key)).attempt, storageKey);
        // No reload/session refresh: only the server's cookie identity changes.
        f.identity(owner); await f.page.getByRole('button', { name: 'Retry saved replacement', exact: true }).click();
        await f.page.getByText('Sign in to the original renter account to retry the exact saved replacement. Its outcome has not been discarded.').waitFor();
        assert.equal(f.mutations[1].body, exact);
        assert.equal(await f.page.getByLabel('Request note (optional)').isDisabled(), true);
        assert.equal(await f.page.getByRole('button', { name: 'Review new quote', exact: true }).count(), 0);
        const storedAfter = await f.page.evaluate(key => JSON.parse(sessionStorage.getItem(key)).attempt, storageKey);
        assert.deepEqual(storedAfter, storedBefore, '409 identity rejection cannot resolve the earlier unknown attempt');
        f.identity(renter); await f.page.getByRole('button', { name: 'Retry saved replacement', exact: true }).click();
        await f.page.waitForURL(`**/${newId}`); assert.equal(f.mutations[2].body, exact); assert.equal(f.mutations.length, 3);
      });
      for (const mode of ['price-changed', 'wallet-changed']) await run(`${mode}: preserves draft, explicit new review required`, { mode }, async f => {
        await f.open(); await f.edit(); await f.page.getByLabel('Request note (optional)').fill('Keep on quote conflict'); await f.review(); await f.replace(); await f.page.getByText(/Your draft is preserved/).waitFor();
        assert.equal(await f.page.getByLabel('Request note (optional)').inputValue(), 'Keep on quote conflict'); assert.equal(await f.page.getByRole('button', { name: /^Replace request · confirm/ }).count(), 0); assert.equal(f.mutations.length, 1);
        await f.review(); if (mode === 'price-changed') assert.match(await f.page.locator('section[aria-label="Review replacement"], div[aria-label="Review replacement"]').innerText(), /400/);
        assert.equal(f.mutations.length, 1); await f.replace(); await f.page.waitForURL(`**/${newId}`); assert.notEqual(JSON.parse(f.mutations[0].body).request.requestId, JSON.parse(f.mutations[1].body).request.requestId);
      });
      for (const opts of [{ identity: owner }, { booking: { status: 'pending_payment', paymentStatus: 'unknown' } }, { booking: { status: 'confirmed' } }, { booking: { holdExpiresAt: '2020-01-01T00:00:00.000Z' } }]) await run(`no edit ${JSON.stringify(opts)}`, opts, async f => { await f.open(); assert.equal(await f.page.getByRole('button', { name: 'Edit request', exact: true }).count(), 0); assert.equal(f.mutations.length, 0); });
      for (const status of ['pending_approval', 'declined', 'cancelled']) await run(`owner privacy ${status}: no renter funding or refund split`, { identity: owner, booking: { status, originalRefundOre: 7000, walletReturnedOre: 3000, refundPreference: 'original' } }, async f => {
        await f.open(); const text = await f.page.locator('main').textContent();
        assert.doesNotMatch(text, /Swish|wallet|Original refund choice|Returned to|Original-source refund|Payment and refund details/i);
        assert.equal(await f.page.locator('main details').count(), 0);
        assert.equal(await f.page.getByRole('button', { name: 'Edit request', exact: true }).count(), 0);
        assert.equal(f.mutations.length, 0);
      });
      await run('missing live price blocks review, never falls back to stored price', { price: null }, async f => { await f.open(); await f.edit(); await f.page.getByRole('button', { name: 'Review new quote', exact: true }).click(); await f.page.getByText(/current price is unavailable/).waitFor(); assert.equal(await f.page.getByRole('button', { name: /^Replace request · confirm/ }).count(), 0); assert.equal(f.mutations.length, 0); });
      await run('wallet opt-in old funding projection + cancel preserves historical request', { booking: { refundPreference: 'wallet' } }, async f => {
        await f.open(); await f.edit(); await f.review(); assert.match(await f.page.locator('main').innerText(), /Projected after original return:.*150/);
        await f.page.getByRole('button', { name: 'Cancel request', exact: true }).click(); await f.page.getByRole('button', { name: 'Confirm cancellation', exact: true }).click(); await f.page.getByText(/Request cancelled/).waitFor(); assert.equal(f.mutations.length, 1); assert.match(f.mutations[0].ep, /cancel$/);
      });
    }
    assert.deepEqual(violations, []); console.log(JSON.stringify({ passed: results.length, cases: results, externalOrUnmocked: violations.length }, null, 2));
  } finally { if (browser) await browser.close(); if (preview) preview.kill('SIGTERM'); await new Promise(r => api.close(r)); }
})().catch(e => { console.error(e); console.error(logs.slice(-4000)); if (preview) preview.kill('SIGTERM'); api.close(); process.exitCode = 1; });
