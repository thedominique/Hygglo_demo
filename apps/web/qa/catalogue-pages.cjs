/* Production catalogue pagination fixture. Build web first. All data fictional; no external requests/writes.
 * PLAYWRIGHT_MODULE=/path/playwright-core CHROME_PATH=/path/chrome QA_PORT=4450 node apps/web/qa/catalogue-pages.cjs
 */
const assert = require('node:assert/strict');
const http = require('node:http');
const path = require('node:path');
const { spawn } = require('node:child_process');
const root = path.resolve(__dirname, '../../..');
const base = `http://127.0.0.1:${process.env.QA_PORT || 4450}`;
const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const anna = { id: id(1), name: 'Anna Lind', email: 'anna@demo.example' };
const categories = [{ slug: 'tools', name: 'Tools' }, { slug: 'photo', name: 'Cameras' }];
const listings = Array.from({ length: 108 }, (_, i) => ({ id: id(i + 10), title: `Fixture ${String(i + 1).padStart(3, '0')}`, description: i % 2 ? 'Camera for parties' : 'Drill for projects', category: i % 2 ? 'photo' : 'tools', city: i % 3 ? 'Stockholm' : 'Göteborg', dailyPriceSek: i + 1, hasPhoto: true, photoCount: 3, owner: { id: i === 0 ? anna.id : id(2), name: i === 0 ? anna.name : 'Demo owner' } }));
const requests = [], violations = [];
let preview, browser, output = '', identity = null, failNext = false;
function response(url, user = null) {
  const q = url.searchParams;
  let items = listings.filter((item) => item.owner.id !== user?.id && (!q.get('q') || item.title.toLowerCase().includes(q.get('q').toLowerCase())) && (!q.get('category') || item.category === q.get('category')) && (!q.get('city') || item.city === q.get('city')));
  if (q.get('occasion')) items = items.filter((item) => item.category === 'photo');
  if (q.get('sort') === 'price-desc') items.sort((a, b) => b.dailyPriceSek - a.dailyPriceSek);
  const offset = Number(q.get('offset') || 0), limit = Number(q.get('limit') || 12), total = items.length;
  items = items.slice(offset, offset + limit);
  return { items, total, nextOffset: offset + items.length < total ? offset + items.length : null, cities: ['Göteborg', 'Stockholm'], nextAvailable: Object.fromEntries(items.map((item) => [item.id, '2026-12-01'])), ranking: { source: user ? 'history' : 'none', completedRentals: user ? 2 : 0 } };
}
const api = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://fixture');
  res.setHeader('Content-Type', 'application/json');
  if (req.method !== 'GET') { violations.push(`upstream write ${req.url}`); res.writeHead(405); return res.end('{}'); }
  if (url.pathname === '/v1/categories') return res.end(JSON.stringify({ items: categories }));
  if (url.pathname === '/v1/catalogue') { requests.push({ layer: 'SSR', url: url.toString(), cookie: Boolean(req.headers.cookie) }); return res.end(JSON.stringify(response(url, req.headers.cookie ? anna : null))); }
  violations.push(`unexpected upstream ${req.url}`); res.writeHead(404); res.end('{}');
});
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const titles = (page) => page.locator('.hd-grid:visible .hd-card__title').allTextContents();
async function context(width, saveData = false, signed = false) {
  const ctx = await browser.newContext({ viewport: { width, height: 900 }, reducedMotion: 'reduce' });
  if (signed) await ctx.addCookies([{ name: 'demo_session', value: 'a'.repeat(48), url: base }]);
  await ctx.addInitScript(({ saveData }) => {
    Object.defineProperty(navigator, 'connection', { value: { saveData, effectiveType: '4g' }, configurable: true });
    window.__intersections = [];
    window.IntersectionObserver = class { constructor(callback, options) { this.callback = callback; this.options = options; } observe(target) { this.target = target; if (target.hasAttribute('data-catalogue-sentinel')) window.__intersections.push(this); } unobserve(target) { if (this.target === target) this.target = null; } disconnect() { this.target = null; } };
    window.__intersect = (inside) => { for (const observer of window.__intersections) if (observer.target) observer.callback([{ target: observer.target, isIntersecting: inside }]); };
  }, { saveData });
  await ctx.route('**/*', async (route) => {
    const req = route.request(), url = new URL(req.url());
    if (url.origin !== base) return route.abort('blockedbyclient');
    if (!url.pathname.startsWith('/api/')) return route.continue();
    const json = (body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    if (url.pathname.endsWith('/auth/session')) return json({ user: signed ? anna : null });
    if (url.pathname.endsWith('/auth/logout')) { identity = null; return json({ ok: true }); }
    if (url.pathname === '/api/market/catalogue') {
      const at = identity;
      requests.push({ layer: 'browser', url: url.toString(), user: at?.id });
      if (url.searchParams.get('q') === 'slow') await delay(300);
      if (url.searchParams.get('offset') === '12' && failNext) { failNext = false; return json({ error: { code: 'fixture_down', message: 'Try again' } }, 503); }
      return json(response(url, at));
    }
    if (/^\/api\/market\/listings\/[^/]+\/photos\/[0-2]$/.test(url.pathname)) return route.fulfill({ status: 200, contentType: 'image/png', body: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aG1sAAAAASUVORK5CYII=', 'base64') });
    if (url.pathname.endsWith('/search/config')) return json({ aiAvailable: false });
    if (url.pathname.endsWith('/favorites')) return json({ items: [] });
    // Pending approval store is a separate account feature, not catalogue recommendations.
    if (url.pathname.endsWith('/bookings') && signed) return json({ items: [] });
    // Saved-location defaults read the account's own listings; none here.
    if (url.pathname.endsWith('/my-listings') && signed) return json({ items: [] });
    violations.push(`unexpected browser ${req.method()} ${url.pathname}`); return json({}, 404);
  });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (msg) => { if (msg.type() === 'error' && !/Failed to load resource/.test(msg.text())) errors.push(msg.text()); });
  page.setDefaultTimeout(10000);
  return { ctx, page, errors };
}
async function run() {
  for (const width of [1280, 390]) {
    identity = null;
    const { ctx, page, errors } = await context(width);
    await page.goto(base);
    await page.waitForLoadState('networkidle');
    await page.waitForFunction(() => document.querySelectorAll('.hd-grid .hd-card').length === 12);
    assert.match(await page.locator('.results-summary').innerText(), /108 items · 12 shown/);
    assert.equal(await page.locator('#catalogue-sort').inputValue(), 'recommended');
    assert.equal(await page.locator('#catalogue-sort option:checked').innerText(), 'Recommended for you');
    const group = page.getByRole('group', { name: 'Categories and filters' });
    const rows = await group.locator('[aria-pressed]').evaluateAll((items) => items.map((item) => Math.round(item.getBoundingClientRect().y)));
    assert.equal(new Set(rows).size, 1, 'categories and occasions share one row');
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    await page.waitForFunction(() => window.__intersections.some((value) => value.target));
    const count = requests.filter((r) => r.layer === 'browser').length;
    await page.evaluate(() => { window.__intersect(true); window.__intersect(true); });
    await page.waitForFunction(() => document.querySelectorAll('.hd-grid .hd-card').length === 24);
    await delay(100);
    assert.equal(requests.filter((r) => r.layer === 'browser').length, count + 1, 'persistent intersection loads only one page');
    await page.locator('#catalogue-sort').selectOption('price-desc');
    await page.waitForFunction(() => document.querySelector('.hd-card__title')?.textContent === 'Fixture 108');
    await group.getByRole('button', { name: /^Filters/ }).click();
    assert.equal(await page.locator('select#sort').count(), 0, 'only the results header has Sort');
    assert.equal(await page.locator('#catalogue-filters input:not([type=radio]), #catalogue-filters select').count(), 0, 'Filters has no duplicate search/date/sort inputs');
    assert.equal(await page.locator('#catalogue-filters legend', { hasText: 'Occasion' }).count(), 1);
    await page.getByRole('button', { name: 'Close filters', exact: true }).click();
    if (width < 640) await page.getByRole('button', { name: 'Open search', exact: true }).click();
    const queryInput = page.locator(width < 640 ? '#sheet-q' : '#q');
    await queryInput.fill('slow');
    await delay(30);
    await queryInput.fill('Fixture 107');
    await page.waitForFunction(() => document.querySelector('.hd-card__title')?.textContent === 'Fixture 107');
    await delay(400);
    assert.deepEqual(await titles(page), ['Fixture 107'], 'late old query cannot replace current results');
    await page.getByRole('link', { name: 'Clear filters', exact: true }).click();
    if (width < 640) await page.getByRole('button', { name: 'Close search', exact: true }).click();
    await page.waitForFunction(() => document.querySelectorAll('.hd-grid .hd-card').length === 12);
    if (width < 640) await page.getByRole('button', { name: 'Open search', exact: true }).click();
    await page.getByRole('button', { name: /^When:/ }).and(page.locator(':visible')).click();
    await page.locator('#catalogue-dates input#startDate').waitFor();
    assert.equal(await page.locator('#catalogue-filters input[type=date]').count(), 0);
    await page.getByRole('button', { name: 'Close dates', exact: true }).click();
    failNext = true;
    await page.getByRole('button', { name: 'Load more items', exact: true }).click();
    await page.getByRole('alert').filter({ hasText: 'We couldn’t load these items' }).waitFor();
    assert.equal((await titles(page)).length, 12);
    await page.getByRole('button', { name: 'Try again', exact: true }).click();
    await page.waitForFunction(() => document.querySelectorAll('.hd-grid .hd-card').length === 24);
    const offsets = requests.filter((r) => r.layer === 'browser').slice(-2).map((r) => new URL(r.url).searchParams.get('offset'));
    assert.deepEqual(offsets, ['12', '12']);
    assert.equal(new Set(await titles(page)).size, 24);
    assert.equal(await page.locator('.hd-grid img').count(), 24, 'only selected gallery slide is mounted per card');
    assert.equal(await page.locator('.hd-grid img:not([loading="lazy"])').count(), 0);
    const firstCard = page.locator('.hd-grid .hd-card').first();
    const nextPhoto = firstCard.getByRole('button', { name: /^Next photo/ });
    await nextPhoto.scrollIntoViewIfNeeded();
    const before = await nextPhoto.boundingBox();
    await nextPhoto.click();
    await page.waitForFunction(() => document.querySelector('.hd-grid img')?.getAttribute('src')?.endsWith('/photos/1'));
    assert.deepEqual(await nextPhoto.boundingBox(), before, 'gallery controls do not shift on slide changes');
    assert.equal(await page.locator('.hd-grid img').count(), 24);
    if (width < 640) await page.getByRole('button', { name: 'Open search', exact: true }).click();
    await page.locator(width < 640 ? '#sheet-q' : '#q').fill('not-a-match');
    await page.getByRole('heading', { name: 'No items found this time.' }).waitFor();
    await page.getByRole('heading', { name: 'Can’t find what you need?' }).waitFor();
    await delay(400);
    // Free text with no city or category has nothing honest to relate to: no generic unfiltered carousel.
    assert.equal(await page.locator('section[aria-labelledby="catalogue-alternatives"]').count(), 0);
    assert.match(await page.locator('.results-summary').innerText(), /0 items/);
    assert.equal(requests.some((r) => r.layer === 'browser' && new URL(r.url).searchParams.get('limit') === '8' && !new URL(r.url).searchParams.get('category')), false, 'no unfiltered generic fallback query');
    assert.deepEqual(errors, []);
    await ctx.close();
    console.log(`ok - ${width}px SSR12, one-row rail, total108, guarded observer, server-sort, query race, retry same offset, lazy photos, no hydration errors`);
  }
  identity = anna;
  const { ctx, page, errors } = await context(1280, true, true);
  await page.goto(base);
  await page.waitForFunction(() => document.querySelectorAll('.hd-grid .hd-card').length === 12);
  assert.equal((await titles(page)).includes('Fixture 001'), false);
  assert.match(await page.locator('.results-summary').innerText(), /107 items/);
  assert.equal(await page.evaluate(() => window.__intersections.length), 0, 'saveData disables automatic requests');
  await page.locator('[aria-label="Account menu for Anna Lind"]:visible').click();
  await page.getByRole('button', { name: 'Log out', exact: true }).click();
  await page.waitForFunction(() => document.querySelector('.hd-card__title')?.textContent === 'Fixture 001');
  assert.match(await page.locator('.results-summary').innerText(), /108 items/);
  assert.deepEqual(errors, []);
  await ctx.close();
  console.log('ok - signed-in owner exclusion, anonymous account switch, saveData manual fallback');
  assert.ok(requests.filter((r) => r.layer === 'SSR').every((r) => new URL(r.url).searchParams.get('limit') === '12'));
  assert.deepEqual(violations, []);
}
(async () => {
  await new Promise((resolve) => api.listen(0, '127.0.0.1', resolve));
  preview = spawn(process.execPath, [path.join(root, 'node_modules/next/dist/bin/next'), 'start', '--hostname', '127.0.0.1', '--port', new URL(base).port], { cwd: path.join(root, 'apps/web'), env: { ...process.env, API_BASE_URL: `http://127.0.0.1:${api.address().port}`, NEXT_TELEMETRY_DISABLED: '1' }, stdio: ['ignore', 'pipe', 'pipe'] });
  preview.stdout.on('data', (chunk) => { output += chunk; }); preview.stderr.on('data', (chunk) => { output += chunk; });
  try {
    for (let attempt = 0; attempt < 80; attempt++) { try { if ((await fetch(base + '/healthz')).ok) break; } catch {} await delay(100); }
    const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright-core');
    browser = await chromium.launch({ executablePath: process.env.CHROME_PATH, headless: true });
    await run();
  } catch (error) { console.error(output); console.error(JSON.stringify(requests.slice(-10), null, 2)); for (const ctx of browser?.contexts() || []) for (const page of ctx.pages()) console.error((await page.locator('body').innerText()).slice(-7000)); throw error; }
  finally { await browser?.close(); preview?.kill('SIGTERM'); await new Promise((resolve) => api.close(resolve)); }
})().catch((error) => { console.error(error); process.exitCode = 1; });
