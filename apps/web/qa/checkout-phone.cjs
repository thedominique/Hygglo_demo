/* Browser QA: demo mobile number is phone-only and stays above an on-screen keyboard.
 * Own fixtures: loopback API on QA_API_PORT (5481), Next on QA_PORT (5480); /api/market is intercepted in the browser,
 * every mutation is blocked/fixture. No live data, payments or AI.
 * KEYBOARD IS EMULATED (a shrunken visualViewport / viewport), NOT a physical phone keyboard.
 * PLAYWRIGHT_MODULE=... CHROME_PATH=... node apps/web/qa/checkout-phone.cjs   (QA_PRODUCTION=1 uses an existing build via next start)
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright-core');
const { availabilitySchema } = require('@demo/contracts');
const root = path.resolve(__dirname, '../../..');
const out = path.resolve(process.env.QA_OUTPUT || path.join(root, '.local/checkout-phone')); fs.mkdirSync(out, { recursive: true });
const port = Number(process.env.QA_PORT || 5480), apiPort = Number(process.env.QA_API_PORT || 5481);
const base = `http://127.0.0.1:${port}`;
const anna = { id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', name: 'Anna Lind', email: 'anna@demo.example' };
const owner = { id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', name: 'Fictional Owner', email: 'owner@demo.example' };
const listing = { id: '20000000-0000-4000-8000-000000000001', title: 'Fictional drill', description: 'A fictional drill for QA.', category: 'tools', city: 'Stockholm', dailyPriceSek: 300, owner, revision: 1, hasPhoto: false, photoCount: 0, availableFrom: null, availableUntil: null };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const api = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x'); res.setHeader('Content-Type', 'application/json');
  if (req.method !== 'GET') { res.statusCode = 501; return res.end('{}'); }
  if (u.pathname === '/v1/categories') return res.end(JSON.stringify({ items: [{ slug: 'tools', name: 'Tools' }] }));
  if (u.pathname === `/v1/listings/${listing.id}`) return res.end(JSON.stringify(listing));
  if (u.pathname === '/v1/catalogue') return res.end(JSON.stringify({ items: [], total: 0, cities: [], nextOffset: null }));
  res.statusCode = 404; res.end('{"error":{"code":"fixture","message":"fixture"}}');
});
let web, logs = '', failed = 0, mutations = [];
async function start() {
  await new Promise(r => api.listen(apiPort, '127.0.0.1', r));
  web = spawn(process.execPath, [path.join(root, 'node_modules/next/dist/bin/next'), ...(process.env.QA_PRODUCTION === '1' ? ['start'] : ['dev', '--webpack']), '--hostname', '127.0.0.1', '--port', String(port)], { cwd: path.join(root, 'apps/web'), env: { ...process.env, API_BASE_URL: `http://127.0.0.1:${apiPort}`, NEXT_TELEMETRY_DISABLED: '1' }, stdio: ['ignore', 'pipe', 'pipe'] });
  web.stdout.on('data', c => { logs += c; }); web.stderr.on('data', c => { logs += c; });
  for (let i = 0; i < 300; i++) { if (web.exitCode !== null) throw Error(logs); try { if ((await fetch(base + '/healthz')).ok) return; } catch {} await sleep(200); }
  throw Error('Next did not start: ' + logs);
}
const fulfill = (route, data, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(data) });
// iOS-style keyboard: layout viewport unchanged, window.visualViewport shrinks. Installed before page scripts.
const fakeVV = () => {
  const t = new EventTarget(); const s = { width: innerWidth, height: innerHeight, offsetTop: 0, offsetLeft: 0, pageTop: 0, pageLeft: 0, scale: 1 };
  const vv = Object.assign(t, s); Object.defineProperty(window, 'visualViewport', { value: vv, configurable: true });
  window.__vvListeners = () => vv.__n || 0; const add = t.addEventListener.bind(t), rem = t.removeEventListener.bind(t);
  vv.__n = 0; vv.addEventListener = (...a) => { vv.__n++; add(...a); }; vv.removeEventListener = (...a) => { vv.__n--; rem(...a); };
  window.__setKeyboard = h => { vv.height = innerHeight - h; vv.dispatchEvent(new Event('resize')); };
};
async function scenario(browser, { name, width, height, phone, reduce = false, kind = 'swish', android = false }) {
  const context = await browser.newContext({ viewport: { width, height }, isMobile: phone, hasTouch: phone, deviceScaleFactor: phone ? 3 : 1, reducedMotion: reduce ? 'reduce' : 'no-preference', serviceWorkers: 'block' });
  if (phone && !android) await context.addInitScript(fakeVV);
  const page = await context.newPage(); page.setDefaultTimeout(10000);
  await context.route('**/api/**', async route => {
    const req = route.request(), url = new URL(req.url()), method = req.method();
    if (!url.pathname.startsWith('/api/market/')) return ['GET', 'HEAD'].includes(method) ? route.continue() : fulfill(route, {}, 501);
    const ep = url.pathname.slice('/api/market'.length);
    if (ep === '/auth/session') return fulfill(route, { user: anna });
    if (ep.endsWith('/availability')) return fulfill(route, availabilitySchema.parse({ listingId: listing.id, owner, blocked: [], today: '2026-11-27', maxDate: '2027-02-27', checkoutAvailable: true, checkoutMaxTotalSek: 1000 }));
    if (ep === '/wallet') return fulfill(route, { balanceOre: kind === 'full' ? 500000 : kind === 'mixed' ? 10000 : 0, entries: [], payouts: [], payoutAvailable: false, maxPayoutOre: 100000 });
    if (!['GET', 'HEAD'].includes(method)) { mutations.push(`${method} ${ep}`); return fulfill(route, { error: { code: 'qa_blocked', message: 'blocked' } }, 501); }
    return fulfill(route, { items: [] });
  });
  const dialog = page.getByRole('dialog');
  await page.goto(`${base}/listings/${listing.id}`, { waitUntil: 'load' });

  const day = () => page.getByRole('button', { name: /^Fri, 27 Nov 2026,/ }).filter({ visible: true });
  if (phone) await page.locator('.hd-mbar').getByRole('button').click();
  await day().waitFor(); await day().click(); await day().click();
  if (!phone) await page.getByRole('button', { name: /^Request to rent$/ }).filter({ visible: true }).first().click();
  await dialog.waitFor();
  const go = dialog.getByRole('button', { name: 'Request to rent', exact: true }); if (await go.isVisible().catch(() => false)) await go.click();
  const next = dialog.getByRole('button', { name: 'Continue to payment', exact: true }); if (await next.isVisible().catch(() => false)) await next.click();
  const method = n => dialog.getByRole('group', { name: 'Payment method' }).getByRole('button', { name: n, exact: true });
  const input = dialog.getByLabel('Demo mobile number');
  await method(kind === 'mixed' ? 'Wallet' : 'Swish').or(method('Wallet')).first().waitFor();
  if (kind === 'full') await method('Wallet').click(); else if (kind === 'mixed') await method('Wallet').click(); else await method('Swish').click();
  return { page, context, dialog, input, mode: name };
}
async function check(name, fn) { try { await fn(); console.log('PASS', name); } catch (e) { failed++; console.log('FAIL', name, String(e.message).replace(/\s+/g, ' ').slice(0, 400)); } }
const pay = d => d.getByRole('button', { name: /^Pay( with (Swish|wallet))?$/ });
async function visibleInKeyboard(s, kb) {
  const { page, dialog, input } = s;
  const before = await page.evaluate(() => scrollY);
  await input.evaluate(el => el.blur());
  assert.equal(await page.evaluate(() => document.activeElement && document.activeElement.getAttribute('name')), null, 'phone input is not focused until tapped');
  const baseN = await page.evaluate(() => window.__vvListeners());
  await input.tap(); await input.evaluate(el => el === document.activeElement || Promise.reject(Error('not focused')));
  await page.evaluate(h => window.__setKeyboard(h), kb);
  assert((await page.evaluate(() => window.__vvListeners())) > baseN, 'listeners attached while focused');
  const innerH = await page.evaluate(() => innerHeight);
  const dbg = () => page.evaluate(() => { const i = document.querySelector('input[name="demo-mobile"]').getBoundingClientRect(), d = document.querySelector('dialog[open]'); const r = d.getBoundingClientRect(); return JSON.stringify({ ih: innerHeight, vvh: visualViewport.height, in: [i.top, i.bottom], dlg: [r.top, r.bottom], kb: d.getAttribute('data-keyboard'), st: d.scrollTop, sh: d.scrollHeight, ch: d.clientHeight, n: window.__vvListeners() }); });
  await page.waitForFunction(({ vvh }) => { const r = document.querySelector('input[name="demo-mobile"]').getBoundingClientRect(); const d = document.querySelector('dialog[open]').getBoundingClientRect(); return r.bottom <= vvh - 8 && r.top >= 0 && d.bottom <= vvh + 1; }, { vvh: innerH - kb }).catch(async e => { throw Error('state ' + await dbg()); });
  const r = await input.boundingBox(); assert(r.y + r.height <= innerH - kb, `input bottom ${r.y + r.height} vs ${innerH - kb}`);
  assert.equal(await page.evaluate(() => scrollY), before, 'page did not scroll');
  await dialog.screenshot({ path: path.join(out, `${s.mode}.png`), animations: 'allow' });
  // cleanup: blur removes listeners and keyboard fitting
  await input.evaluate(el => el.blur());
  await page.waitForFunction(n => !document.querySelector('dialog').hasAttribute('data-keyboard') && window.__vvListeners() === n, baseN);
}
(async () => {
  await start();
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH, headless: true });
  try {
    for (const reduce of [false, true]) {
      const m = reduce ? 'reduce' : 'motion';
      let s = await scenario(browser, { name: `desktop-wide-${m}`, width: 1280, height: 900, phone: false, reduce });
      await check(`desktop wide ${m}: no phone field, Pay not blocked`, async () => { assert.equal(await s.dialog.getByLabel('Demo mobile number').count(), 0); await pay(s.dialog).waitFor(); assert.equal(await pay(s.dialog).isEnabled(), true); });
      await s.context.close();
      s = await scenario(browser, { name: `desktop-narrow-${m}`, width: 390, height: 844, phone: false, reduce });
      await check(`narrow desktop with mouse ${m}: no phone field, Pay not blocked`, async () => { assert.equal(await s.dialog.getByLabel('Demo mobile number').count(), 0); assert.equal(await pay(s.dialog).isEnabled(), true); });
      await s.context.close();
      for (const [w, h, o] of [[390, 844, 'portrait'], [844, 390, 'landscape']]) {
        s = await scenario(browser, { name: `phone-${o}-${m}`, width: w, height: h, phone: true, reduce });
        await check(`phone ${o} ${m}: tel numeric field, Pay blocked until valid`, async () => {
          await s.input.waitFor();
          assert.equal(await s.input.getAttribute('type'), 'tel'); assert.equal(await s.input.getAttribute('inputmode'), 'numeric');
          assert.equal(await pay(s.dialog).isEnabled(), false);
          await s.input.fill('070 123 45 67'); await s.input.evaluate(el => el.blur()); assert.equal(await s.input.inputValue(), '0701234567'); assert.equal(await pay(s.dialog).isEnabled(), true);
          await s.input.fill(''); assert.equal(await pay(s.dialog).isEnabled(), false);
        });
        await check(`phone ${o} ${m}: focused input stays above emulated keyboard`, () => visibleInKeyboard(s, o === 'portrait' ? 340 : 200));
        if (reduce) await check('reduced motion: reveal has no transition', async () => { assert.equal(await s.dialog.locator('[data-checkout-reveal="phone"]').evaluate(el => getComputedStyle(el).transitionDuration), '0s'); });
        await s.context.close();
      }
      s = await scenario(browser, { name: `phone-mixed-${m}`, width: 390, height: 844, phone: true, reduce, kind: 'mixed' });
      await check(`wallet + Swish remainder ${m}: phone field and keyboard visibility`, async () => { await s.input.waitFor(); await visibleInKeyboard(s, 340); });
      await s.context.close();
      s = await scenario(browser, { name: `phone-full-wallet-${m}`, width: 390, height: 844, phone: true, reduce, kind: 'full' });
      await check(`full wallet ${m}: no phone field shown, Pay enabled`, async () => { await s.dialog.locator('[data-checkout-reveal="phone"]').waitFor({ state: 'hidden' }).catch(() => {}); assert.equal(await s.dialog.locator('input[name="demo-mobile"]:visible').count(), 0); assert.equal(await pay(s.dialog).isEnabled(), true); });
      await s.context.close();
    }
    // Android-style: the layout viewport itself shrinks.
    const s = await scenario(browser, { name: 'phone-android-resize', width: 390, height: 844, phone: true, android: true });
    await check('android-style layout resize keeps input visible', async () => {
      await s.input.tap(); await s.page.setViewportSize({ width: 390, height: 500 });
      await s.page.waitForFunction(() => { const r = document.querySelector('input[name="demo-mobile"]').getBoundingClientRect(); const d = document.querySelector('dialog[open]').getBoundingClientRect(); return r.bottom <= innerHeight - 8 && r.top >= 0 && d.bottom <= innerHeight + 1; });
    });
    await s.context.close();
    await check('no mutations / no phone number transmitted', async () => assert.deepEqual(mutations, []));
  } finally { await browser.close(); web.kill(); api.close(); }
  console.log(failed ? `${failed} FAILED` : 'ALL PASSED'); process.exit(failed ? 1 : 0);
})().catch(e => { console.error(e); try { web.kill(); } catch {} process.exit(1); });
