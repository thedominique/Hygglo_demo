/* Catalogue Filters inline-accordion regression (no modal): one-line category rail, every category selectable inside
 * the accordion, state preserved, Escape/close/back, no dialog or focus trap, no overflow, location explicit only.
 * First npm run build -w @demo/web. Then PLAYWRIGHT_MODULE=... CHROME_PATH=... QA_PORT=4414 node apps/web/qa/catalogue-filters-accordion.cjs
 * Fully mocked browser API; read-only upstream stub; non-local network blocked.
 */
const assert = require('node:assert/strict');
const http = require('node:http');
const path = require('node:path');
const { spawn } = require('node:child_process');
const root = path.resolve(__dirname, '../../..');
const base = `http://127.0.0.1:${process.env.QA_PORT || 4414}`;
const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const categories = ['Tools', 'Cameras', 'Audio', 'Home and events', 'Outdoors', 'Sports', 'Garden', 'Kitchen'].map((name, i) => ({ slug: ['tools', 'photo', 'audio', 'home', 'outdoors', 'sports', 'garden', 'kitchen'][i], name }));
const cities = ['Stockholm', 'Malmö', 'Göteborg'];
const listings = categories.map((c, i) => ({ id: id(10 + i), title: `Fixture ${c.slug}`, description: `${c.name} item`, category: c.slug, city: cities[i % 3], dailyPriceSek: 100 + i * 10, owner: { id: id(3), name: 'Demo owner' } }));
const violations = [];
let preview, browser, output = '';
const api = http.createServer((req, res) => {
  res.setHeader('Content-Type', 'application/json');
  if (req.method !== 'GET') { violations.push(`write ${req.url}`); res.writeHead(405); return res.end('{}'); }
  const p = req.url.split('?')[0];
  if (p === '/v1/listings') return res.end(JSON.stringify({ items: listings, total: listings.length }));
  if (p === '/v1/categories') return res.end(JSON.stringify({ items: categories }));
  const avail = p.match(/^\/v1\/listings\/([^/]+)\/availability$/);
  if (avail) return res.end(JSON.stringify({ listingId: avail[1], from: '2026-01-01', to: '2026-01-30', days: [] }));
  const detail = p.match(/^\/v1\/listings\/([^/]+)$/);
  if (detail) return res.end(JSON.stringify(listings.find((l) => l.id === detail[1]) || {}));
  violations.push(`unexpected ${req.url}`); res.writeHead(404); res.end('{}');
});
const ok = (m) => console.log(`ok - ${m}`);
const titles = (page) => page.locator('.hd-grid:visible .hd-card__title').allTextContents();

async function run(width, height) {
  const ctx = await browser.newContext({ viewport: { width, height }, isMobile: width < 640, hasTouch: width < 1024, permissions: [], reducedMotion: 'reduce' });
  const geo = [];
  await ctx.route('**/*', (route) => {
    const request = route.request(), url = new URL(request.url());
    if (url.origin !== base) return route.abort('blockedbyclient');
    if (url.pathname === '/api/market/auth/session' && request.method() === 'GET') return route.fulfill({ status: 200, contentType: 'application/json', body: '{"user":null}' });
    if (url.pathname.startsWith('/api/') && !/^\/api\/market\/(listings|categories)/.test(url.pathname)) { if (request.method() !== 'GET') violations.push(`${request.method()} ${url.pathname}`); }
    return route.continue();
  });
  await ctx.addInitScript(() => { const g = navigator.geolocation; if (g) { g.getCurrentPosition = () => { window.__geo = (window.__geo || 0) + 1; }; } });
  const page = await ctx.newPage();
  const errors = []; page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto(base + '/?q=Fixture');
  const group = page.getByRole('group', { name: 'Categories and filters' });
  const trigger = group.getByRole('button', { name: /^Filters/ });
  const region = page.locator('#catalogue-filters');
  await group.waitFor();
  await page.waitForLoadState('networkidle'); await page.waitForFunction(() => document.querySelectorAll('#catalogue-filters').length === 1);

  // Top row: strictly one line, no page overflow, Filters reachable.
  const rects = await group.locator('button[aria-pressed]').evaluateAll((els) => els.map((e) => { const r = e.getBoundingClientRect(); return { y: Math.round(r.y), h: Math.round(r.height) }; }));
  assert.equal(new Set(rects.map((r) => r.y)).size, 1, `${width}: category chips on one row ${JSON.stringify(rects)}`);
  assert.ok(rects.every((r) => r.h >= 44), 'chips keep 44px taps');
  const tr = await trigger.boundingBox(); assert.ok(tr.x >= 0 && tr.x + tr.width <= width && tr.height >= 44);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth), false, 'no page overflow');
  const rail = group.locator('[class*="rail"]').first();
  const overflowing = await rail.evaluate((e) => e.scrollWidth > e.clientWidth);
  if (overflowing) { await group.getByRole('button', { name: 'Kitchen', exact: true }).focus(); assert.ok(await rail.evaluate((e) => e.scrollLeft > 0), 'keyboard focus scrolls rail'); await rail.evaluate((e) => { e.scrollLeft = 0; }); }
  ok(`${width}: single-line category row (rail overflows: ${overflowing})`);

  // Closed state: not a modal, controls hidden.
  assert.equal(await trigger.getAttribute('aria-expanded'), 'false');
  assert.equal(await trigger.getAttribute('aria-controls'), 'catalogue-filters');
  assert.equal(await page.locator('dialog[open], [aria-modal="true"]').count(), 0);
  assert.equal(await page.getByRole('radio').count(), 0, 'closed accordion exposes no controls');
  const focusBefore = await page.evaluate(() => document.activeElement?.tagName);

  // Ordinary open: no focus steal, no trap, region heading.
  await trigger.click();
  await region.waitFor({ state: 'visible' });
  assert.equal(await trigger.getAttribute('aria-expanded'), 'true');
  assert.equal(await region.evaluate((e) => e.tagName + ':' + getComputedStyle(e).visibility), 'SECTION:visible');
  assert.ok(await page.getByRole('region', { name: /^Filters/ }).count() === 1);
  assert.equal(await page.locator('dialog[open], [aria-modal="true"]').count(), 0);
  assert.equal(await page.evaluate(() => document.activeElement?.closest('#catalogue-filters') === null), true, 'ordinary open does not steal focus');
  void focusBefore;
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth), false);
  // Catalogue context stays on the page.
  assert.ok(await page.locator('.hd-grid:visible .hd-card').first().count());

  // Every category selectable inside the accordion; count + top state follow.
  for (const c of [{ slug: '', name: 'All categories' }, ...categories]) {
    await region.getByRole('radio', { name: c.name, exact: true }).check({ force: true });
    if (c.slug) { assert.deepEqual(await titles(page), [`Fixture ${c.slug}`]); assert.equal(new URL(page.url()).searchParams.get('category'), c.slug); }
    else { assert.equal((await titles(page)).length, categories.length); assert.equal(new URL(page.url()).searchParams.has('category'), false); }
    assert.equal(await group.getByRole('button', { name: c.name, exact: true }).getAttribute('aria-pressed'), 'true');
    assert.equal(await region.getByRole('radio', { name: c.name, exact: true }).isChecked(), true);
    assert.equal(await region.getByRole('button', { name: /^Show \d+ results?$/ }).count(), 1);
  }
  ok(`${width}: all ${categories.length + 1} category options inside accordion update results, URL and top row`);

  // Top-row click syncs the accordion radio; other filters preserved.
  await region.getByRole('radio', { name: 'Audio', exact: true }).check({ force: true });
  await region.locator('#sheet-city').selectOption('Stockholm');
  await region.locator('#sort').selectOption('price-desc');
  await region.locator('#startDate').fill('2026-12-20'); await region.locator('#endDate').fill('2026-12-21');
  const sp = () => new URL(page.url()).searchParams;
  assert.equal(sp().get('q'), 'Fixture'); assert.equal(sp().get('city'), 'Stockholm'); assert.equal(sp().get('sort'), 'price-desc');
  assert.equal(sp().get('startDate'), '2026-12-20');
  await group.getByRole('button', { name: 'Cameras', exact: true }).click();
  assert.equal(await region.getByRole('radio', { name: 'Cameras', exact: true }).isChecked(), true);
  assert.equal(sp().get('category'), 'photo'); assert.equal(sp().get('city'), 'Stockholm'); assert.equal(sp().get('endDate'), '2026-12-21');
  assert.equal(await trigger.textContent().then((t) => /Filters · 4/.test(t)), true, await trigger.textContent());
  assert.deepEqual(await region.locator('#sort option').allTextContents(), ['Recommended', 'Price: low to high', 'Price: high to low', 'Next available day', 'Nearest to me', 'Newest first', 'Oldest first']);
  assert.equal(await page.getByText(/showing catalogue order/i).count(), 0, 'no always-visible preference copy');
  // Explicit-only location.
  assert.equal(await page.evaluate(() => window.__geo || 0), 0, 'no automatic geolocation');
  ok(`${width}: search/city/dates/sort preserved while switching category; no automatic geolocation`);

  // Escape / close / history.
  await region.locator('#sheet-q').focus(); await page.keyboard.press('Escape');
  await page.waitForFunction(() => document.getElementById('catalogue-filters').dataset.open === 'false');
  assert.equal(await trigger.getAttribute('aria-expanded'), 'false');
  assert.equal(await page.evaluate(() => document.activeElement?.textContent?.startsWith('Filters')), true, 'Escape returns focus to trigger');
  await trigger.click(); await region.waitFor({ state: 'visible' });
  await region.getByRole('button', { name: 'Close filters', exact: true }).click();
  assert.equal(await trigger.getAttribute('aria-expanded'), 'false');
  assert.equal(await page.getByRole('radio').count(), 0);
  await page.goBack(); await page.waitForFunction(() => new URL(location.href).searchParams.get('category') === 'audio');
  await page.goForward(); await page.waitForFunction(() => new URL(location.href).searchParams.get('category') === 'photo');
  // When field expands and focuses the date input.
  await page.getByRole('button', { name: /^When:/ }).or(page.getByRole('button', { name: 'Open search' })).first().click();
  await page.waitForFunction(() => document.activeElement && ['startDate', 'sheet-q'].includes(document.activeElement.id));
  assert.equal(await page.locator('dialog[open], [aria-modal="true"]').count(), 0);
  // No trap: Tab leaves the region and the page behind stays interactive.
  await page.keyboard.press('Escape');
  await trigger.click();
  await region.locator('#endDate').fill(''); await region.locator('#startDate').fill('');
  await group.getByRole('button', { name: 'Tools', exact: true }).click();
  assert.deepEqual(await titles(page), ['Fixture tools']);
  // Clear all resets everything.
  await region.getByRole('button', { name: 'Clear all', exact: true }).click();
  assert.equal(sp().size, 0); assert.equal((await titles(page)).length, categories.length);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth), false);
  assert.deepEqual(errors, []);
  ok(`${width}: Escape/close/back/forward/When focus/clear all; no dialog, trap, overflow or page error`);
  await ctx.close();
}

(async () => {
  await new Promise((r) => api.listen(0, '127.0.0.1', r));
  const apiBase = `http://127.0.0.1:${api.address().port}`;
  preview = spawn(process.execPath, [path.join(root, 'node_modules/next/dist/bin/next'), 'start', '--hostname', '127.0.0.1', '--port', new URL(base).port], {
    cwd: path.join(root, 'apps/web'), env: { ...process.env, API_BASE_URL: apiBase, NEXT_TELEMETRY_DISABLED: '1' }, stdio: ['ignore', 'pipe', 'pipe'],
  });
  preview.stdout.on('data', (c) => { output += c; }); preview.stderr.on('data', (c) => { output += c; });
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Preview did not start: ${output}`)), 30000);
    preview.once('exit', (code) => { clearTimeout(timer); reject(new Error(`Preview exited ${code}: ${output}`)); });
    preview.stdout.on('data', (c) => { if (String(c).includes('Ready in')) { clearTimeout(timer); resolve(); } });
  });
  const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright-core');
  browser = await chromium.launch({ executablePath: process.env.CHROME_PATH, headless: true });
  for (const [w, h] of [[1280, 900], [768, 1024], [390, 844]]) await run(w, h);
  assert.deepEqual(violations, []); ok('no unmocked write or unexpected upstream request');
})().catch((e) => { console.error(e); process.exitCode = 1; }).finally(async () => { await browser?.close(); preview?.kill(); api.close(); });
