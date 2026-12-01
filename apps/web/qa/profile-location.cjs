/* Production /account QA against an in-memory fictional API, through the real
 * Next proxy. No temporary app routes, database, keys, external requests or AI.
 * Build web first; then PLAYWRIGHT_MODULE=/path/playwright-core CHROME_PATH=/path/chrome
 * node apps/web/qa/profile-location.cjs. Optional QA_PORT=4524 QA_API_PORT=4525. */
const assert = require('node:assert/strict');
const http = require('node:http');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright-core');
const root = path.resolve(__dirname, '../../..');
const base = `http://127.0.0.1:${process.env.QA_PORT || 4524}`;
const apiPort = Number(process.env.QA_API_PORT || 4525);
const users = [1, 2].map(n => ({ id: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`, name: `Fictional QA ${n}`, email: `qa${n}@example.test` }));
const tokens = ['a'.repeat(64), 'b'.repeat(64)];
const cities = ['Göteborg', 'Lund', 'Malmö', 'Stockholm'];
const profiles = new Map();
const profileRequests = [], violations = [];
const emptyCatalogue = { items: [], total: 0, nextOffset: null, cities, nextAvailable: {}, ranking: { source: 'none', completedRentals: 0 } };
let preview, browser, output = '';
function current(req) { const token = /(?:^|;\s*)demo_session=([ab]{64})(?:;|$)/.exec(req.headers.cookie || '')?.[1]; return users[tokens.indexOf(token)] || null; }
function profile(user) {
  const value = profiles.get(user.id) || { manualCity: null, deviceCity: null };
  const inferred = user.id === users[0].id ? 'Lund' : 'Malmö';
  return { ...value, city: value.manualCity || value.deviceCity || inferred, source: value.manualCity ? 'manual' : value.deviceCity ? 'device' : 'listings', confidence: value.manualCity ? 'explicit' : 'high', evidenceCount: 2, mismatch: !!value.manualCity && !!value.deviceCity && value.manualCity !== value.deviceCity, cities };
}
const api = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://fixture');
  const json = (body, status = 200) => { res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'private, no-store' }); res.end(JSON.stringify(body)); };
  const user = current(req);
  let body = {};
  if (req.method === 'POST' || req.method === 'PUT') {
    let text = ''; for await (const chunk of req) text += chunk;
    try { body = JSON.parse(text); } catch { return json({ error: { code: 'invalid_json', message: 'Send JSON.' } }, 400); }
  }
  if (url.pathname === '/v1/auth/session') return json({ user });
  if (url.pathname === '/v1/auth/logout' && req.method === 'POST') { res.setHeader('Set-Cookie', 'demo_session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0'); return json({ ok: true }); }
  if (url.pathname === '/v1/auth/login' && req.method === 'POST') {
    const index = users.findIndex(candidate => candidate.email === body.email);
    if (index < 0 || body.password !== 'Fictional-QA-only!') return json({ error: { code: 'unauthorized', message: 'Fictional credentials only.' } }, 401);
    res.setHeader('Set-Cookie', `demo_session=${tokens[index]}; Path=/; HttpOnly; SameSite=Lax`); return json({ user: users[index] });
  }
  if (url.pathname === '/v1/profile-location') {
    profileRequests.push({ method: req.method, userId: user?.id, expected: req.headers['x-demo-expected-user'], body });
    if (!user) return json({ error: { code: 'unauthorized', message: 'Sign in.' } }, 401);
    if (req.headers['x-demo-expected-user'] !== user.id) return json({ error: { code: 'account_changed', message: 'The signed-in account changed.' } }, 409);
    if (req.method === 'PUT') {
      assert.ok(Object.keys(body).length > 0);
      assert.deepEqual(Object.keys(body).filter(key => !['manualCity', 'deviceCity'].includes(key)), []);
      for (const value of Object.values(body)) assert.ok(value === null || cities.includes(value));
      profiles.set(user.id, { ...profiles.get(user.id), ...body });
    } else if (req.method !== 'GET') { violations.push(`unexpected profile method ${req.method}`); return json({}, 405); }
    return json(profile(user));
  }
  if (req.method !== 'GET') { violations.push(`unexpected write ${req.method} ${url.pathname}`); return json({}, 405); }
  if (url.pathname === '/v1/categories') return json({ items: [{ slug: 'tools', name: 'Tools' }] });
  if (['/v1/catalogue', '/v1/my-listings'].includes(url.pathname)) return json(emptyCatalogue);
  if (['/v1/bookings', '/v1/favorites', '/v1/notifications', '/v1/conversations'].includes(url.pathname)) return json({ items: [] });
  if (url.pathname === '/v1/wallet') return json({ balanceOre: 0, entries: [], payouts: [], payoutAvailable: false, maxPayoutOre: 100000 });
  if (url.pathname === '/v1/recommendation-stats') return json({ algorithmVersion: 'fixture', attributionWindowDays: 7, shownListings: 0, impressions: 0, attributedRentals: 0, attributedListings: 0, completedRentals: 0, conversionRate: null, label: 'descriptive' });
  if (url.pathname === '/v1/search/config') return json({ aiAvailable: false });
  violations.push(`unexpected read ${url.pathname}`); return json({ error: { code: 'fixture_unhandled', message: 'Not mocked.' } }, 404);
});
async function run(width) {
  profiles.clear(); for (const user of users) profiles.set(user.id, { manualCity: null, deviceCity: null });
  const start = profileRequests.length;
  const context = await browser.newContext({ viewport: { width, height: 1000 }, reducedMotion: 'reduce' });
  try {
    await context.addCookies([{ name: 'demo_session', value: tokens[0], url: base }]);
    await context.route('**/*', route => new URL(route.request().url()).origin === base ? route.continue() : route.abort('blockedbyclient'));
    await context.addInitScript(() => {
      window.__geoCalls = 0;
      Object.defineProperty(navigator, 'geolocation', { configurable: true, value: { getCurrentPosition(success) { window.__geoCalls++; success({ coords: { latitude: 57.7089, longitude: 11.9746 } }); } } });
    });
    const page = await context.newPage(); page.setDefaultTimeout(10000);
    const errors = []; page.on('pageerror', error => errors.push(error.message));
    await page.goto(`${base}/account`);
    const panel = page.locator('[data-tour="profile-location"]');
    const resolved = city => page.waitForFunction(value => document.querySelector('[data-tour="profile-location"] strong')?.textContent === value, city);
    await resolved('Lund');
    assert.equal(await page.evaluate(() => window.__geoCalls), 0, 'production account mount must never request geolocation');
    await panel.getByLabel('How your city is chosen', { exact: true }).focus();
    assert.equal(await panel.getByRole('tooltip').isVisible(), true, 'priority explanation is keyboard accessible');
    await panel.getByLabel('Profile city', { exact: true }).selectOption('Stockholm');
    const manualResponse = page.waitForResponse(response => response.url().endsWith('/api/market/profile-location') && response.request().method() === 'PUT');
    await panel.getByRole('button', { name: 'Save city', exact: true }).click();
    const saved = await manualResponse;
    assert.equal(saved.status(), 200, await saved.text());
    assert.match(saved.headers()['cache-control'], /no-store/);
    await resolved('Stockholm');
    assert.equal(await page.evaluate(() => window.__geoCalls), 0, 'manual save must not request geolocation');
    await panel.getByRole('button', { name: 'Use my location', exact: true }).click();
    await panel.getByText('Your saved device city is Göteborg.', { exact: false }).waitFor();
    assert.equal(await page.evaluate(() => window.__geoCalls), 1);
    assert.equal(await panel.locator('strong').innerText(), 'Stockholm', 'saved device city cannot replace explicit profile city');
    await panel.getByRole('button', { name: 'Clear profile city', exact: true }).click(); await resolved('Göteborg');
    await panel.getByRole('button', { name: 'Clear saved device city', exact: true }).click(); await resolved('Lund');
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false, 'no horizontal overflow');
    assert.deepEqual(await page.evaluate(() => [...Object.keys(localStorage), ...Object.keys(sessionStorage)].filter(key => /profile.?location|latitude|longitude/i.test(key))), []);
    // Persist an unmistakable A-only preference, then switch via the real login UI.
    await panel.getByLabel('Profile city', { exact: true }).selectOption('Stockholm');
    await panel.getByRole('button', { name: 'Save city', exact: true }).click(); await resolved('Stockholm');
    await page.goto(`${base}/login?next=/account`);
    await page.getByRole('button', { name: 'Sign out', exact: true }).click();
    await page.waitForLoadState('networkidle'); // Do not race a new login against the in-flight logout.
    assert.equal(await page.getByLabel('Email', { exact: true }).count(), 1, await page.locator('main').innerText());
    await page.getByLabel('Email', { exact: true }).fill(users[1].email);
    await page.getByLabel('Password', { exact: true }).fill('Fictional-QA-only!');
    await page.getByLabel('Password', { exact: true }).press('Enter');
    await page.waitForURL(`${base}/account`); await resolved('Malmö');
    assert.equal(await panel.getByLabel('Profile city', { exact: true }).inputValue(), '', 'account B must not inherit A preference');
    assert.equal(await page.evaluate(() => window.__geoCalls), 0, 'sign-out/sign-in/account mount must not request geolocation');
    const stale = await page.evaluate(async expected => {
      const response = await fetch('/api/market/profile-location', { method: 'PUT', headers: { 'Content-Type': 'application/json', 'X-Demo-Expected-User': expected }, body: JSON.stringify({ manualCity: 'Stockholm' }) });
      return { status: response.status, body: await response.json(), cache: response.headers.get('cache-control') };
    }, users[0].id);
    assert.equal(stale.status, 409); assert.equal(stale.body.error.code, 'account_changed'); assert.match(stale.cache, /no-store/);
    assert.equal(profiles.get(users[1].id).manualCity, null, 'stale identity cannot write B profile');
    assert.equal(profiles.get(users[0].id).manualCity, 'Stockholm');
    const requests = profileRequests.slice(start);
    assert.ok(requests.some(request => request.method === 'GET' && request.expected === users[1].id), 'real proxy forwards B identity');
    assert.ok(requests.some(request => request.body.deviceCity === 'Göteborg'));
    assert.ok(requests.every(request => !/latitude|longitude/.test(JSON.stringify(request.body))), 'no coordinates transmitted');
    assert.deepEqual(errors, []);
    console.log(`PASS production /account ${width}px: manual/device/clear/mismatch; keyboard tooltip; zero silent geolocation; coarse-only real proxy; account-switch isolation/stale-write rejection; no overflow/storage`);
  } finally { await context.close(); }
}
(async () => {
  await new Promise((resolve, reject) => { api.once('error', reject); api.listen(apiPort, '127.0.0.1', resolve); });
  preview = spawn(process.execPath, [require.resolve('next/dist/bin/next'), 'start', '--hostname', '127.0.0.1', '--port', new URL(base).port], { cwd: path.join(root, 'apps/web'), env: { ...process.env, API_BASE_URL: `http://127.0.0.1:${apiPort}`, WEB_ORIGIN: base, NEXT_TELEMETRY_DISABLED: '1' }, stdio: ['ignore', 'pipe', 'pipe'] });
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Production preview startup timeout: ${output}`)), 30000);
    preview.once('exit', code => { clearTimeout(timer); reject(new Error(`Production preview exited ${code}: ${output}`)); });
    preview.stdout.on('data', data => { output += data; if (String(data).includes('Ready')) { clearTimeout(timer); resolve(); } });
    preview.stderr.on('data', data => { output += data; });
  });
  browser = await chromium.launch({ executablePath: process.env.CHROME_PATH, headless: true });
  for (const width of [390, 1280]) await run(width);
  assert.deepEqual(violations, [], 'every upstream operation is an enumerated fictional fixture');
})().catch(error => { console.error(error); console.error(output); process.exitCode = 1; }).finally(async () => {
  await browser?.close();
  if (preview && preview.exitCode === null) { const stopped = new Promise(resolve => preview.once('exit', resolve)); preview.kill('SIGTERM'); await stopped; }
  await new Promise(resolve => api.close(resolve));
});
