/* Focused QA: demo mobile number input focus styling. Build first: (cwd apps/web) ../../node_modules/.bin/next build --webpack
 * PLAYWRIGHT_MODULE=/path/to/playwright-core CHROME_PATH=/path/to/chrome QA_PORT=5070 QA_API_PORT=5071 node apps/web/qa/phone-input-focus.cjs
 * Fake loopback API, all browser /api calls mocked, every write blocked and counted as a violation. No live session/payment/AI.
 * "before" = same input with the scoped phoneInput class removed (the old cascade). Screenshots: test-results/phone-input-focus/.
 */
const assert = require('node:assert/strict');
const http = require('node:http');
const path = require('node:path');
const fs = require('node:fs');
const { spawn } = require('node:child_process');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright-core');
const root = path.resolve(__dirname, '../../..'), base = `http://127.0.0.1:${process.env.QA_PORT || 5070}`;
const out = path.join(root, 'test-results/phone-input-focus'); fs.mkdirSync(out, { recursive: true });
const renter = { id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', name: 'Fixture Renter', email: 'renter@demo.example' };
const owner = { id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', name: 'Fixture Owner', email: 'owner@demo.example' };
const listingId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const listing = { id: listingId, title: 'Fixture camera', description: 'Fictional item for isolated checkout tests.', category: 'tools', city: 'Stockholm', dailyPriceSek: 270, owner };
const violations = []; let preview, browser, logs = '';
const api = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://fixture'); const reply = v => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(v)); };
  if (req.method === 'GET') {
    if (url.pathname === '/v1/categories') return reply({ items: [{ slug: 'tools', name: 'Tools' }] });
    if (url.pathname === '/v1/listings') return reply({ items: [listing], total: 1 });
    if (url.pathname === `/v1/listings/${listingId}`) return reply(listing);
    if (url.pathname === '/v1/catalogue') return reply({ items: [listing], total: 1, nextOffset: null, cities: ['Stockholm'], nextAvailable: {}, ranking: { source: 'none', completedRentals: 0 } });
  }
  violations.push(`server ${req.method} ${url.pathname}`); res.writeHead(503, { 'Content-Type': 'application/json' }); res.end('{"error":{"code":"fixture","message":"No live API"}}');
});
async function start() {
  await new Promise(r => api.listen(Number(process.env.QA_API_PORT || 5071), '127.0.0.1', r));
  preview = spawn(process.execPath, [path.join(root, 'node_modules/next/dist/bin/next'), 'start', '--hostname', '127.0.0.1', '--port', new URL(base).port], { cwd: path.join(root, 'apps/web'), env: { ...process.env, API_BASE_URL: `http://127.0.0.1:${api.address().port}`, NEXT_TELEMETRY_DISABLED: '1' }, stdio: ['ignore', 'pipe', 'pipe'] });
  preview.stdout.on('data', b => logs += b); preview.stderr.on('data', b => logs += b);
  for (let i = 0; i < 150; i++) { if (preview.exitCode !== null) throw new Error(logs); try { if (/Ready in/.test(logs) && (await fetch(base + '/healthz')).ok) return; } catch {} await new Promise(r => setTimeout(r, 100)); }
  throw new Error('preview did not start\n' + logs);
}
const props = ['borderTopWidth', 'borderTopColor', 'boxShadow', 'outlineStyle', 'outlineWidth', 'outlineColor', 'height', 'borderTopLeftRadius'];
const style = el => { const s = getComputedStyle(el), r = el.getBoundingClientRect(); const o = {}; for (const p of ['borderTopWidth', 'borderTopColor', 'boxShadow', 'outlineStyle', 'outlineWidth', 'outlineColor', 'height']) o[p] = s[p]; o.rect = [r.x, r.y, r.width, r.height].map(Math.round); return o; };
async function run(width, theme, report) {
  const context = await browser.newContext({ viewport: { width, height: 1000 }, reducedMotion: 'reduce', colorScheme: theme, serviceWorkers: 'block', screen: { width, height: 1000 }, isMobile: width < 640, hasTouch: width < 640 });
  await context.addInitScript(t => document.addEventListener('DOMContentLoaded', () => { document.documentElement.dataset.theme = t; }), theme);
  await context.route('**/*', async route => {
    const req = route.request(), url = new URL(req.url()), method = req.method();
    const reply = (v, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(v) });
    if (url.hostname === 'fonts.googleapis.com' || url.hostname === 'fonts.gstatic.com') return route.fulfill({ body: '', contentType: 'text/css' });
    if (url.origin !== base) { violations.push('external ' + url.origin); return route.abort(); }
    if (!url.pathname.startsWith('/api/')) return route.continue();
    const ep = url.pathname.replace('/api/market', '');
    if (method !== 'GET') { violations.push(`browser ${method} ${ep}`); return reply({ error: { code: 'blocked', message: 'No writes' } }, 501); }
    if (ep === '/auth/session') return reply({ user: renter });
    if (ep === '/catalogue') return reply({ items: [listing], total: 1, nextOffset: null, cities: ['Stockholm'], nextAvailable: {}, ranking: { source: 'none', completedRentals: 0 } });
    if (ep === '/wallet') return reply({ balanceOre: 0, entries: [], payouts: [], payoutAvailable: false, maxPayoutOre: 100000 });
    if (ep.endsWith('/availability')) return reply({ listingId, owner, blocked: [], today: '2030-12-01', maxDate: '2031-12-01', checkoutAvailable: true, checkoutMaxTotalSek: 1000, dailyPriceSek: 270 });
    if (url.pathname === '/api/currency') return reply({ error: { code: 'fixture', message: 'SEK fallback' } }, 503);
    if (ep === '/profile-location') return reply({ manualCity: null, deviceCity: null, city: null, source: 'none', confidence: 'none', evidenceCount: 0, mismatch: false, cities: ['Stockholm'] });
    return reply({ items: [] });
  });
  const page = await context.newPage(); page.setDefaultTimeout(10000); const errors = []; page.on('pageerror', e => errors.push(e.message));
  const dialog = page.getByRole('dialog');
  await page.goto(`${base}/listings/${listingId}`, { waitUntil: 'networkidle' });
  if (width < 1024) { await page.locator('.hd-mbar').getByRole('button').click(); await dialog.getByRole('button', { name: /^Sun, 1 Dec 2030,/ }).click(); await dialog.getByRole('button', { name: 'Request to rent', exact: true }).click(); }
  else { await page.getByRole('button', { name: /^Sun, 1 Dec 2030,/ }).filter({ visible: true }).click(); await page.getByRole('button', { name: 'Request to rent', exact: true }).filter({ visible: true }).click(); }
  const swishBtn = dialog.getByRole('button', { name: 'Swish', exact: true }); await swishBtn.click();
  const input = dialog.getByLabel('Demo mobile number', { exact: true });
  if (!(await page.evaluate(() => matchMedia('(pointer: coarse)').matches && matchMedia('(hover: none)').matches && Math.min(screen.width, screen.height) <= 500))) { // desktop: no field at all; Pay enables on selection
    assert(await input.isHidden() || await input.count() === 0, 'desktop never shows Demo mobile number'); assert(await dialog.locator('[data-payment-submit]').isEnabled(), 'desktop Swish Pay enables on selection');
    report.push({ width, theme, desktop: true }); assert.deepEqual(errors, []); await context.close(); return;
  }
  await input.waitFor();
  const cls = await input.evaluate(el => [...el.classList].find(c => /phoneInput/.test(c))); assert(cls, 'scoped phoneInput class present');
  const read = () => input.evaluate(style);
  const shot = async name => { await dialog.screenshot({ path: path.join(out, `${width}-${theme}-${name}.png`) }); };
  const R = {}; const tag = k => R[k] = null;
  // idle
  await page.mouse.move(1, 1); R.idle = await read(); await shot('idle');
  // mouse focus
  await input.click(); assert(await input.evaluate(el => el === document.activeElement)); R.mouse = await read(); await shot('mouse-focus');
  await input.fill('0701234567'); assert.equal(await input.inputValue(), '0701234567'); R.mouseValue = await read();
  // Tab focus: blur by focusing the Swish button then Tab
  await swishBtn.focus(); await page.keyboard.press('Tab');
  const onInput = await input.evaluate(el => el === document.activeElement);
  if (!onInput) { await page.keyboard.press('Tab'); }
  assert(await input.evaluate(el => el === document.activeElement), 'Tab reaches phone input'); assert(await input.evaluate(el => el.matches(':focus-visible')));
  R.tab = await read(); await shot('tab-focus');
  // before (old cascade): drop scoped class
  await input.evaluate((el, c) => el.classList.remove(c), cls); R.beforeTab = await read(); await shot('before-tab-focus'); await input.evaluate((el, c) => el.classList.add(c), cls);
  // invalid
  await input.fill('07012'); assert.equal(await input.getAttribute('aria-invalid'), 'true'); R.invalidFocus = await read(); await shot('invalid-focus');
  await input.evaluate((el, c) => el.classList.remove(c), cls); R.beforeInvalidFocus = await read(); await input.evaluate((el, c) => el.classList.add(c), cls);
  await input.evaluate(el => el.blur()); await page.mouse.move(1, 1); R.invalidBlur = await read(); await input.evaluate((el, c) => el.classList.remove(c), cls); R.beforeInvalidBlur = await read(); await input.evaluate((el, c) => el.classList.add(c), cls);
  // disabled
  await input.evaluate(el => { el.disabled = true; }); R.disabled = await read(); await input.evaluate(el => { el.disabled = false; });
  await input.fill('0701234567'); await input.evaluate(el => el.blur()); R.validBlur = await read();
  // assertions
  const rgb = s => s.match(/\d+(\.\d+)?/g).slice(0, 3).map(Number), lum = ([r, g, b]) => { const f = v => { v /= 255; return v <= .03928 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4; }; return .2126 * f(r) + .7152 * f(g) + .0722 * f(b); };
  const bg = await input.evaluate(el => getComputedStyle(el).backgroundColor); const L1 = lum(rgb(bg)), contrast = c => { const L2 = lum(rgb(c)); return (Math.max(L1, L2) + .05) / (Math.min(L1, L2) + .05); };
  for (const k of ['mouse', 'tab']) {
    const s = R[k]; assert.equal(s.borderTopWidth, '1px', k + ' border stays 1px'); assert.notEqual(s.boxShadow, 'none', k + ' visible indicator'); assert(!/ 4px/.test(s.boxShadow) && !/ 2px /.test(s.boxShadow.replace(/^rgb[^)]*\) /, '')), k + ' no 4px double ring: ' + s.boxShadow);
    assert(contrast(s.borderTopColor) >= 3, `${k} border contrast ${contrast(s.borderTopColor).toFixed(2)} >= 3`);
    assert.deepEqual(s.rect, R.idle.rect, k + ' no geometry shift');
  }
  assert.deepEqual(R.mouseValue.rect, R.idle.rect); assert.deepEqual(R.invalidFocus.rect, R.idle.rect, 'invalid focus geometry'); assert.deepEqual(R.invalidBlur.rect, R.idle.rect, 'invalid blur geometry');
  assert.equal(R.invalidFocus.borderTopWidth, '1px'); assert.notEqual(R.invalidFocus.borderTopColor, R.tab.borderTopColor, 'invalid keeps danger colour');
  assert.deepEqual(R.invalidBlur, R.beforeInvalidBlur, 'blurred invalid unchanged by scoped class'); assert.equal(R.disabled.boxShadow, 'none');
  assert.notEqual(R.beforeTab.boxShadow, R.tab.boxShadow, 'before differs from after');
  report.push({ width, theme, R });
  assert.deepEqual(errors, []); await context.close();
}
(async () => {
  await start(); browser = await chromium.launch({ executablePath: process.env.CHROME_PATH, headless: true }); const report = [];
  try {
    for (const width of [390, 1280]) for (const theme of ['light', 'dark']) { await run(width, theme, report); console.log('ok', width, theme); }
    assert.deepEqual(violations, [], 'no writes / external / unexpected server calls');
    fs.writeFileSync(path.join(out, 'computed-styles.json'), JSON.stringify(report, null, 1)); console.log('phone-input-focus ok');
  } finally { await browser.close(); preview.kill(); api.close(); }
})().catch(e => { console.error(e); process.exit(1); });
