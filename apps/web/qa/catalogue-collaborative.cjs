/* Server-ranked "Recommended for you" browser fixture. No real auth or writes; favourites are retired.
 * Ranking (own rentals + similar renters + popularity) is computed by the API: the web shows the server order,
 * reports the server's ranking source, and never fetches favourites or client-side hints.
 * First npm run build -w @demo/web. Then PLAYWRIGHT_MODULE=/path/to/playwright-core
 * CHROME_PATH=/path/to/chrome QA_PORT=4391 node apps/web/qa/catalogue-collaborative.cjs
 * Starts only its own Next preview with an ephemeral read-only API; every browser API response is mocked.
 */
const assert = require('node:assert/strict');
const http = require('node:http');
const path = require('node:path');
const fs = require('node:fs/promises');
const { spawn } = require('node:child_process');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright-core');
const root = path.resolve(__dirname, '../../..');
const base = `http://127.0.0.1:${process.env.QA_PORT || 4391}`;
const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const anna = { id: id(1), name: 'Anna Lind', email: 'anna@demo.example' };
const owner = { id: id(3), name: 'Demo owner' };
const categories = [{ slug: 'tools', name: 'Tools' }, { slug: 'photo', name: 'Cameras' }, { slug: 'outdoors', name: 'Outdoors' }];
const item = (n, title, category, city, dailyPriceSek) => ({ id: id(n), title: `Fixture ${title}`, description: `Fictional ${title}`, category, city, dailyPriceSek, owner,
  hasPhoto: true, photoCount: 1, rentalHistory: { completedRentals: 9, trustScore: 97 }, createdAt: `2026-01-0${n - 9}T00:00:00Z` });
const listings = [item(10, 'drill', 'tools', 'Stockholm', 100), item(11, 'camera', 'photo', 'Malmö', 150), item(12, 'lens', 'photo', 'Stockholm', 50), item(13, 'kayak', 'outdoors', 'Stockholm', 200)];
const T = (...names) => names.map((name) => `Fixture ${name}`);
// The server's personalised order for Anna differs from catalogue order, so a client re-sort or a stale order would show.
const serverRank = [13, 11, 10, 12].map((n) => listings.find((l) => l.id === id(n)));
const violations = [], catalogueCalls = [];
let preview, browser, previewOutput = '';

function catalogue(url, user) {
  const sort = url.searchParams.get('sort') || 'recommended';
  let items = [...listings], ranking = { source: 'none', completedRentals: 0 };
  if (sort === 'recommended' && user) { items = serverRank; ranking = { source: 'hybrid', completedRentals: 1 }; }
  if (sort === 'price-asc') items.sort((a, b) => a.dailyPriceSek - b.dailyPriceSek);
  return { items, total: items.length, nextOffset: null, cities: ['Malmö', 'Stockholm'], nextAvailable: {}, ranking };
}
const api = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://fixture');
  res.setHeader('Content-Type', 'application/json');
  if (req.method !== 'GET') { violations.push(`upstream write ${req.method} ${req.url}`); res.writeHead(405); return res.end('{}'); }
  if (url.pathname === '/v1/categories') return res.end(JSON.stringify({ items: categories }));
  if (url.pathname === '/v1/catalogue') return res.end(JSON.stringify(catalogue(url, req.headers.cookie ? anna : null)));
  violations.push(`unexpected upstream ${req.url}`); res.writeHead(404); res.end('{}');
});
const ok = (message) => console.log(`ok - ${message}`);
const visibleTitles = () => [...document.querySelectorAll('.hd-grid .hd-card__title')].filter((node) => node.getClientRects().length).map((node) => node.textContent);
const titles = (page) => page.evaluate(visibleTitles);
const expectTitles = (page, expected) => page.waitForFunction(([fn, want]) => JSON.stringify(new Function(`return (${fn})()`)()) === JSON.stringify(want), [visibleTitles.toString(), expected]).catch(async (error) => { throw new Error(`${error.message}\nexpected ${JSON.stringify(expected)} got ${JSON.stringify(await titles(page))}`); });
const probe = (page, attr, value) => page.locator(`[${attr}="${value}"]`).first().waitFor({ state: 'attached' });

async function context(width, theme, signed) {
  const ctx = await browser.newContext({ viewport: { width, height: 900 }, isMobile: width < 640, hasTouch: width < 1024, reducedMotion: 'reduce', colorScheme: theme });
  await ctx.addInitScript((t) => { try { localStorage.setItem('theme', t); localStorage.setItem('demo.theme', t); } catch {} }, theme);
  if (signed) await ctx.addCookies([{ name: 'demo_session', value: 'a'.repeat(48), url: base }]);
  const browserCalls = [];
  await ctx.route('**/*', async (route) => {
    const request = route.request(), url = new URL(request.url());
    if (url.origin !== base) return route.abort('blockedbyclient');
    if (!url.pathname.startsWith('/api/')) return route.continue();
    const json = (payload, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(payload) }).catch(() => {});
    const p = url.pathname, method = request.method();
    browserCalls.push(`${method} ${p}`);
    if (p === '/api/market/auth/session' && method === 'GET') return json({ user: signed ? anna : null });
    if (p === '/api/market/recommendation-impressions' && method === 'POST') return json({ ok: true });
    if (method !== 'GET') { violations.push(`blocked browser write ${method} ${p}`); return route.abort('blockedbyclient'); }
    if (p === '/api/market/catalogue') { catalogueCalls.push(Object.fromEntries(url.searchParams)); return json(catalogue(url, signed ? anna : null)); }
    if (/^\/api\/market\/listings\/[^/]+\/photos\/\d+$/.test(p)) return route.fulfill({ status: 200, contentType: 'image/png', body: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aG1sAAAAASUVORK5CYII=', 'base64') });
    if (p === '/api/market/search/config') return json({ aiAvailable: false });
    if (/\/(bookings|my-listings|conversations|notifications)$/.test(p)) return json({ items: [] });
    violations.push(`unhandled browser API ${method} ${p}`); return json({ error: { code: 'fixture_unhandled', message: 'Not mocked' } }, 404);
  });
  const page = await ctx.newPage();
  page.setDefaultTimeout(10000);
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (message) => { if (message.type() === 'error' && /hydration|did not match|Minified React error/i.test(message.text())) errors.push(message.text()); });
  return { ctx, page, errors, browserCalls };
}
// Same theme setter as qa/tooltip-contrast.cjs: the app reads data-theme on <html>.
const applyTheme = (page, theme) => page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme);
async function sortTip(page) {
  const info = page.locator('button[aria-label="About sorting"]:visible').first();
  await info.focus();
  const tip = page.locator(`#${await info.getAttribute('aria-describedby')}`);
  await tip.waitFor({ state: 'attached' });
  return tip.textContent();
}
async function noFavourites(page, browserCalls, tag) {
  assert.equal(await page.locator('.hd-grid [aria-pressed], .hd-card__fav, button[aria-label^="Save "], [aria-label$=" from saved items"], a[aria-label^="Log in to save"]').count(), 0, `${tag}: no heart`);
  assert.doesNotMatch(await page.locator('.hd-grid').innerText(), /Rented|score|97|Fictional/i, `${tag}: no history score or description on cards`);
  assert.deepEqual(browserCalls.filter((call) => /favou?rite|\/recommendations$/.test(call)), [], `${tag}: no favourite or client-hint calls`);
}

(async () => {
  await new Promise((resolve) => api.listen(0, '127.0.0.1', resolve));
  preview = spawn(process.execPath, [path.join(root, 'node_modules/next/dist/bin/next'), 'start', '--hostname', '127.0.0.1', '--port', new URL(base).port], {
    cwd: path.join(root, 'apps/web'), env: { ...process.env, API_BASE_URL: `http://127.0.0.1:${api.address().port}`, NEXT_TELEMETRY_DISABLED: '1' }, stdio: ['ignore', 'pipe', 'pipe'],
  });
  preview.stdout.on('data', (chunk) => { previewOutput += chunk; }); preview.stderr.on('data', (chunk) => { previewOutput += chunk; });
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Preview did not start: ${previewOutput}`)), 30000);
    preview.once('exit', (code) => { clearTimeout(timer); reject(new Error(`Preview exited ${code}: ${previewOutput}`)); });
    const ready = (chunk) => { if (String(chunk).includes('Ready in')) { clearTimeout(timer); resolve(); } };
    preview.stdout.on('data', ready); preview.stderr.on('data', ready);
  });
  browser = await chromium.launch({ executablePath: process.env.CHROME_PATH, headless: true });
  await fs.mkdir(path.join(root, '.local'), { recursive: true });

  for (const theme of ['light', 'dark']) for (const width of [1280, 390]) {
    const tag = `${theme} ${width}`;
    { // Signed in: the server's hybrid order is shown as-is and gated to Recommended.
      const { ctx, page, errors, browserCalls } = await context(width, theme, true);
      await page.goto(base); await applyTheme(page, theme);
      await probe(page, 'data-ranking', 'hybrid'); await probe(page, 'data-personalized', 'true');
      await expectTitles(page, T('kayak', 'camera', 'drill', 'lens'));
      assert.match(await sortTip(page), /Recommended: Your rentals, similar renters and item popularity\./);
      await noFavourites(page, browserCalls, `${tag} recommended`);
      await page.screenshot({ path: path.join(root, `.local/catalogue-collaborative-${theme}-${width}.png`), fullPage: true });
      await page.goto(`${base}/?sort=price-asc`); await applyTheme(page, theme);
      await probe(page, 'data-personalized', 'false');
      await expectTitles(page, T('lens', 'drill', 'camera', 'kayak'));
      await noFavourites(page, browserCalls, `${tag} price sort`);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth), false, 'no horizontal overflow');
      assert.deepEqual(errors, []);
      ok(`${tag}: signed-in Recommended shows the server hybrid order unchanged; explicit sort bypasses it; no heart, history score or favourite call`);
      await ctx.close();
    }
    { // Signed out: no personalisation, neutral explanation, still no hearts.
      const { ctx, page, errors, browserCalls } = await context(width, theme, false);
      await page.goto(base); await applyTheme(page, theme);
      await probe(page, 'data-ranking', 'none'); await probe(page, 'data-personalized', 'false');
      await expectTitles(page, T('drill', 'camera', 'lens', 'kayak'));
      assert.match(await sortTip(page), /Recommended: Item rental history; new items start neutral\./);
      await noFavourites(page, browserCalls, `${tag} anonymous`);
      assert.deepEqual(errors, []);
      ok(`${tag}: signed-out catalogue keeps catalogue order with the neutral explanation`);
      await ctx.close();
    }
  }
  assert.ok(catalogueCalls.every((q) => !('favorites' in q)), 'catalogue query carries no favourite parameter');
  assert.deepEqual(violations, []);
  ok('strict fixture: only catalogue/categories upstream; no favourite routes, client hints or writes');
})().catch(async (error) => {
  console.error(error); console.error(previewOutput.slice(-2000)); console.error(JSON.stringify({ violations, catalogueCalls: catalogueCalls.slice(-4) })); process.exitCode = 1;
  const page = browser?.contexts().flatMap((ctx) => ctx.pages()).at(-1);
  if (page) { await fs.mkdir(path.join(root, '.local'), { recursive: true }); await page.screenshot({ path: path.join(root, '.local/catalogue-collaborative-failure.png'), fullPage: true }); }
}).finally(async () => {
  if (browser) await browser.close();
  if (preview && preview.exitCode === null) { preview.kill('SIGTERM'); await new Promise((resolve) => preview.once('exit', resolve)); }
  await new Promise((resolve) => api.close(resolve));
});
