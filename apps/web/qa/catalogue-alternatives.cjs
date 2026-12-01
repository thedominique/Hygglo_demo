/* Production fixture for search results + bounded alternatives carousel + wanted-request source. Build web first.
 * All data fictional; the wanted POST is intercepted in the browser and never reaches an API.
 * PLAYWRIGHT_MODULE=/path/playwright-core CHROME_PATH=/path/chrome QA_PORT=4573 node apps/web/qa/catalogue-alternatives.cjs
 */
const assert = require('node:assert/strict');
const http = require('node:http');
const path = require('node:path');
const { spawn } = require('node:child_process');
const root = path.resolve(__dirname, '../../..');
const base = `http://127.0.0.1:${process.env.QA_PORT || 4573}`;
const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const anna = { id: id(1), name: 'Anna Lind', email: 'anna@demo.example' };
const categories = [{ slug: 'tools', name: 'Tools' }, { slug: 'photo', name: 'Cameras' }];
const L = (n, title, city, category, owner = id(2)) => ({ id: id(n), title, description: `Fictional ${title}`, category, city, dailyPriceSek: 40 + n, hasPhoto: true, photoCount: 2, owner: { id: owner, name: owner === anna.id ? anna.name : 'Demo owner' } });
const listings = [
  L(10, 'Drill Alpha', 'Stockholm', 'tools'), L(11, 'Drill Beta', 'Stockholm', 'tools'),
  L(12, 'Drill Uppsala', 'Uppsala', 'tools'), L(13, 'Drill Malmö', 'Malmö', 'tools'), L(14, 'Drill Annas', 'Uppsala', 'tools', anna.id),
  ...Array.from({ length: 6 }, (_, i) => L(20 + i, `Saw ${i + 1}`, 'Stockholm', 'tools')),
  L(30, 'Saw Göteborg', 'Göteborg', 'tools'), L(31, 'Camera Stockholm', 'Stockholm', 'photo'), L(32, 'Lens Stockholm', 'Stockholm', 'photo'),
];
const requests = [], violations = [];
let preview, browser, output = '', failAlternatives = 0;
function response(url, user = null) {
  const q = url.searchParams;
  let items = listings.filter((item) => item.owner.id !== user?.id && (!q.get('q') || item.title.toLowerCase().includes(q.get('q').toLowerCase())) && (!q.get('category') || item.category === q.get('category')) && (!q.get('city') || item.city === q.get('city')));
  const offset = Number(q.get('offset') || 0), limit = Number(q.get('limit') || 12), total = items.length;
  items = items.slice(offset, offset + limit);
  return { items, total, nextOffset: offset + items.length < total ? offset + items.length : null, cities: ['Göteborg', 'Malmö', 'Stockholm', 'Uppsala'], nextAvailable: Object.fromEntries(items.map((item) => [item.id, '2027-01-10'])), ranking: { source: 'none', completedRentals: 0 } };
}
const api = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://fixture');
  res.setHeader('Content-Type', 'application/json');
  if (req.method !== 'GET') { violations.push(`upstream write ${req.url}`); res.writeHead(405); return res.end('{}'); }
  if (url.pathname === '/v1/categories') return res.end(JSON.stringify({ items: categories }));
  if (url.pathname === '/v1/catalogue') { requests.push({ layer: 'SSR', url: url.toString() }); return res.end(JSON.stringify(response(url, req.headers.cookie ? anna : null))); }
  violations.push(`unexpected upstream ${req.url}`); res.writeHead(404); res.end('{}');
});
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const carousel = 'section[aria-labelledby="catalogue-alternatives"]';
const alternativeCalls = () => requests.filter((r) => r.layer === 'browser' && new URL(r.url).searchParams.get('limit') === '8').map((r) => Object.fromEntries(new URL(r.url).searchParams));
async function context(width, signed = false) {
  const ctx = await browser.newContext({ viewport: { width, height: 900 }, reducedMotion: 'reduce', hasTouch: width < 640 });
  if (signed) await ctx.addCookies([{ name: 'demo_session', value: 'a'.repeat(48), url: base }]);
  const posts = [];
  await ctx.route('**/*', async (route) => {
    const req = route.request(), url = new URL(req.url());
    if (url.origin !== base) return route.abort('blockedbyclient');
    if (!url.pathname.startsWith('/api/')) return route.continue();
    const json = (body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    if (url.pathname.endsWith('/auth/session')) return json({ user: signed ? anna : null });
    if (url.pathname === '/api/market/catalogue') {
      requests.push({ layer: 'browser', url: url.toString() });
      if (url.searchParams.get('limit') === '8' && failAlternatives > 0) { failAlternatives--; return json({ error: { code: 'fixture_down', message: 'Try again' } }, 503); }
      if (url.searchParams.get('q') === 'dril') await delay(400);
      return json(response(url, signed ? anna : null));
    }
    if (url.pathname === '/api/market/rental-requests' && req.method() === 'POST') { posts.push(JSON.parse(req.postData())); return json({ error: { code: 'fixture_stop', message: 'Fixture stopped before publishing.' } }, 503); }
    if (/^\/api\/market\/listings\/[^/]+\/photos\/[0-2]$/.test(url.pathname)) return route.fulfill({ status: 200, contentType: 'image/png', body: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aG1sAAAAASUVORK5CYII=', 'base64') });
    if (url.pathname.endsWith('/search/config')) return json({ aiAvailable: false });
    if (signed && /\/(bookings|my-listings)$/.test(url.pathname)) return json({ items: [] });
    violations.push(`unexpected browser ${req.method()} ${url.pathname}`); return json({}, 404);
  });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (msg) => { if (msg.type() === 'error' && !/Failed to load resource/.test(msg.text())) errors.push(msg.text()); });
  page.setDefaultTimeout(10000);
  return { ctx, page, errors, posts };
}
async function run() {
  for (const width of [1280, 390]) {
    requests.length = 0;
    const { ctx, page, errors } = await context(width);
    // Unfiltered homepage: no carousel, no alternative queries.
    await page.goto(base);
    await page.waitForLoadState('networkidle');
    await delay(400);
    assert.equal(await page.locator(carousel).count(), 0);
    assert.equal(await page.getByRole('heading', { name: 'Search results' }).count(), 0);
    assert.deepEqual(alternativeCalls(), []);

    // Search with matches: main results first, then the separated carousel.
    await page.goto(`${base}/?q=drill&category=tools&city=Stockholm&startDate=2027-01-10&endDate=2027-01-12`);
    await page.locator(`${carousel} [role=listitem]`).first().waitFor();
    await page.waitForLoadState('networkidle');
    assert.deepEqual(await page.locator('.hd-grid .hd-card__title').allTextContents(), ['Drill Alpha', 'Drill Beta']);
    assert.equal(await page.getByRole('heading', { name: 'Search results', exact: true }).count(), 1);
    assert.equal(await page.locator('#catalogue h2, .results-summary').filter({ hasText: /exact/i }).count(), 0, 'never labelled exact');
    const calls = alternativeCalls();
    assert.equal(calls.length, 2, 'at most two bounded queries');
    assert.deepEqual(calls[0], { q: 'drill', category: 'tools', startDate: '2027-01-10', endDate: '2027-01-12', sort: 'recommended', offset: '0', limit: '8' });
    assert.deepEqual(calls[1], { category: 'tools', city: 'Stockholm', startDate: '2027-01-10', endDate: '2027-01-12', sort: 'recommended', offset: '0', limit: '8' });
    const slides = page.locator(`${carousel} [role=listitem]`);
    const titles = await slides.locator('h3').allTextContents();
    assert.deepEqual(titles, ['Drill Uppsala', 'Drill Malmö', 'Drill Annas', 'Saw 1', 'Saw 2', 'Saw 3', 'Saw 4', 'Saw 5', 'Saw 6']);
    // Minimal cards: photo, category, title, city and price per day only; no reasons, dates, history or heart.
    for (const index of [0, 3]) {
      const lines = (await slides.nth(index).innerText()).split('\n').map((line) => line.trim()).filter(Boolean);
      assert.equal(lines.length, 3, `slide ${index}: category, title, city · price only (${lines})`);
      assert.equal(lines[0], 'Tools'); assert.equal(lines[1], titles[index]); assert.match(lines[2], /^\S.*·.*SEK.*\d.*\/\s*day$/);
      assert.equal(await slides.nth(index).locator('img').count(), 1, 'one photo');
    }
    assert.match(await page.locator(carousel).innerText(), /From a broader search, outside your exact filters\./);
    assert.doesNotMatch(await page.locator(carousel).innerText(), /Same search|broader item search|Date range checked|different item|not a text match|Rented|score|Save|favou?rite/i);
    assert.equal(await page.locator(`${carousel} [aria-pressed], .hd-grid [aria-pressed], .hd-card__fav`).count(), 0, 'no heart in either view');
    // Order on the page: results grid, divider section with carousel, then the wanted prompt.
    const order = await page.evaluate(() => ['.hd-grid', 'section[aria-labelledby="catalogue-alternatives"]', '#still-looking'].map((s) => Math.round(document.querySelector(s).getBoundingClientRect().top + scrollY)));
    assert.ok(order[0] < order[1] && order[1] < order[2], `order ${order}`);
    assert.equal(await page.getByRole('heading', { name: 'Can’t find what you need?' }).count(), 1);
    const promptText = await page.locator('aside[aria-labelledby="still-looking"]').innerText();
    assert.match(promptText, /shows other members what people need, so someone who has the item can list it/);
    assert.doesNotMatch(promptText, /reply privately|notif|alert|guaranteed/i);
    assert.equal(await page.locator('aside[aria-labelledby="still-looking"] input[name=searchSource]').inputValue(), 'traditional');
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false, 'no page overflow');
    // Carousel scrolls by itself: touch swipe on mobile, buttons/keyboard on desktop.
    const track = page.locator(`${carousel} [role=list]`);
    assert.equal(await track.getAttribute('tabindex'), '0');
    if (width >= 640) {
      await page.locator(carousel).hover();
      await page.getByRole('button', { name: 'Next suggestions' }).click();
      await page.waitForFunction((s) => document.querySelector(s).scrollLeft > 0, `${carousel} [role=list]`);
    } else {
      await track.evaluate((node) => { node.scrollLeft = 300; });
      await page.waitForFunction((s) => document.querySelector(s).scrollLeft > 0, `${carousel} [role=list]`);
    }
    // Lazy photos in both main grid and carousel.
    assert.ok((await page.locator(`${carousel} img`).evaluateAll((imgs) => imgs.every((img) => img.loading === 'lazy'))));

    // Expand: only the city changes, and the controls show it.
    const before = requests.length;
    await page.getByRole('button', { name: 'Search all cities', exact: true }).click();
    await page.waitForFunction(() => document.querySelectorAll('.hd-grid .hd-card').length === 5);
    const main = requests.slice(before).find((r) => r.layer === 'browser' && new URL(r.url).searchParams.get('limit') === '12');
    assert.deepEqual(Object.fromEntries(new URL(main.url).searchParams), { q: 'drill', category: 'tools', startDate: '2027-01-10', endDate: '2027-01-12', sort: 'recommended', offset: '0', limit: '12' });
    assert.ok(!new URL(page.url()).searchParams.get('city'), 'city cleared (an empty city= keeps saved defaults from re-applying)');
    assert.equal(new URL(page.url()).searchParams.get('q'), 'drill');
    await page.waitForLoadState('networkidle');
    // No city left: only a same-category carousel, minus the five main drills.
    await page.locator(`${carousel} [role=listitem]`).first().waitFor();
    const after = await page.locator(`${carousel} [role=listitem] h3`).allTextContents();
    assert.ok(after.every((t) => !t.startsWith('Drill')), after.join());
    await page.getByRole('button', { name: 'Show all Tools', exact: true }).click();
    await page.waitForFunction(() => new URL(location.href).searchParams.get('q') === null);
    assert.equal(new URL(page.url()).searchParams.get('category'), 'tools');
    assert.equal(new URL(page.url()).searchParams.get('startDate'), '2027-01-10');
    await page.waitForLoadState('networkidle');
    await delay(400);
    assert.equal(await page.locator(carousel).count(), 0, 'category-only search has nothing outside it');

    // Zero results, free text with a city: other-cities only; nothing there, so no generic carousel.
    await page.goto(`${base}/?q=spaceship&city=Stockholm`);
    await page.getByRole('heading', { name: 'No items found this time.' }).waitFor();
    await page.waitForLoadState('networkidle');
    await delay(400);
    assert.equal(await page.locator(carousel).count(), 0);
    assert.deepEqual(alternativeCalls().filter((c) => c.q === 'spaceship'), [{ q: 'spaceship', sort: 'recommended', offset: '0', limit: '8' }]);
    assert.equal(await page.getByRole('heading', { name: 'Can’t find what you need?' }).count(), 1);
    // Zero results in the city, but the item exists elsewhere.
    await page.goto(`${base}/?q=drill&city=Göteborg`);
    await page.locator(`${carousel} [role=listitem]`).first().waitFor();
    assert.equal(await page.locator('.hd-grid .hd-card').count(), 0);
    { const first = await page.locator(`${carousel} [role=listitem]`).first().innerText(); assert.doesNotMatch(first, /Göteborg|outside|Same search/, 'out-of-city alternative card shows its own city and no reason'); assert.match(first, /^Tools\s+\S/); }

    // Alternatives error is distinct from zero and does not touch main results.
    failAlternatives = 2;
    await page.goto(`${base}/?q=saw&city=Stockholm`);
    await page.locator('[data-alternatives=error]').waitFor();
    assert.equal(await page.locator('.hd-grid .hd-card').count(), 6);
    await page.getByRole('button', { name: 'Try again', exact: true }).click();
    await page.locator(`${carousel} [role=listitem]`).first().waitFor();
    assert.match(await page.locator(`${carousel}`).innerText(), /Saw Göteborg/);

    // Race: a slow earlier query's alternatives never render for the newer one.
    await page.goto(`${base}/?city=Stockholm`);
    await page.waitForLoadState('networkidle');
    if (width < 640) await page.getByRole('button', { name: 'Open search', exact: true }).click();
    const input = page.locator(width < 640 ? '#sheet-q' : '#q');
    await input.fill('dril');
    await delay(50);
    await input.fill('camera');
    await input.press('Enter');
    await page.locator(`${carousel} [role=listitem]`).first().waitFor();
    await delay(700);
    const raced = await page.locator(`${carousel} [role=listitem] h3`).allTextContents();
    assert.deepEqual(raced, ['Lens Stockholm'], raced.join());
    assert.deepEqual(errors, []);
    await ctx.close();
    console.log(`ok - ${width}px results first, bounded alternatives (2×limit8), minimal cards without reasons or hearts, explicit expand, zero/error/race, no generic fallback`);
  }

  // Wanted request carries the derived search source through GET to the POST body.
  const { ctx, page, errors, posts } = await context(1280, true);
  await page.goto(`${base}/?q=spaceship&city=Stockholm`);
  await page.getByRole('heading', { name: 'No items found this time.' }).waitFor();
  await page.locator('#q:visible').first().press('Enter');
  assert.equal(await page.locator('aside[aria-labelledby="still-looking"] input[name=searchSource]').inputValue(), 'traditional');
  await page.locator('aside[aria-labelledby="still-looking"] form').evaluate((form) => form.requestSubmit());
  await page.waitForURL(/\/requests\/new/);
  assert.equal(new URL(page.url()).searchParams.get('searchSource'), 'traditional');
  await page.getByLabel('Details').fill('Fictional fixture details for a spaceship.');
  await page.getByLabel('From').fill('2027-01-10');
  await page.getByLabel('Through').fill('2027-01-11');
  await page.getByRole('button', { name: 'Publish request' }).click();
  await page.getByRole('alert').waitFor();
  assert.equal(posts.length, 1);
  assert.equal(posts[0].searchSource, 'traditional');
  assert.equal(posts[0].city, 'Stockholm');
  // A forged source is dropped, not forwarded.
  await page.goto(`${base}/requests/new?title=Spaceship%20wanted&city=Stockholm&searchSource=admin`);
  await page.getByLabel('Details').fill('Fictional fixture details for a spaceship.');
  await page.getByLabel('From').fill('2027-01-10');
  await page.getByLabel('Through').fill('2027-01-11');
  await page.getByRole('button', { name: 'Publish request' }).click();
  await page.waitForFunction(() => document.querySelector('[role=alert]'));
  await delay(200);
  assert.equal(posts.length, 2);
  assert.equal('searchSource' in posts[1], false);
  assert.deepEqual(errors, []);
  await ctx.close();
  console.log('ok - wanted request searchSource GET→POST, forged source dropped, no real publish');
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
  } catch (error) { console.error(output.slice(-3000)); console.error(JSON.stringify(requests.slice(-8), null, 2)); for (const ctx of browser?.contexts() || []) for (const page of ctx.pages()) console.error(page.url(), (await page.locator('main').first().innerText().catch(() => '')).slice(-3000)); throw error; }
  finally { await browser?.close(); preview?.kill('SIGTERM'); await new Promise((resolve) => api.close(resolve)); }
})().catch((error) => { console.error(error); process.exitCode = 1; });
