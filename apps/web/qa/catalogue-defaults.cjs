/* Isolated production fixture: no live API, accounts, database, or writes.
 * Build web first. QA_PORT=4488 PLAYWRIGHT_MODULE=... CHROME_PATH=... node apps/web/qa/catalogue-defaults.cjs
 */
const assert = require('node:assert/strict');
const http = require('node:http');
const path = require('node:path');
const { spawn } = require('node:child_process');
const root = path.resolve(__dirname, '../../..');
const base = `http://127.0.0.1:${process.env.QA_PORT || 4488}`;
const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const anna = { id: id(1), name: 'Anna Lind', email: 'anna@demo.example' };
const erik = { id: id(2), name: 'Erik Berg', email: 'erik@demo.example' };
const cities = ['Göteborg', 'Malmö', 'Stockholm'];
const listings = cities.map((city, i) => ({ id: id(10 + i), title: `${city} drill`, description: 'Fictional drill', city, category: 'tools', dailyPriceSek: 20, owner: { id: id(3), name: 'Fixture owner' } }));
const requests = [], violations = [];
let preview, browser, output = '';
const result = (url, items = listings) => {
  const q = url.searchParams;
  items = items.filter((item) => !q.get('city') || item.city === q.get('city'));
  const total = items.length;
  items = items.slice(0, Number(q.get('limit') || 12));
  return { items, total, nextOffset: null, cities, nextAvailable: {}, ranking: { source: 'none', completedRentals: 0 } };
};
const api = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://fixture');
  res.setHeader('Content-Type', 'application/json');
  if (url.pathname === '/v1/categories') return res.end(JSON.stringify({ items: [{ slug: 'tools', name: 'Tools' }] }));
  if (url.pathname === '/v1/catalogue') { requests.push({ layer: 'server', url: url.toString() }); return res.end(JSON.stringify(result(url))); }
  violations.push(`Unexpected server ${req.method} ${req.url}`); res.writeHead(404); res.end('{}');
});
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function fixture({ user = null, saved, choices, failOwn = false, blocked = false, width = 1280, slowOwn = false, wrongOwner = false } = {}) {
  const ctx = await browser.newContext({ viewport: { width, height: 900 } });
  let identity = user;
  const ownRequests = [], catalogueRequests = [], errors = [];
  await ctx.addInitScript(({ identity, saved, choices, blocked }) => {
    if (saved !== undefined) localStorage.setItem(`demo.catalogue.city.v1:${identity}`, saved);
    if (choices) sessionStorage.setItem(`demo.catalogue.choices.v1:${identity}`, JSON.stringify(choices));
    if (blocked) for (const method of ['getItem', 'setItem']) Storage.prototype[method] = () => { throw new Error('Storage blocked by fixture'); };
    navigator.geolocation.getCurrentPosition = () => { throw new Error('Unsolicited geolocation'); };
    window.IntersectionObserver = class { observe() {} disconnect() {} unobserve() {} };
  }, { identity: user?.id ?? 'anonymous', saved, choices, blocked });
  await ctx.route('**/*', async (route) => {
    const req = route.request(), url = new URL(req.url());
    if (url.origin !== base) return route.abort('blockedbyclient');
    if (!url.pathname.startsWith('/api/')) return route.continue();
    const json = (value, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(value) });
    if (url.pathname.endsWith('/auth/session')) return json({ user: identity });
    if (url.pathname.endsWith('/auth/logout')) { identity = null; return json({ ok: true }); }
    if (url.pathname.endsWith('/auth/login')) { identity = erik; return json({ user: identity }); }
    if (url.pathname === '/api/market/my-listings') {
      ownRequests.push({ url: url.toString(), identity: identity?.id });
      if (slowOwn) await delay(500);
      if (failOwn) return json({ error: { code: 'fixture_error', message: 'Unavailable' } }, 503);
      const own = { ...listings[identity?.id === erik.id ? 0 : 1], owner: wrongOwner ? erik : identity };
      return json(result(url, [own]));
    }
    if (url.pathname === '/api/market/catalogue') { catalogueRequests.push(url.toString()); return json(result(url)); }
    if (url.pathname.endsWith('/search/config')) return json({ aiAvailable: false });
    if (url.pathname.endsWith('/favorites') || url.pathname.endsWith('/bookings')) return json({ items: [] });
    violations.push(`Unexpected browser ${req.method()} ${url.pathname}`); return json({}, 404);
  });
  const page = await ctx.newPage(); page.setDefaultTimeout(10000);
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (msg) => { if (msg.type() === 'error' && !/Failed to load resource/.test(msg.text())) errors.push(msg.text()); });
  async function ready() { await page.locator('.results-summary').waitFor(); await page.waitForFunction(() => document.querySelector('.hd-grid .hd-card')); }
  return { ctx, page, ownRequests, catalogueRequests, errors, ready };
}
async function assertMatching(f, city) {
  await f.ready();
  assert.equal(await f.page.locator('#city:visible').inputValue(), city);
  assert.equal(await f.page.locator('#catalogue-sort:visible').inputValue(), 'recommended');
  const latest = new URL(f.catalogueRequests.at(-1) ?? requests.at(-1).url);
  assert.equal(latest.searchParams.get('city') || '', city);
  await f.page.locator('button[aria-controls="catalogue-dates"]:visible').first().click();
  assert.equal(latest.searchParams.get('startDate') || '', await f.page.locator('#startDate:visible').inputValue());
  assert.equal(latest.searchParams.get('endDate') || '', await f.page.locator('#endDate:visible').inputValue());
  assert.equal(latest.searchParams.get('limit'), '12');
  await f.page.getByRole('button', { name: 'Close dates', exact: true }).click();
}
async function assertNoDates(f) {
  await f.ready();
  assert.equal(await f.page.getByRole('button', { name: 'When: Any dates', exact: true }).count(), 1);
  for (const value of [f.page.url(), ...f.catalogueRequests, requests.at(-1).url]) {
    const params = new URL(value).searchParams;
    assert.equal(params.has('startDate'), false, 'no implicit startDate in URL or result query');
    assert.equal(params.has('endDate'), false, 'no implicit endDate in URL or result query');
  }
}
async function run() {
  let f = await fixture();
  await f.page.goto(base); await assertMatching(f, ''); await assertNoDates(f);
  assert.equal(f.ownRequests.length, 0); await f.ctx.close();
  console.log('ok - cold anonymous search has Any dates and no date query parameters');
  f = await fixture({ user: anna, saved: 'Stockholm' });
  await f.page.goto(base); await assertMatching(f, 'Stockholm'); await assertNoDates(f);
  assert.equal(f.ownRequests.length, 0, 'saved valid city does not fetch own listings');
  assert.equal(new URL(f.page.url()).searchParams.has('city'), false, 'inferred city is not written to public URL');
  await f.page.locator('#city:visible').selectOption('Göteborg');
  await f.page.locator('button[aria-controls="catalogue-dates"]:visible').first().click();
  await f.page.locator('#startDate:visible').fill('2027-01-04');
  await f.page.locator('#endDate:visible').fill('2027-01-05');
  await f.page.waitForFunction(() => new URL(location.href).searchParams.get('endDate') === '2027-01-05');
  await f.page.getByRole('button', { name: 'Close dates', exact: true }).click();
  await assertMatching(f, 'Göteborg');
  await f.page.locator('button[aria-controls="catalogue-dates"]:visible').first().click();
  await f.page.getByRole('button', { name: 'Any dates', exact: true }).click();
  await f.page.getByRole('button', { name: 'Close dates', exact: true }).click();
  await f.page.getByRole('link', { name: 'Clear filters', exact: true }).click();
  await f.page.waitForFunction(() => document.querySelector('#city').value === '' && document.querySelector('[aria-label="When: Any dates"]'));
  await f.page.locator('a[href="/about"]').first().click(); await f.page.waitForURL('**/about');
  await f.page.goBack(); await f.ready();
  assert.equal(await f.page.locator('#city:visible').inputValue(), '');
  assert.equal(await f.page.getByRole('button', { name: 'When: Any dates', exact: true }).count(), 1);
  assert.equal(await f.page.evaluate(() => localStorage.getItem(`demo.catalogue.city.v1:${'00000000-0000-4000-8000-000000000001'}`)), '');
  assert.deepEqual(f.errors, []); await f.ctx.close();
  console.log('ok - saved city, no implicit dates, user-selected dates real query, recommended sort, clear and Back stay clear, private inferred city');

  f = await fixture({ user: anna }); await f.page.goto(base); await assertMatching(f, 'Malmö'); await assertNoDates(f);
  assert.equal(f.ownRequests.length, 1); assert.equal(new URL(f.ownRequests[0].url).searchParams.get('limit'), '1');
  await f.page.locator('[aria-label="Account menu for Anna Lind"]:visible').click();
  await f.page.getByRole('button', { name: 'Log out', exact: true }).click();
  await f.page.waitForFunction(() => document.querySelector('#city').value === '');
  await f.ready(); await assertNoDates(f);
  assert.equal(await f.page.locator('.hd-card:visible').count(), 3);
  await f.page.goto(base + '/login?next=%2F');
  await f.page.getByRole('button', { name: /Erik/ }).click();
  await f.page.waitForURL(base + '/');
  await assertMatching(f, 'Göteborg'); await assertNoDates(f);
  assert.equal(f.ownRequests.at(-1).identity, erik.id);
  assert.equal(await f.page.evaluate((key) => localStorage.getItem(key), `demo.catalogue.city.v1:${erik.id}`), null);
  assert.deepEqual(f.errors, []); await f.ctx.close();
  console.log('ok - bounded own-listing fallback after auth; Anna → signed-out → Erik identity isolation');

  f = await fixture({ user: anna, saved: 'Stockholm' });
  await f.page.goto(base + '/?city=Göteborg&startDate=2027-01-04&endDate=2027-01-05'); await assertMatching(f, 'Göteborg');
  assert.equal(f.ownRequests.length, 0); await f.ctx.close();
  f = await fixture({ saved: 'Stockholm' });
  await f.page.goto(base + '/?city=&startDate=&endDate='); await assertMatching(f, '');
  assert.equal(await f.page.getByRole('button', { name: 'When: Any dates', exact: true }).count(), 1); await f.ctx.close();
  console.log('ok - explicit URL and explicitly empty deep links win');

  f = await fixture({ user: anna, saved: 'Stale city', failOwn: true });
  await f.page.goto(base); await assertMatching(f, ''); assert.equal(f.ownRequests.length, 1); await f.ctx.close();
  f = await fixture({ user: anna, blocked: true });
  await f.page.goto(base); await assertMatching(f, 'Malmö');
  await f.page.getByRole('link', { name: 'Clear filters', exact: true }).click();
  await f.page.locator('a[href="/about"]').first().click(); await f.page.waitForURL('**/about'); await f.page.goBack(); await f.ready();
  assert.equal(await f.page.locator('#city:visible').inputValue(), '');
  assert.equal(await f.page.getByRole('button', { name: 'When: Any dates', exact: true }).count(), 1);
  assert.deepEqual(f.errors, []); await f.ctx.close();
  console.log('ok - stale history rejected, own-listings API failure safe, blocked storage clear survives navigation');

  f = await fixture({ user: anna, choices: { city: 'Stockholm', startDate: '2027-02-01', endDate: '2027-02-02' } });
  await f.page.goto(base); await assertMatching(f, 'Stockholm');
  await assertNoDates(f);
  await f.page.goto(base + '/?startDate=2027-02-01&endDate=2027-02-02'); await assertMatching(f, 'Stockholm');
  assert.equal(await f.page.getByRole('button', { name: 'When: 2027-02-01 – 2027-02-02', exact: true }).count(), 1);
  await f.ctx.close();
  f = await fixture({ user: anna, wrongOwner: true }); await f.page.goto(base); await assertMatching(f, ''); await f.ctx.close();
  f = await fixture({ user: anna, slowOwn: true }); await f.page.goto(base);
  await f.page.locator('[data-defaults-pending="true"]:visible').waitFor();
  assert.equal(await f.page.locator('.hd-card:visible').count(), 0, 'no stale cards during own-city resolution');
  await f.page.locator('[aria-label="Account menu for Anna Lind"]:visible').click();
  await f.page.getByRole('button', { name: 'Log out', exact: true }).click();
  await f.ready(); await delay(600);
  assert.equal(await f.page.locator('#city:visible').inputValue(), '', 'late own-city response cannot affect the next identity');
  assert.deepEqual(f.errors, []); await f.ctx.close();
  console.log('ok - old saved dates ignored on bare navigation, explicit dates retained, wrong-owner response rejected, pending fallback hides cards, late account response ignored');

  f = await fixture({ width: 390 }); await f.page.goto(base); await f.ready();
  await f.page.getByRole('button', { name: 'Open search', exact: true }).click();
  assert.equal(await f.page.locator('#sheet-city').inputValue(), '');
  assert.equal(f.ownRequests.length, 0); assert.deepEqual(f.errors, []); await f.ctx.close();
  console.log('ok - signed-out no history remains All cities on compact search, no own-listing fetch');
  assert.deepEqual(violations, []);
  assert.ok(requests.every((r) => new URL(r.url).searchParams.get('limit') === '12'));
}
(async () => {
  await new Promise((resolve) => api.listen(0, '127.0.0.1', resolve));
  preview = spawn(process.execPath, [path.join(root, 'node_modules/next/dist/bin/next'), 'start', '--hostname', '127.0.0.1', '--port', new URL(base).port], { cwd: path.join(root, 'apps/web'), env: { ...process.env, API_BASE_URL: `http://127.0.0.1:${api.address().port}`, NEXT_TELEMETRY_DISABLED: '1' }, stdio: ['ignore', 'pipe', 'pipe'] });
  preview.stdout.on('data', (chunk) => { output += chunk; }); preview.stderr.on('data', (chunk) => { output += chunk; });
  try {
    for (let i = 0; i < 100; i++) { try { if ((await fetch(base + '/healthz')).ok) break; } catch {} await delay(100); }
    const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright-core');
    browser = await chromium.launch({ executablePath: process.env.CHROME_PATH, headless: true });
    await run();
  } catch (error) {
    console.error(output);
    for (const ctx of browser?.contexts() || []) for (const page of ctx.pages()) console.error((await page.locator('body').innerText()).slice(-4000));
    throw error;
  } finally { await browser?.close(); preview?.kill('SIGTERM'); await new Promise((resolve) => api.close(resolve)); }
})().catch((error) => { console.error(error); process.exitCode = 1; });
