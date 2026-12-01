/* Local-only delayed data/image QA. Starts owned webpack dev + mock API, GETs only.
 * PLAYWRIGHT_MODULE=/path/playwright-core CHROME_PATH=/path/chrome node apps/web/qa/loading-skeletons.cjs
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { spawn } = require('node:child_process');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright-core');
const root = path.resolve(__dirname, '../../..');
const base = 'http://127.0.0.1:4820';
const out = path.join(root, 'apps/web/test-results/loading-skeletons');
const photo = fs.readFileSync(path.join(__dirname, '../public/demo-images/tripod.jpg'));
const id = 'aaaaaaaa-0000-4000-8000-000000000001';
const listing = { id, title: 'Uploaded fixture kit', description: 'Fictional loading fixture', category: 'tools', city: 'Stockholm', dailyPriceSek: 100, hasPhoto: true, photoCount: 3 };
const pageData = { items: [listing], total: 2, nextOffset: 1, cities: ['Stockholm'], nextAvailable: {}, ranking: { source: 'none', completedRentals: 0 } };
let server, browser, log = '', dataGate;
const gates = new Set();
function gate() { let release; const promise = new Promise((ok) => { release = ok; }); const value = { promise, release: () => { release(); gates.delete(value); } }; gates.add(value); return value; }
const json = (res, body, status = 200) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
const api = http.createServer(async (req, res) => {
  if (req.method !== 'GET') return json(res, {}, 405);
  const url = new URL(req.url, base);
  if (url.pathname === '/v1/categories') return json(res, { items: [{ slug: 'tools', name: 'Tools' }] });
  if (url.pathname === '/v1/catalogue') { if (dataGate) await dataGate.promise; return json(res, pageData); }
  if (url.pathname === '/v1/listings') return json(res, { items: [listing], total: 1 });
  if (url.pathname === `/v1/listings/${id}`) return json(res, listing);
  return json(res, {}, 404);
});
async function context(width, motion) {
  const ctx = await browser.newContext({ viewport: { width, height: 900 }, reducedMotion: motion });
  await ctx.addInitScript(() => Object.defineProperty(navigator, 'connection', { value: { saveData: true }, configurable: true }));
  const images = [gate(), gate(), gate()];
  let clientGate = null, failData = false, hydrateGate = null, availabilityGate = null, failAvailability = false;
  await ctx.route('**/*', async (route) => {
    const req = route.request(), url = new URL(req.url());
    if (url.origin !== base || req.method() !== 'GET') return route.abort('blockedbyclient');
    if (hydrateGate && url.pathname.includes('/_next/') && url.pathname.endsWith('.js')) await hydrateGate.promise;
    const imageIndex = /\/photos\/(\d)$/.exec(url.pathname);
    if (imageIndex) { const n = Number(imageIndex[1]); await images[n].promise; return route.fulfill({ status: n === 1 ? 503 : 200, contentType: 'image/jpeg', body: n === 1 ? '' : photo }); }
    if (!url.pathname.startsWith('/api/')) return route.continue();
    const reply = (body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    if (url.pathname.endsWith('/auth/session')) return reply({ user: null });
    if (url.pathname.endsWith('/availability')) {
      if (availabilityGate) await availabilityGate.promise;
      return failAvailability ? reply({ error: { code: 'fixture_down', message: 'Unavailable' } }, 503) : reply({ listingId: id, owner: { id: 'bbbbbbbb-0000-4000-8000-000000000001', name: 'Fixture owner' }, blocked: [], today: '2026-11-28', maxDate: '2027-11-28', checkoutAvailable: true, checkoutMaxTotalSek: 10000 });
    }
    if (url.pathname.endsWith('/catalogue')) {
      if (clientGate) await clientGate.promise;
      if (failData) return reply({ error: { code: 'fixture_down', message: 'Fixture unavailable' } }, 503);
      if (url.searchParams.get('offset') === '1') return reply({ ...pageData, items: [{ ...listing, id: 'aaaaaaaa-0000-4000-8000-000000000002', title: 'Second fixture kit' }], nextOffset: null });
      return reply(pageData);
    }
    if (url.pathname.endsWith('/ai/config')) return reply({ enabled: false, mode: 'rules' });
    return reply({}, 404);
  });
  const page = await ctx.newPage(); page.setDefaultTimeout(15000);
  const errors = []; page.on('pageerror', (error) => errors.push(error.message));
  return { ctx, page, images, errors, data: (value, fail = false) => { clientGate = value; failData = fail; }, hydration: (value) => { hydrateGate = value; }, availability: (value, fail = false) => { availabilityGate = value; failAvailability = fail; } };
}
async function screenshot(page, name) { await page.screenshot({ path: path.join(out, name + '.png'), fullPage: false }); }
async function run() {
  fs.mkdirSync(out, { recursive: true });
  await new Promise((ok, fail) => { api.once('error', fail); api.listen(4821, '127.0.0.1', ok); });
  server = spawn(process.execPath, [path.join(root, 'node_modules/next/dist/bin/next'), 'dev', '--webpack', '--hostname', '127.0.0.1', '--port', '4820'], { cwd: path.join(root, 'apps/web'), env: { ...process.env, API_BASE_URL: 'http://127.0.0.1:4821', NEXT_TELEMETRY_DISABLED: '1' }, stdio: ['ignore', 'pipe', 'pipe'] });
  await new Promise((ok, fail) => { const timeout = setTimeout(() => fail(new Error('web startup timeout: ' + log)), 30000); const read = (chunk) => { log += chunk; if (/Ready in/.test(log)) { clearTimeout(timeout); ok(); } }; server.stdout.on('data', read); server.stderr.on('data', read); server.once('exit', (code) => { clearTimeout(timeout); fail(new Error('web exited ' + code + ': ' + log)); }); });
  browser = await chromium.launch({ executablePath: process.env.CHROME_PATH, headless: true });
  for (const width of [390, 1280]) for (const motion of ['no-preference', 'reduce']) {
    const { ctx, page, images, errors, data, availability } = await context(width, motion);
    const prefix = width + '-' + motion;
    dataGate = gate();
    const navigation = page.goto(base + '/?city=&startDate=&endDate=', { waitUntil: 'domcontentloaded' }); navigation.catch(() => {});
    await page.locator('[data-catalogue-skeleton]:visible').first().waitFor();
    assert.match(await page.locator('#catalogue-heading:visible').innerText(), /Catalogue/);
    const skeleton = page.locator('.hd-skeleton:visible').first();
    assert.equal(await skeleton.getAttribute('aria-hidden'), 'true');
    assert.equal(await skeleton.evaluate((el) => getComputedStyle(el).animationName), motion === 'reduce' ? 'none' : 'skeleton-pulse');
    const pendingGeometry = await page.locator('[data-catalogue-skeleton]:visible .hd-card').first().evaluate((el) => { const r = el.getBoundingClientRect(); return { top: r.top + scrollY, left: r.left, width: r.width, height: r.height }; });
    await screenshot(page, prefix + '-data-pending');
    dataGate.release(); dataGate = null; await navigation;
    const gallery = page.getByRole('group', { name: 'Uploaded fixture kit photos' }).first();
    await gallery.waitFor();
    const loadedGeometry = await page.locator('[data-listing-id]').first().evaluate((el) => { const r = el.getBoundingClientRect(); return { top: r.top + scrollY, left: r.left, width: r.width, height: r.height }; });
    console.log('GEOMETRY', prefix, JSON.stringify({ pendingGeometry, loadedGeometry }));
    for (const key of ['top', 'left', 'width', 'height']) assert.ok(Math.abs(pendingGeometry[key] - loadedGeometry[key]) < 1, 'catalogue skeleton preserves first-card ' + key);
    await gallery.scrollIntoViewIfNeeded();
    await gallery.locator('[aria-busy=true]').waitFor();
    assert.equal(await gallery.locator('.hd-skeleton').count(), 1);
    const before = await gallery.locator('.hd-card__media').boundingBox();
    await screenshot(page, prefix + '-image-pending');
    images[0].release(); await gallery.locator('[aria-busy=false]').waitFor();
    assert.equal(await gallery.locator('.hd-skeleton').count(), 0);
    assert.equal(await gallery.locator('img').evaluate((el) => el.complete && el.naturalWidth > 0 && getComputedStyle(el).opacity === '1'), true);
    const loaded = await gallery.locator('.hd-card__media').boundingBox();
    assert.equal(before.height, loaded.height, 'image loading preserves media height');
    const dots = gallery.getByRole('button', { name: /^Show photo/ });
    await dots.nth(1).click(); await gallery.locator('[aria-busy=true]').waitFor();
    assert.match(await gallery.locator('img').getAttribute('src'), /photos\/1$/);
    images[1].release(); await gallery.getByText('Photo unavailable', { exact: true }).waitFor();
    assert.equal(await gallery.locator('.hd-skeleton').count(), 0, 'failure ends shimmer');
    assert.equal(await gallery.locator('[aria-busy=true]').count(), 0);
    await screenshot(page, prefix + '-image-failed');
    await dots.nth(2).click(); await gallery.locator('[aria-busy=true]').waitFor();
    assert.match(await gallery.locator('img').getAttribute('src'), /photos\/2$/);
    images[2].release(); await gallery.locator('[aria-busy=false]').waitFor();
    await dots.nth(0).click(); await gallery.locator('[aria-busy=false]').waitFor();
    assert.equal(await gallery.locator('.hd-skeleton').count(), 0, 'loaded URL resets independently of prior failure');
    const more = gate(); data(more); await page.getByRole('button', { name: 'Load more items', exact: true }).click();
    await page.getByText('Loading more items…', { exact: true }).waitFor();
    assert.equal(await page.locator('[data-listing-id]').count(), 1, 'loaded cards remain during pagination');
    assert.equal(await page.locator('[data-catalogue-skeleton]').count(), 0);
    more.release(); await page.getByRole('heading', { name: 'Second fixture kit' }).waitFor();
    data(null);
    const delayed = gate(); data(delayed, true);
    await page.locator('#catalogue-sort').selectOption('price-desc');
    await page.locator('[data-catalogue-skeleton]').waitFor();
    delayed.release();
    await page.getByRole('alert').filter({ hasText: 'We couldn’t load these items' }).waitFor();
    assert.equal(await page.locator('[data-catalogue-skeleton]').count(), 0, 'data errors never remain shimmer');
    await screenshot(page, prefix + '-data-failed');
    data(null); await page.getByRole('button', { name: 'Try again', exact: true }).click();
    await page.getByRole('heading', { name: 'Uploaded fixture kit' }).waitFor();
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    await page.evaluate(() => document.documentElement.dataset.theme = 'dark');
    await screenshot(page, prefix + '-dark-loaded');
    const availabilityDelay = gate(); availability(availabilityDelay, true);
    await page.goto(base + '/listings/' + id, { waitUntil: 'domcontentloaded' });
    await page.locator('[data-availability-skeleton]').waitFor({ state: 'attached' });
    await page.evaluate(() => document.documentElement.dataset.theme = 'dark');
    assert.notEqual(await page.locator('[data-availability-skeleton] .hd-skeleton').first().evaluate((el) => getComputedStyle(el).backgroundColor), 'rgb(230, 230, 230)', 'dark skeleton uses dark semantic token');
    const booking = page.getByRole('complementary', { name: 'Booking', exact: true });
    if (width >= 1024) {
      await booking.scrollIntoViewIfNeeded();
      assert.match(await booking.innerText(), /Request to rent[\s\S]*SEK\s100/);
      assert.equal(await booking.locator('.hd-skeleton').count(), 46);
    } else {
      assert.equal(await page.getByRole('button', { name: 'Choose dates', exact: true }).isDisabled(), true);
      assert.match(await page.locator('.hd-mbar:visible').innerText(), /SEK\s100[\s\S]*Loading availability/);
    }
    await screenshot(page, prefix + '-availability-pending-dark');
    availabilityDelay.release();
    await page.getByRole('button', { name: 'Try again', exact: true }).and(page.locator(':visible')).waitFor();
    assert.equal(await page.locator('[data-availability-skeleton]').count(), 0);
    await screenshot(page, prefix + '-availability-failed-dark');
    availability(null);
    await page.getByRole('button', { name: 'Try again', exact: true }).and(page.locator(':visible')).click();
    await page.locator('table[aria-label^="Availability for"]').waitFor({ state: 'attached' });
    if (width < 1024) {
      await page.getByRole('button', { name: 'Choose dates', exact: true }).click();
      await page.getByRole('dialog').waitFor();
      assert.equal(await page.getByRole('dialog').locator('.hd-skeleton').count(), 0, 'calendar modal opens with actual available data');
    }
    assert.deepEqual(errors, []);
    console.log('PASS', prefix, 'SSR + client delay/error/retry, image delay/error/URL changes, retained pagination, availability delay/error/retry, loaded modal, layout, dark');
    await ctx.close();
  }
  // Load the SSR image before hydration scripts: complete=true must clear the placeholder even when load fired early.
  const fixture = await context(1280, 'reduce');
  fixture.images.forEach((image) => image.release());
  const hydration = gate(); fixture.hydration(hydration);
  const navigation = fixture.page.goto(base + '/listings/' + id, { waitUntil: 'domcontentloaded' }); navigation.catch(() => {});
  await fixture.page.locator('img[src$="photos/0"]').first().waitFor({ state: 'attached' });
  await fixture.page.waitForFunction(() => { const image = document.querySelector('img[src$="photos/0"]'); return image?.complete && image.naturalWidth > 0; });
  assert.equal(await fixture.page.locator('[aria-busy=true] img[src$="photos/0"]').count(), 1);
  hydration.release(); await navigation;
  await fixture.page.locator('[aria-busy=false] img[src$="photos/0"]').first().waitFor();
  console.log('PASS early-complete image before hydration');
  await fixture.ctx.close();
}
run().then(() => console.log('loading skeleton QA passed; screenshots:', out)).catch((error) => { console.error(error); console.error(log.slice(-5000)); process.exitCode = 1; }).finally(async () => { for (const item of gates) item.release(); await browser?.close(); server?.kill('SIGTERM'); api.close(); });
