/* Local demand browser QA: create-page suggestions, /demand board and zero-result capture.
 * Fully mocked browser API and read-only upstream stub; fictional data; no writes anywhere.
 * First npm run build -w @demo/web. Then
 * PLAYWRIGHT_MODULE=/path/playwright-core CHROME_PATH=/path/chrome QA_PORT=4522 QA_API_PORT=4523 node apps/web/qa/local-demand.cjs
 */
const assert = require('node:assert/strict');
const http = require('node:http');
const path = require('node:path');
const { spawn } = require('node:child_process');

const root = path.resolve(__dirname, '../../..');
const base = `http://127.0.0.1:${process.env.QA_PORT || 4522}`;
const apiPort = Number(process.env.QA_API_PORT || 4523);
const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const anna = { id: id(1), name: 'Anna Lind', email: 'anna@demo.example' };
const erik = { id: id(2), name: 'Erik Berg', email: 'erik@demo.example' };
const categories = [{ slug: 'outdoor', name: 'Outdoor' }, { slug: 'tools', name: 'Tools' }];
const listings = [{ id: id(10), title: 'Drill', description: 'Drill', category: 'tools', city: 'Karlstad', dailyPriceSek: 100, hasPhoto: false, photoCount: 0, owner: { id: id(3), name: 'Demo owner' } }];
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const gate = () => { let resolve; const promise = new Promise((done) => { resolve = done; }); return { promise, resolve }; };
const ok = (message) => console.log(`ok - ${message}`);
const violations = [];
let preview, browser, output = '';

const methodology = { version: 'rules-v1', windowDays: 30, minimumDistinctAccounts: 3, signedInOnly: true, sharedDemoAccounts: true, description: 'Fixed rules, no AI.' };
const group = (n, city, patch = {}) => ({ intentId: `intent-${city}-${n}`, label: `${city} item ${n}`, category: 'outdoor', city, distinctAccounts: 6 - n, searchAccounts: 3, wantedAccounts: n % 2, lastSeenAt: '2026-11-27T10:00:00.000Z', score: 40 - n, promotable: true, explanation: `Searched for in ${city}.`, ...patch });
function demand(city, count, offset = 0) {
  const all = Array.from({ length: count }, (_, i) => group(i + 1, city || 'Uppsala', i >= 4 ? { promotable: false, distinctAccounts: 2 } : {}));
  const items = all.slice(offset, offset + 24);
  return { items, suggestions: all.filter((g) => g.promotable).slice(0, 3), total: all.length, nextOffset: offset + items.length < all.length ? offset + items.length : null, scope: city ? 'city' : 'global', city: city || null,
    diagnostics: { searches: [{ source: 'traditional', outcome: 'missing', count: 4 }, { source: 'ai-search', outcome: 'date_unavailable', count: 1 }] }, methodology };
}
const location = (city, source = 'listings') => ({ city, source: city ? source : 'none', confidence: city ? 'medium' : 'none', manualCity: null, deviceCity: null, evidenceCount: city ? 2 : 0, mismatch: false, cities: city ? [city] : [] });
function catalogue(url) {
  const q = (url.searchParams.get('q') || '').toLowerCase();
  const items = listings.filter((item) => !q || item.title.toLowerCase().includes(q));
  return { items, total: items.length, nextOffset: null, cities: ['Karlstad'], nextAvailable: Object.fromEntries(items.map((item) => [item.id, null])), ranking: { source: 'none', completedRentals: 0 } };
}

const api = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://fixture');
  res.setHeader('Content-Type', 'application/json');
  if (req.method !== 'GET') { violations.push(`upstream write ${req.url}`); res.writeHead(405); return res.end('{}'); }
  if (url.pathname === '/v1/categories') return res.end(JSON.stringify({ items: categories }));
  if (url.pathname === '/v1/catalogue') return res.end(JSON.stringify(catalogue(url)));
  if (url.pathname === '/v1/auth/session') return res.end(JSON.stringify({ user: null }));
  violations.push(`unexpected upstream ${req.url}`); res.writeHead(404); res.end('{}');
});

async function context(width, scenario) {
  const ctx = await browser.newContext({ viewport: { width, height: 900 }, isMobile: width < 640, hasTouch: width < 1024, reducedMotion: 'reduce' });
  await ctx.addCookies([{ name: 'demo_session', value: 'a'.repeat(48), url: base }]);
  const log = { demand: [], signals: [], catalogue: [] };
  await ctx.route('**/*', async (route) => {
    const request = route.request(), url = new URL(request.url());
    if (url.origin !== base) return route.abort('blockedbyclient');
    if (!url.pathname.startsWith('/api/')) return route.continue();
    const json = (payload, status = 200) => route.fulfill({ status, contentType: 'application/json', headers: { 'Cache-Control': 'no-store' }, body: JSON.stringify(payload) });
    const p = url.pathname, method = request.method();
    if (p === '/api/market/auth/session') return json({ user: scenario.user });
    if (p === '/api/market/auth/logout') { scenario.user = null; return json({ user: null }); }
    if (p === '/api/market/profile-location') return json(location(scenario.city, scenario.citySource));
    if (p === '/api/market/demand' && method === 'GET') {
      const city = url.searchParams.get('city');
      log.demand.push({ city, offset: url.searchParams.get('offset'), user: scenario.user?.id });
      if (scenario.demandFail) return json({ error: { code: 'fixture_down', message: 'Down' } }, 503);
      if (scenario.hold?.[city]) await scenario.hold[city].promise;
      return json(demand(city, scenario.count ?? 4, Number(url.searchParams.get('offset') || 0)));
    }
    if (p === '/api/market/demand-signals' && method === 'POST') {
      log.signals.push({ body: JSON.parse(request.postData() || '{}'), header: request.headers()['x-demo-expected-user-id'] });
      if (scenario.signalFail) return json({ error: { code: 'fixture_down', message: 'Down' } }, 503);
      return json({ recorded: true, reason: 'recorded' });
    }
    if (p === '/api/market/catalogue') {
      log.catalogue.push(url.searchParams.get('q'));
      if (scenario.catalogueFail) return json({ error: { code: 'fixture_down', message: 'Down' } }, 503);
      return json(catalogue(url));
    }
    if (p === '/api/market/listing-provenance-summary') { log.provenance = request.headers()['x-demo-expected-user-id']; return json({ mock: 100, user: 3, manual: 2, ai: 1, ai_edited: 0, unknown: 100 }); }
    if (p === '/api/market/recommendation-impressions' && method === 'POST') return json({ ok: true });
    if (p === '/api/market/search/config') return json({ aiAvailable: false });
    if (p === '/api/market/search/assist' && method === 'POST') return json({ mode: 'rules', message: 'Ok.', filters: { q: 'unicorn tent', category: '', city: '', startDate: '', endDate: '' }, missing: [], notice: 'n' });
    if (method === 'GET' && /^\/api\/market\/(bookings|favorites|conversations|my-listings|rental-requests|notifications)/.test(p)) return json({ items: [], total: 0, nextOffset: null });
    violations.push(`unhandled browser ${method} ${p}`); return json({ error: { code: 'fixture_unhandled', message: 'Not mocked' } }, 404);
  });
  const page = await ctx.newPage();
  page.setDefaultTimeout(10000);
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push(m.text()); });
  return { ctx, page, log, errors };
}
const noOverflow = async (page, label) => assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), true, `${label}: no horizontal overflow`);
const cards = (page) => page.locator('[data-local-demand="panel"] [data-demand-intent]');

async function createPanel(width) {
  // Profile city known, four promotable groups available: exactly three cards, honest source text.
  let s = { user: anna, city: 'Karlstad', count: 6 };
  let { ctx, page, log, errors } = await context(width, s);
  await page.goto(`${base}/create`);
  await page.getByRole('heading', { name: 'People in your area are looking for…' }).waitFor();
  await cards(page).first().waitFor();
  assert.equal(await cards(page).count(), 3);
  assert.match(await page.locator('[data-local-demand="panel"]').innerText(), /Karlstad, from where your listings are/);
  assert.equal(log.demand[0].city, 'Karlstad');
  await noOverflow(page, `${width} create`);
  // Keyboard: Change city opens a focused picker; choosing a city refetches for it.
  await page.getByRole('button', { name: 'Change city' }).focus();
  await page.keyboard.press('Enter');
  assert.equal(await page.evaluate(() => document.activeElement?.id), 'local-demand-city');
  await page.selectOption('#local-demand-city', 'Malmö');
  await page.getByRole('heading', { name: 'Malmö item 1', exact: true }).waitFor();
  assert.equal(log.demand.at(-1).city, 'Malmö');
  await page.getByRole('link', { name: 'How demand is counted' }).focus();
  assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('href')), '/demand#how-it-works');
  assert.deepEqual(errors, []);
  await ctx.close();
  ok(`${width}: create panel shows max 3 cards for the profile city; keyboard city switch refetches`);

  // Below threshold only (groups 5-6 not promotable, and no promotable ones): no cards, honest note.
  ({ ctx, page, log, errors } = await context(width, { user: anna, city: 'Karlstad', count: 0 }));
  await page.goto(`${base}/create`);
  await page.locator('[data-local-demand="none"]').waitFor();
  assert.equal(await cards(page).count(), 0);
  await ctx.close();
  // No profile city: choose-city prompt and no demand request until picked.
  ({ ctx, page, log, errors } = await context(width, { user: anna, city: null, count: 1 }));
  await page.goto(`${base}/create`);
  await page.locator('[data-local-demand="choose-city"]').waitFor();
  await delay(300);
  assert.equal(log.demand.length, 0, 'no demand request without a city');
  await page.selectOption('#local-demand-city', 'Uppsala');
  await page.getByRole('heading', { name: 'Uppsala item 1', exact: true }).waitFor();
  assert.equal(await cards(page).count(), 1);
  await noOverflow(page, `${width} choose city`);
  await ctx.close();
  // Demand API down: the panel disappears, the form stays, exactly one request (no flood).
  ({ ctx, page, log, errors } = await context(width, { user: anna, city: 'Karlstad', demandFail: true }));
  await page.goto(`${base}/create`);
  await page.locator('main form, main h1').first().waitFor();
  await delay(1500);
  assert.equal(await page.locator('[data-local-demand="panel"]').count(), 0);
  assert.equal(log.demand.length, 1);
  assert.deepEqual(errors, []);
  await ctx.close();
  ok(`${width}: below threshold hidden, honest choose-city prompt, fail-open without retries`);
}

async function board(width) {
  const s = { user: anna, city: null, count: 30, hold: {} };
  const { ctx, page, log, errors } = await context(width, s);
  await page.goto(`${base}/demand`);
  await page.getByRole('heading', { name: 'Demand in all cities' }).waitFor();
  await page.locator('[data-local-demand="board"] [data-demand-intent]').first().waitFor();
  assert.equal(log.demand[0].city, null, 'no profile city: global view, no fake local claim');
  await page.getByText('Seeded demo listings').waitFor();
  assert.equal(log.provenance, anna.id, 'provenance summary bound to the rendering account');
  const text = await page.locator('main').innerText();
  for (const phrase of [/Demo dashboard/, /Where listings come from/, /Seeded demo listings/, /AI suggestion, then edited/, /We don’t know your city/, /Below threshold/, /2 of 3 distinct accounts needed/, /Search bar/, /AI search/, /missing inventory/, /not free on the chosen dates/, /at least 3 different accounts/, /no AI/]) assert.match(text, phrase);
  assert.doesNotMatch(text, /anna@|Erik Berg|00000000-/);
  assert.equal(await page.locator('[data-demand-intent]').count(), 24);
  await page.getByRole('button', { name: 'Show more groups' }).click();
  await page.waitForFunction(() => document.querySelectorAll('[data-demand-intent]').length === 30);
  assert.equal(log.demand.at(-1).offset, '24');
  await noOverflow(page, `${width} board`);
  // Race: Göteborg held, user switches to Malmö, then Göteborg resolves late; only Malmö renders.
  s.hold['Göteborg'] = gate();
  await page.selectOption('#demand-city', 'Göteborg');
  await page.getByRole('heading', { name: 'Demand in Göteborg' }).waitFor();
  await page.selectOption('#demand-city', 'Malmö');
  await page.getByRole('heading', { name: 'Malmö item 1', exact: true }).waitFor();
  s.hold['Göteborg'].resolve();
  await delay(300);
  assert.equal(await page.getByText('Göteborg item', { exact: false }).count(), 0, 'late response for the old city never renders');
  assert.deepEqual(errors, []);
  await ctx.close();
  ok(`${width}: /demand lists all groups with thresholds, sources and rules; paging; city race`);
}

async function capture() {
  // Only explicit searches count: Enter or the Search button. Typing pauses and URL restores never do.
  let s = { user: anna, city: 'Karlstad' };
  let { ctx, page, log, errors } = await context(1280, s);
  await page.goto(base);
  const input = page.locator('#q:visible');
  await input.waitFor();
  await input.press('Enter'); await delay(1200);
  assert.equal(log.signals.length, 0, 'empty query never counts');
  await input.pressSequentially('unicorn', { delay: 150 });
  await delay(2500);
  assert.equal(log.signals.length, 0, 'a typing pause is not a search');
  await input.press('Enter'); await delay(1200);
  assert.equal(log.signals.length, 1, JSON.stringify(log.signals));
  assert.equal(log.signals[0].body.query.q, 'unicorn');
  assert.equal(log.signals[0].body.source, 'traditional');
  assert.equal(log.signals[0].header, anna.id);
  await input.press('Enter'); await delay(800);
  assert.equal(log.signals.length, 1, 'same explicit search is recorded once');
  await input.fill('drill'); await page.getByRole('button', { name: 'Search', exact: true }).and(page.locator(':visible')).click(); await delay(1200);
  assert.deepEqual(log.signals.map((x) => x.body.query.q), ['unicorn', 'drill']);
  s.catalogueFail = true;
  await input.fill('broken query'); await input.press('Enter'); await delay(1500);
  assert.equal(log.signals.length, 2, 'an error page never counts');
  s.catalogueFail = false; s.signalFail = true;
  for (const q of ['alpha one', 'beta two', 'gamma three']) { await input.fill(q); await input.press('Enter'); await delay(1000); }
  assert.equal(log.signals.length, 4, 'circuit stops after two failures');
  await input.fill('drill'); await page.locator('.hd-grid:visible .hd-card').first().waitFor();
  assert.deepEqual(errors, []);
  await ctx.close();
  // URL restore settles without a search action: nothing; Enter then counts for this account.
  ({ ctx, page, log, errors } = await context(1280, { user: erik, city: null }));
  await page.goto(`${base}/?q=unicorn`);
  await delay(2000);
  assert.equal(log.signals.length, 0, 'restored /?q= is not an explicit search');
  await page.locator('#q:visible').press('Enter'); await delay(1200);
  assert.equal(log.signals.length, 1);
  assert.equal(log.signals[0].header, erik.id);
  await ctx.close();
  // Mobile sheet: Enter in the sheet field is an explicit search.
  ({ ctx, page, log, errors } = await context(390, { user: anna, city: null }));
  await page.goto(base);
  await page.getByRole('button', { name: 'Open search' }).click();
  await page.locator('#sheet-q').pressSequentially('unicorn', { delay: 80 });
  await delay(2000);
  assert.equal(log.signals.length, 0);
  await page.locator('#sheet-q').press('Enter'); await delay(1200);
  assert.equal(log.signals.length, 1);
  await noOverflow(page, '390 catalogue');
  assert.deepEqual(errors, []);
  await ctx.close();
  // AI apply is an explicit search labelled ai-search; typing the same query by hand later is traditional.
  ({ ctx, page, log, errors } = await context(1280, { user: anna, city: null }));
  await page.goto(base);
  await page.getByRole('button', { name: 'AI search', exact: true }).click();
  const dlg = page.locator('[data-ai-search-panel="open"]'); await dlg.waitFor();
  await dlg.getByRole('textbox').fill('a tent'); await dlg.getByRole('button', { name: 'Send' }).click();
  await dlg.getByRole('button', { name: 'Show matching items' }).click();
  await delay(1500);
  assert.deepEqual(log.signals.map((x) => [x.body.query.q, x.body.source]), [['unicorn tent', 'ai-search']]);
  const q = page.locator('#q:visible');
  await q.fill('other'); await delay(600); await q.fill('unicorn tent'); await delay(2000);
  assert.equal(log.signals.length, 1, 'manually returning to the AI query does not count without Enter');
  await q.press('Enter'); await delay(1200);
  assert.deepEqual(log.signals.map((x) => x.body.source), ['ai-search', 'traditional'], 'manual same-as-AI search is traditional');
  assert.deepEqual(errors, []);
  await ctx.close();
  // Signed out: never.
  ({ ctx, page, log } = await context(390, { user: null }));
  await page.goto(`${base}/?q=unicorn`);
  await delay(1500);
  assert.equal(log.signals.length, 0);
  await ctx.close();
  ok('capture: explicit Enter/Search only (no typing pause, URL restore, error, empty or signed-out), deduplicated, account-bound, fail-open');
}

(async () => {
  await new Promise((resolve) => api.listen(apiPort, '127.0.0.1', resolve));
  preview = spawn(process.execPath, [path.join(root, 'node_modules/next/dist/bin/next'), 'start', '--hostname', '127.0.0.1', '--port', new URL(base).port], {
    cwd: path.join(root, 'apps/web'), env: { ...process.env, API_BASE_URL: `http://127.0.0.1:${apiPort}`, NEXT_TELEMETRY_DISABLED: '1' }, stdio: ['ignore', 'pipe', 'pipe'],
  });
  preview.stdout.on('data', (c) => { output += c; }); preview.stderr.on('data', (c) => { output += c; });
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Preview did not start: ${output}`)), 30000);
    preview.once('exit', (code) => { clearTimeout(timer); reject(new Error(`Preview exited ${code}: ${output}`)); });
    preview.stdout.on('data', (c) => { if (String(c).includes('Ready in')) { clearTimeout(timer); resolve(); } });
  });
  const { chromium } = require(process.env.PLAYWRIGHT_MODULE);
  browser = await chromium.launch({ executablePath: process.env.CHROME_PATH, headless: true });
  for (const width of [1280, 390]) { await createPanel(width); await board(width); }
  await capture();
  assert.deepEqual(violations, []); ok('no unmocked request, no upstream write');
})().catch((error) => { console.error(error); console.error(violations); process.exitCode = 1; }).finally(async () => {
  await browser?.close(); preview?.kill(); api.close();
});
