/* Recommendation impression browser fixture. Build web first. All data fictional; every browser API call is mocked;
 * no external requests and no real writes (impression POSTs are captured by the fixture, never forwarded).
 * PLAYWRIGHT_MODULE=/path/playwright-core CHROME_PATH=/path/chrome QA_PORT=4481 node apps/web/qa/recommendation-impressions.cjs
 */
const assert = require('node:assert/strict');
const http = require('node:http');
const path = require('node:path');
const { spawn } = require('node:child_process');
const root = path.resolve(__dirname, '../../..');
const base = `http://127.0.0.1:${process.env.QA_PORT || 4481}`;
const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const anna = { id: id(1), name: 'Anna Lind', email: 'anna@demo.example' };
const categories = [{ slug: 'tools', name: 'Tools' }];
const listings = Array.from({ length: 30 }, (_, i) => ({ id: id(i + 10), title: `Fixture ${String(i + 1).padStart(3, '0')}`, description: 'Drill', category: 'tools', city: 'Stockholm', dailyPriceSek: i + 1, hasPhoto: false, photoCount: 0, owner: { id: id(2), name: 'Demo owner' } }));
const violations = [];
let preview, browser, output = '';
function response(url, user) {
  const q = url.searchParams;
  let items = [...listings];
  if (q.get('sort') === 'price-desc') items.sort((a, b) => b.dailyPriceSek - a.dailyPriceSek);
  const offset = Number(q.get('offset') || 0), limit = Number(q.get('limit') || 12), total = items.length;
  items = items.slice(offset, offset + limit);
  return { items, total, nextOffset: offset + items.length < total ? offset + items.length : null, cities: ['Stockholm'], nextAvailable: {}, ranking: { source: user ? 'history' : 'none', completedRentals: user ? 2 : 0 } };
}
const api = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://fixture');
  res.setHeader('Content-Type', 'application/json');
  if (req.method !== 'GET') { violations.push(`upstream write ${req.url}`); res.writeHead(405); return res.end('{}'); }
  if (url.pathname === '/v1/categories') return res.end(JSON.stringify({ items: categories }));
  if (url.pathname === '/v1/catalogue') return res.end(JSON.stringify(response(url, req.headers.cookie ? anna : null)));
  violations.push(`unexpected upstream ${req.url}`); res.writeHead(404); res.end('{}');
});
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function context({ signed, impressionStatus = 200 }) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 700 }, reducedMotion: 'reduce' });
  if (signed) await ctx.addCookies([{ name: 'demo_session', value: 'a'.repeat(48), url: base }]);
  // Manual paging only, so off-screen pages are never auto-loaded by the sentinel.
  await ctx.addInitScript(() => Object.defineProperty(navigator, 'connection', { value: { saveData: true, effectiveType: '4g' }, configurable: true }));
  const posts = [];
  let user = signed ? anna : null;
  await ctx.route('**/*', async (route) => {
    const req = route.request(), url = new URL(req.url());
    if (url.origin !== base) return route.abort('blockedbyclient');
    if (!url.pathname.startsWith('/api/')) return route.continue();
    const json = (body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    if (url.pathname.endsWith('/auth/session')) return json({ user });
    if (url.pathname.endsWith('/auth/logout')) { user = null; return json({ ok: true }); }
    if (url.pathname === '/api/market/recommendation-impressions' && req.method() === 'POST') {
      posts.push({ user: user?.id ?? null, expectedUser: req.headers()['x-demo-expected-user-id'], body: req.postDataJSON() });
      return impressionStatus === 200 ? json({ recorded: 1, ignored: 0 }) : json({ error: { code: 'fixture_down', message: 'down' } }, impressionStatus);
    }
    if (req.method() !== 'GET') { violations.push(`blocked browser ${req.method()} ${url.pathname}`); return route.abort('blockedbyclient'); }
    if (url.pathname === '/api/market/catalogue') return json(response(url, user));
    if (url.pathname.endsWith('/search/config')) return json({ aiAvailable: false });
    if (url.pathname.endsWith('/favorites')) return json({ items: [] });
    if (url.pathname.endsWith('/bookings')) return json({ items: [] });
    if (url.pathname.endsWith('/my-listings')) return json({ items: [] });
    if (url.pathname.endsWith('/recommendations')) return json({ source: 'none', items: [] });
    violations.push(`unexpected browser ${req.method()} ${url.pathname}`); return json({}, 404);
  });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (msg) => { if (msg.type() === 'error' && !/Failed to load resource/.test(msg.text())) errors.push(msg.text()); });
  page.setDefaultTimeout(10000);
  return { ctx, page, errors, posts };
}
const reported = (posts) => posts.flatMap((post) => post.body.listingIds);
const halfVisible = (page) => page.evaluate(() => [...document.querySelectorAll('.hd-grid [data-listing-id]')].filter((node) => {
  const rect = node.getBoundingClientRect(); const visible = Math.max(0, Math.min(rect.bottom, innerHeight) - Math.max(rect.top, 0));
  return rect.height > 0 && visible / rect.height >= 0.5;
}).map((node) => node.dataset.listingId));
async function run() {
  { // Signed in + Recommended: only on-screen cards, each once, batched; then scrolling adds the rest.
    const { ctx, page, errors, posts } = await context({ signed: true });
    await page.goto(base);
    await page.waitForFunction(() => document.querySelectorAll('.hd-grid [data-listing-id]').length === 12);
    const initiallyVisible = await halfVisible(page);
    await delay(1800); assert.deepEqual(new Set(reported(posts)), new Set(initiallyVisible), 'off-screen cards are not reported');
    await page.evaluate(() => document.querySelector('.hd-grid [data-listing-id]').scrollIntoView({ block: 'start', behavior: 'instant' })); await delay(300);
    const onScreen = await halfVisible(page);
    assert.ok(onScreen.length > 0 && onScreen.length < 12, `fold splits the grid (${onScreen.length})`);
    await delay(2200);
    assert.deepEqual(new Set(reported(posts)), new Set([...initiallyVisible, ...onScreen]), 'only visible cards reported');
    assert.ok(posts.every((post) => post.user === anna.id && post.expectedUser === anna.id && post.body.rankingSource === 'history' && Object.keys(post.body).sort().join() === 'listingIds,rankingSource'));
    await page.mouse.wheel(0, 4000); await delay(400); await page.mouse.wheel(0, -4000); await delay(400); await page.mouse.wheel(0, 4000);
    await delay(2200);
    const all = reported(posts);
    assert.equal(new Set(all).size, all.length, 'no duplicate reports for repeated intersections');
    assert.ok(all.length > onScreen.length && all.every((value) => listings.slice(0, 12).some((item) => item.id === value)), 'scrolled cards added; never unrendered ones');
    // Changing sort stops reporting.
    const before = posts.length;
    await page.locator('#catalogue-sort').selectOption('price-desc');
    await page.waitForFunction(() => document.querySelector('.hd-grid .hd-card__title')?.textContent === 'Fixture 030');
    await page.mouse.wheel(0, -4000); await delay(300); await page.mouse.wheel(0, 4000); await delay(2200);
    assert.equal(posts.length, before, 'non-Recommended sorts never report');
    assert.deepEqual(errors, []);
    await ctx.close();
    console.log('ok - signed-in Recommended reports only >=50% visible cards once, batched; other sorts silent');
  }
  { // Signed out never reports.
    const { ctx, page, errors, posts } = await context({ signed: false });
    await page.goto(base);
    await page.waitForFunction(() => document.querySelectorAll('.hd-grid [data-listing-id]').length === 12);
    await page.mouse.wheel(0, 4000); await delay(2200);
    assert.deepEqual(posts, []); assert.deepEqual(errors, []);
    await ctx.close();
    console.log('ok - signed out: no impression requests');
  }
  { // Tracking endpoint failure never breaks the catalogue.
    const { ctx, page, errors, posts } = await context({ signed: true, impressionStatus: 503 });
    await page.goto(base);
    await page.waitForFunction(() => document.querySelectorAll('.hd-grid [data-listing-id]').length === 12);
    await page.mouse.wheel(0, 900); await delay(2200);
    assert.ok(posts.length > 0);
    await page.locator('#catalogue-sort').selectOption('price-desc');
    await page.waitForFunction(() => document.querySelector('.hd-grid .hd-card__title')?.textContent === 'Fixture 030');
    assert.deepEqual(errors, []);
    await ctx.close();
    console.log('ok - 503 from impression endpoint is silent; catalogue keeps working');
  }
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
  } catch (error) { console.error(output.slice(-3000)); throw error; }
  finally { await browser?.close(); preview?.kill('SIGTERM'); await new Promise((resolve) => api.close(resolve)); }
})().catch((error) => { console.error(error); process.exitCode = 1; });
