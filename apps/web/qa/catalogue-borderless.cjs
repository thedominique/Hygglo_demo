/* Catalogue controls are borderless: category, occasion, Filters trigger and Sort have no border or resting shadow, selected/unselected, 390 and 1280; keyboard focus ring only on focus-visible; no overflow. First npm run build -w @demo/web. PLAYWRIGHT_MODULE=... CHROME_PATH=... QA_PORT=4415 node apps/web/qa/catalogue-borderless.cjs (or QA_BASE=http://127.0.0.1:4442 for style-only checks against a running app, GET-only) */
const assert = require('node:assert/strict');
const http = require('node:http');
const path = require('node:path');
const { spawn } = require('node:child_process');
const root = path.resolve(__dirname, '../../..');
const external = Boolean(process.env.QA_BASE); // QA_BASE: style checks only against an already running local/public base; no own API or server, GET-only
const base = external ? new URL(process.env.QA_BASE).origin : `http://127.0.0.1:${process.env.QA_PORT || 4414}`;
const { catalogueQuerySchema, catalogueResponseSchema } = require('@demo/contracts');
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
  if (p === '/v1/catalogue') {
    const query = catalogueQuerySchema.safeParse(Object.fromEntries(new URL(req.url, 'http://x').searchParams));
    if (!query.success) { violations.push(`invalid query ${req.url}`); res.writeHead(400); return res.end('{"error":{"code":"invalid","message":"bad"}}'); }
    const f = query.data; const needle = f.q.toLowerCase();
    let found = listings.filter((l) => (!needle || `${l.title} ${l.description}`.toLowerCase().includes(needle)) && (!f.category || l.category === f.category) && (!f.city || l.city === f.city));
    if (f.sort === 'price-asc') found = [...found].sort((a, b) => a.dailyPriceSek - b.dailyPriceSek); else if (f.sort === 'price-desc') found = [...found].sort((a, b) => b.dailyPriceSek - a.dailyPriceSek);
    const items = found.slice(f.offset, f.offset + f.limit), end = f.offset + items.length;
    return res.end(JSON.stringify(catalogueResponseSchema.parse({ items, total: found.length, nextOffset: end < found.length && items.length ? end : null, cities, nextAvailable: {}, ranking: { source: 'none', completedRentals: 0 } })));
  }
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

const flat = (el) => { const s = getComputedStyle(el); return { b: ['Top', 'Right', 'Bottom', 'Left'].map((k) => s[`border${k}Width`]).join(','), sh: s.boxShadow, o: s.outlineStyle }; };
async function run(width, height) {
  const ctx = await browser.newContext({ viewport: { width, height }, isMobile: width < 640, hasTouch: width < 1024 });
  await ctx.route('**/*', (route) => { const url = new URL(route.request().url()); if (url.origin !== base) return route.abort('blockedbyclient'); if (url.pathname === '/api/market/auth/session') return route.fulfill({ status: 200, contentType: 'application/json', body: '{"user":null}' }); return route.continue(); });
  const page = await ctx.newPage(); const errors = []; page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto(base + '/?q=Fixture');
  const group = page.getByRole('group', { name: 'Categories and filters' }); await group.waitFor(); await page.waitForLoadState('networkidle');
  await page.waitForFunction(() => document.querySelectorAll('.hd-grid .hd-card').length > 0, null, { timeout: 8000 }).catch(() => {}); const cards = await page.locator('.hd-grid:visible .hd-card').count(); if (!cards) console.log(violations, (await page.locator('main').innerText()).slice(0, 400)); assert.ok(cards > 0, `${width}: catalogue renders cards`); if (!external) assert.equal(cards, listings.length, `${width}: all fixture cards`);
  await page.locator('#catalogue-sort').waitFor();
  const check = async (loc, what) => { for (const el of await loc.elementHandles()) { const r = await el.evaluate(flat); assert.equal(r.b, '0px,0px,0px,0px', `${width} ${what} border`); assert.equal(r.sh, 'none', `${width} ${what} shadow`); assert.equal(r.o, 'none', `${width} ${what} outline`); } };
  await check(group.locator('button'), 'rail/trigger');
  await group.getByRole('button', { name: 'Tools', exact: true }).click(); await page.waitForFunction(() => location.search.includes('category=tools'));
  if (!external) { await page.waitForFunction(() => document.querySelectorAll('.hd-grid .hd-card').length === 1); }
  await check(group.locator('button'), 'rail selected');
  assert.equal(await group.getByRole('button', { name: 'Tools', exact: true }).getAttribute('aria-pressed'), 'true');
  const bg = await group.locator('button[aria-pressed="true"]').first().evaluate((e) => getComputedStyle(e).backgroundColor + '|' + getComputedStyle(e, '::before').backgroundColor);
  const un = await group.locator('button[aria-pressed="false"]').first().evaluate((e) => getComputedStyle(e).backgroundColor);
  assert.notEqual(bg.split('|')[1], un, 'selected differs from unselected');
  // Keyboard focus ring only for keyboard.
  await page.mouse.click(5, 5); await page.keyboard.press('Tab');
  await group.getByRole('button', { name: 'Audio', exact: true }).focus(); await page.keyboard.press('Shift+Tab'); await page.keyboard.press('Tab');
  assert.notEqual(await page.evaluate(() => getComputedStyle(document.activeElement).boxShadow), 'none', 'keyboard focus visible');
  await group.getByRole('button', { name: 'Audio', exact: true }).click(); await page.mouse.move(5, 5);
  const sort = page.locator('#catalogue-sort'); await sort.waitFor();
  const r = await sort.evaluate(flat); assert.equal(r.b, '0px,0px,0px,0px', 'sort border'); assert.equal(r.sh, 'none');
  const box = await sort.boundingBox(); assert.ok(box.width <= (width < 400 ? width - 20 : 260) && box.height >= (width < 640 ? 44 : 40) && box.height <= 48, `sort size ${JSON.stringify(box)}`); assert.ok(box.x >= 0 && box.x + box.width <= width);
  await page.getByRole('button', { name: /^Filters/ }).click(); const region = page.locator('#catalogue-filters'); await region.waitFor({ state: 'visible' });
  await check(region.locator('[class*="categoryOption"] span, [class*="chip"]'), 'filters chips');
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth), false, 'no page overflow');
  await page.waitForTimeout(800); await page.screenshot({ path: `/tmp/borderless-${width}.png` });
  assert.deepEqual(errors, []); ok(`${width}: borderless controls, focus ring, compact sort, no overflow`); await ctx.close();
}

(async () => {
  if (!external) {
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
  }
  const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright-core');
  browser = await chromium.launch({ executablePath: process.env.CHROME_PATH, headless: true });
  for (const [w, h] of [[1280, 900], [390, 844]]) await run(w, h);
  if (!external) assert.deepEqual(violations, []); ok('done; fixture served the real catalogue contract, no violations');
})().catch((e) => { console.error(e); process.exitCode = 1; }).finally(async () => { await browser?.close(); preview?.kill(); if (!external) api.close(); });
