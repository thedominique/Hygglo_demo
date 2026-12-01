/* Isolated failure/retry browser QA. Build web --webpack first. No live API/payment/AI.
 * PLAYWRIGHT_MODULE=... CHROME_PATH=... node apps/web/qa/failure-retry.cjs
 * QA_PORT=5150 QA_API_PORT=5151 QA_OUTPUT=./test-results/failure-retry
 */
const assert = require('node:assert/strict');
const http = require('node:http');
const path = require('node:path');
const fs = require('node:fs');
const { spawn } = require('node:child_process');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright-core');
const root = path.resolve(__dirname, '../../..'), base = `http://127.0.0.1:${process.env.QA_PORT || 5150}`;
const out = path.resolve(process.env.QA_OUTPUT || path.join(root, 'test-results/failure-retry'));
const renter = { id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', name: 'Fixture Renter', email: 'renter@demo.example' };
const owner = { id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', name: 'Fixture Owner' };
const listingId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const ids = ['dddddddd-dddd-4ddd-8ddd-dddddddddddd', 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee'];
const tokens = ['a'.repeat(64), 'b'.repeat(64)];
const listing = { id: listingId, title: 'Fixture camera', description: 'Fictional isolated checkout test.', category: 'tools', city: 'Stockholm', dailyPriceSek: 270, owner };
const violations = []; let preview, browser, logs = '', passed = 0;
const api = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://fixture'); const reply = value => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(value)); };
  if (req.method === 'GET') {
    if (url.pathname === '/v1/wallet') return reply({ balanceOre: 0, entries: [], payouts: [], payoutAvailable: false, maxPayoutOre: 100000 });
    if (url.pathname === '/v1/categories') return reply({ items: [{ slug: 'tools', name: 'Tools' }] });
    if (url.pathname === '/v1/listings') return reply({ items: [listing], total: 1 });
    if (url.pathname === `/v1/listings/${listingId}`) return reply(listing);
    if (url.pathname === '/v1/catalogue') return reply({ items: [listing], total: 1, nextOffset: null, cities: ['Stockholm'], nextAvailable: {}, ranking: { source: 'none', completedRentals: 0 } });
  }
  violations.push(`server ${req.method} ${url.pathname}`); res.writeHead(503); res.end('{"error":{"code":"fixture","message":"No live API"}}');
});
async function start() {
  await new Promise(r => api.listen(Number(process.env.QA_API_PORT || 5151), '127.0.0.1', r));
  preview = spawn(process.execPath, [path.join(root, 'node_modules/next/dist/bin/next'), 'start', '--hostname', '127.0.0.1', '--port', new URL(base).port], { cwd: path.join(root, 'apps/web'), env: { ...process.env, API_BASE_URL: `http://127.0.0.1:${api.address().port}`, NEXT_TELEMETRY_DISABLED: '1' } });
  preview.stdout.on('data', b => logs += b); preview.stderr.on('data', b => logs += b);
  for (let i = 0; i < 150; i++) { if (preview.exitCode !== null) throw new Error(logs); try { if (/Ready in/.test(logs) && (await fetch(base + '/healthz')).ok) return; } catch {} await new Promise(r => setTimeout(r, 100)); }
  throw new Error(logs);
}
function booking(body, id) { return { id, listingId, listingTitle: listing.title, renter, owner, startDate: body.startDate, endDate: body.endDate, days: 1, dailyPriceSek: 270, totalPriceSek: 270, totalOre: 27000, walletAppliedOre: 0, swishAmountOre: 27000, walletReturnedOre: 0, fundingSource: 'swish', status: 'pending_payment', paymentStatus: 'pending', paymentFlow: 'qr', paymentChoice: null, environment: 'mss', payment: null, ownerCredited: false, note: body.note || null, approvedAt: null, holdExpiresAt: '2030-12-02T12:00:00.000Z', createdAt: '2030-12-01T12:00:00.000Z', financialPolicyVersion: 'original-source-v1', refundPreference: body.refundPreference || 'original' }; }
async function fixture(width, theme, mode = '') {
  const contexts = [], errors = [], posts = [], mints = [], records = new Map(); let retryPhase = false, unknownSent = false, freshReads = 0;
  const ctx = await browser.newContext({ viewport: { width, height: width === 390 ? 844 : 1000 }, screen: { width, height: width === 390 ? 844 : 1000 }, isMobile: width < 640, hasTouch: width < 640, reducedMotion: 'reduce', colorScheme: theme, serviceWorkers: 'block' }); contexts.push(ctx);
  async function install(context) {
    await context.addInitScript(t => document.addEventListener('DOMContentLoaded', () => { document.documentElement.dataset.theme = t; }), theme);
    await context.route('**/*', async route => {
      const req = route.request(), url = new URL(req.url()), method = req.method();
      const reply = (v, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(v) });
      if (/^fonts\.(googleapis|gstatic)\.com$/.test(url.hostname)) return route.fulfill({ body: '', contentType: 'text/css' });
      if (url.origin !== base) { violations.push('external ' + url.origin); return route.abort(); }
      if (!url.pathname.startsWith('/api/')) return route.continue();
      const ep = url.pathname.replace('/api/market', '');
      if (ep === '/auth/session') return reply({ user: renter });
      if (ep === '/wallet') return reply({ balanceOre: 0, entries: [], payouts: [], payoutAvailable: false, maxPayoutOre: 100000 });
      if (ep.endsWith('/availability')) {
        if (retryPhase) { freshReads++; if (mode === 'delay' || mode === 'unmount') await new Promise(r => setTimeout(r, 450)); }
        return reply({ listingId, owner, blocked: mode === 'dates' && retryPhase ? [{ startDate: '2030-12-01', endDate: '2030-12-01' }] : [], today: '2030-12-01', maxDate: '2031-12-01', checkoutAvailable: true, checkoutMaxTotalSek: 1000, dailyPriceSek: mode === 'quote' && retryPhase ? 271 : 270 });
      }
      if (ep === '/bookings' && method === 'POST') {
        const body = req.postDataJSON(); posts.push(body); assert.equal(req.headers()['x-demo-expected-user'], renter.id); assert.equal(body.expectedTotalOre, 27000); assert(!('paymentScenario' in body));
        if (mode === 'unknown-post' && posts.length === 2 && !unknownSent) { unknownSent = true; return reply({ error: { code: 'request_uncertain', message: 'Fixture lost response' } }, 503); }
        const id = posts.length === 1 ? ids[0] : ids[1]; const result = booking(body, id); records.set(id, result); return reply(result, 201);
      }
      if (ep === '/bookings') return reply({ items: [...records.values()] });
      const found = ep.match(/^\/bookings\/([^/]+)(?:\/(.+))?$/);
      if (found) {
        const item = records.get(found[1]); assert(item, 'known fixture request');
        if (found[2] === 'payment-challenge') { mints.push(found[1]); const index = ids.indexOf(found[1]); return reply({ token: tokens[index], amountOre: 27000, expiresAt: new Date(Date.now() + 600000).toISOString(), status: 'waiting', scenario: null }); }
        if (!found[2]) {
          if (retryPhase && mode === 'auth') return reply({ error: { code: 'account_changed', message: 'Sign in to the original account.' } }, 401);
          if (retryPhase && mode === 'changed-status') return reply({ ...item, status: 'pending_payment', paymentStatus: 'unknown' });
          return reply(item);
        }
      }
      if (ep === '/booking-payment-challenges/inspect' || ep === '/booking-payment-challenges/resolve') {
        const body = req.postDataJSON(), index = tokens.indexOf(body.token); assert(index >= 0);
        const item = records.get(ids[index]); assert(item);
        return reply({ amountOre: 27000, expiresAt: new Date(Date.now() + 600000).toISOString(), status: item.paymentStatus === 'failed' ? 'failed' : 'waiting', scenario: item.paymentChoice });
      }
      if (url.pathname === '/api/currency') return reply({ error: { code: 'fixture', message: 'SEK fallback' } }, 503);
      if (ep === '/profile-location') return reply({ manualCity: null, deviceCity: null, city: null, source: 'none', confidence: 'none', evidenceCount: 0, mismatch: false, cities: ['Stockholm'] });
      if (method === 'GET') return reply({ items: [] });
      violations.push(`browser ${method} ${ep}`); return reply({ error: { code: 'fixture_blocked', message: 'No unmocked writes' } }, 501);
    });
  }
  await install(ctx); const page = await ctx.newPage(); page.setDefaultTimeout(12000); page.on('pageerror', e => errors.push(e.message)); await page.clock.install();
  const dialog = page.getByRole('dialog');
  async function open() {
    await page.goto(`${base}/listings/${listingId}`, { waitUntil: 'networkidle' });
    if (width < 1024) await page.locator('.hd-mbar').getByRole('button').click();
    const day = (width < 1024 ? dialog : page).getByRole('button', { name: /^Sun, 1 Dec 2030,/ }).filter({ visible: true }); await day.click();
    await (width < 1024 ? dialog : page).getByRole('button', { name: 'Request to rent', exact: true }).filter({ visible: true }).click();
    await dialog.getByRole('button', { name: 'Swish', exact: true }).click(); { const input = dialog.getByLabel('Demo mobile number', { exact: true }); if (await page.evaluate(() => matchMedia('(pointer: coarse)').matches && matchMedia('(hover: none)').matches && Math.min(screen.width, screen.height) <= 500)) await input.fill('0701234567'); else { assert(await input.isHidden() || await input.count() === 0, 'non-phone hides Demo mobile number'); assert(await dialog.locator('[data-payment-submit]').isEnabled(), 'non-phone Swish Pay enables on selection'); } }
    await dialog.getByLabel('Message to the owner (optional)').fill('Reviewed fixture note'); await dialog.locator('[data-payment-submit]').click(); await dialog.locator('[data-payment-qr]').waitFor();
  }
  async function fail() { Object.assign(records.get(ids[0]), { status: 'payment_failed', paymentStatus: 'failed', paymentChoice: 'error' }); await page.clock.runFor(8001); await dialog.getByRole('heading', { name: 'Payment failed', exact: true }).waitFor(); }
  async function phone(index = 0) { const c = await browser.newContext({ viewport: { width: 390, height: 844 }, screen: { width: 390, height: 844 }, isMobile: true, hasTouch: true, colorScheme: theme, reducedMotion: 'reduce' }); contexts.push(c); await install(c); const p = await c.newPage(); p.on('pageerror', e => errors.push(e.message)); await p.goto(`${base}/pay#token=${tokens[index]}`, { waitUntil: 'networkidle' }); return p; }
  return { page, dialog, open, fail, phone, posts, mints, records, retry() { retryPhase = true; }, reads: () => freshReads, async close() { for (const c of contexts) await c.close(); assert.deepEqual(errors, []); } };
}
(async () => {
  fs.mkdirSync(out, { recursive: true }); await start(); browser = await chromium.launch({ executablePath: process.env.CHROME_PATH, headless: true });
  try {
    for (const width of (process.env.QA_WIDTHS || '390,1280').split(',').map(Number)) for (const theme of (process.env.QA_THEMES || 'light,dark').split(',')) {
      const run = async (name, mode, fn) => { if (process.env.QA_CASE && !new RegExp(process.env.QA_CASE).test(name)) return; const f = await fixture(width, theme, mode); try { await fn(f); assert(await f.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)); passed++; console.log(`PASS ${width}-${theme}: ${name}`); } finally { await f.close(); } };
      await run('failed card, doubleclick one fresh QR, old phone stays failed, guarded close', 'delay', async f => {
        await f.open(); await f.fail(); const oldQr = await f.page.evaluate(() => JSON.stringify(sessionStorage));
        await f.page.screenshot({ path: path.join(out, `${width}-${theme}-checkout-failed.png`) });
        const p = await f.phone(); await p.getByRole('heading', { name: 'Payment failed', exact: true }).waitFor(); assert.equal(await p.getByRole('button', { name: 'Try again', exact: true }).count(), 0); assert.match(await p.locator('main').innerText(), /Return to checkout to try again\./);
        await p.screenshot({ path: path.join(out, `${width}-${theme}-phone-failed.png`), fullPage: true });
        f.retry(); await f.dialog.getByRole('button', { name: 'Try again', exact: true }).evaluate(el => { el.click(); el.click(); }); await f.dialog.locator('[data-payment-qr]').waitFor();
        assert.equal(f.posts.length, 2); assert.notEqual(f.posts[0].requestId, f.posts[1].requestId); assert.equal(f.posts[1].note, f.posts[0].note); assert.deepEqual(f.mints, ids);
        assert.notEqual(await f.page.evaluate(() => JSON.stringify(sessionStorage)), oldQr);
        await p.reload({ waitUntil: 'networkidle' }); await p.getByRole('heading', { name: 'Payment failed', exact: true }).waitFor(); assert.equal(f.records.get(ids[1]).paymentChoice, null); assert.equal(f.records.get(ids[1]).status, 'pending_payment');
        await f.dialog.getByRole('button', { name: 'Close', exact: true }).click(); await f.dialog.getByRole('alertdialog').waitFor(); await f.dialog.getByRole('button', { name: 'Keep waiting', exact: true }).click(); assert.equal(f.posts.length, 2);
      });
      await run('Payment options only reviews and fresh reopen never pays', '', async f => {
        await f.open(); await f.fail(); await f.dialog.getByRole('button', { name: 'Payment options', exact: true }).click(); await f.dialog.getByRole('heading', { name: 'Choose payment', exact: true }).waitFor(); assert(await f.dialog.locator('[data-payment-submit]').isDisabled()); assert.equal(f.posts.length, 1); assert.equal(await f.dialog.getByLabel('Demo mobile number', { exact: true }).inputValue(), '');
        await f.page.reload({ waitUntil: 'networkidle' }); assert.equal(f.posts.length, 1); assert.equal(f.mints.length, 1);
      });
      await run('terminal failure reload creates no attempt', '', async f => { await f.open(); await f.fail(); await f.page.reload({ waitUntil: 'networkidle' }); assert.equal(f.posts.length, 1); assert.equal(f.mints.length, 1); assert.equal(await f.page.getByRole('button', { name: 'Try again', exact: true }).count(), 0); });
      for (const mode of ['quote', 'dates', 'auth', 'changed-status']) await run(`safe retry blocks ${mode} drift`, mode, async f => {
        await f.open(); await f.fail(); f.retry(); await f.dialog.getByRole('button', { name: 'Try again', exact: true }).click(); await f.dialog.getByText(mode === 'quote' ? /Payment details changed/ : mode === 'dates' ? /These dates are no longer available/ : mode === 'auth' ? /Sign in to the original account\./ : /Payment status changed/).first().waitFor(); assert.equal(f.posts.length, 1); assert.equal(f.mints.length, 1);
        if (mode === 'changed-status') assert.equal(await f.dialog.getByRole('button', { name: 'Try again', exact: true }).count(), 0);
      });
      await run('unknown retry POST preserves one new immutable request', 'unknown-post', async f => {
        await f.open(); await f.fail(); f.retry(); await f.dialog.getByRole('button', { name: 'Try again', exact: true }).click(); await f.dialog.getByRole('button', { name: 'Retry the same request', exact: true }).waitFor(); assert.equal(f.posts.length, 2); assert.notEqual(f.posts[0].requestId, f.posts[1].requestId); assert.equal(await f.dialog.getByRole('button', { name: 'Try again', exact: true }).count(), 0);
        await f.dialog.getByRole('button', { name: 'Retry the same request', exact: true }).click(); await f.dialog.locator('[data-payment-qr]').waitFor(); assert.equal(f.posts.length, 3); assert.deepEqual(f.posts[2], f.posts[1]);
      });
      await run('unmount during retry validation cannot POST', 'unmount', async f => {
        await f.open(); await f.fail(); f.retry(); await f.dialog.getByRole('button', { name: 'Try again', exact: true }).click(); await f.page.goto(`${base}/pay`, { waitUntil: 'networkidle' }); await f.page.waitForTimeout(600); assert.equal(f.posts.length, 1);
      });
      await run('processing and UNKNOWN never show new-attempt retry', '', async f => {
        await f.open(); const b = f.records.get(ids[0]); Object.assign(b, { paymentChoice: 'success', paymentStatus: 'unknown' }); await f.page.clock.runFor(8001); await f.dialog.getByText('Payment outcome unknown', { exact: true }).waitFor(); assert.equal(await f.dialog.getByRole('button', { name: 'Try again', exact: true }).count(), 0); assert.equal(await f.dialog.getByRole('button', { name: 'Payment options', exact: true }).count(), 0); assert.equal(f.posts.length, 1);
      });
    }
  } finally { await browser?.close(); preview?.kill(); await new Promise(r => api.close(r)); }
  assert.deepEqual(violations, []); console.log(`failure-retry: ${passed} passed; violations=0; screenshots=${out}`);
})().catch(e => { console.error(e); preview?.kill(); api.close(); process.exitCode = 1; });
