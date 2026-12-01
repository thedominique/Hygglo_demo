/* Fully isolated catalogue-personalization browser fixture. No real auth or financial writes.
 * First npm run build -w @demo/web. Then PLAYWRIGHT_MODULE=/path/to/playwright-core
 * CHROME_PATH=/path/to/chrome node apps/web/qa/catalogue-personalization.cjs
 * Add QA_OCCASIONS=1 for the matching-equipment/cross-category occasion matrix.
 * Starts only its own Next preview on QA_PORT (4371), with an ephemeral read-only public API.
 * Every browser API response is mocked; non-local network and all unrecognised writes are blocked.
 */
const assert = require('node:assert/strict');
const http = require('node:http');
const path = require('node:path');
const fs = require('node:fs/promises');
const { spawn } = require('node:child_process');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright-core');
const root = path.resolve(__dirname, '../../..');
const base = `http://127.0.0.1:${process.env.QA_PORT || 4371}`;
const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const anna = { id: id(1), name: 'Anna Lind', email: 'anna@demo.example' };
const erik = { id: id(2), name: 'Erik Berg', email: 'erik@demo.example' };
const owner = { id: id(3), name: 'Demo owner' };
const occasionMode = process.env.QA_OCCASIONS === '1';
const categories = [{ slug: 'tools', name: 'Tools' }, { slug: 'photo', name: 'Cameras' }, { slug: 'audio', name: 'Audio' }, { slug: 'home', name: 'Home and events' }, { slug: 'outdoors', name: 'Outdoors' }, { slug: 'sports', name: 'Sports' }];
const listings = [
  { id: id(10), title: 'Fixture drill', description: 'Tools for a project', category: 'tools', city: 'Stockholm', dailyPriceSek: 100, owner },
  { id: id(11), title: 'Fixture camera', description: 'Camera for photographs', category: 'photo', city: 'Malmö', dailyPriceSek: 150, owner },
  { id: id(12), title: 'Fixture lens', description: 'Lens for photographs', category: 'photo', city: 'Stockholm', dailyPriceSek: 50, owner },
  { id: id(13), title: 'Fixture own camera', description: 'Must never appear when Anna is signed in', category: 'photo', city: 'Stockholm', dailyPriceSek: 20, owner: anna },
];
const eventItem = (n, title, category, city, dailyPriceSek, itemOwner = owner) => ({ id: id(n), title: `Fixture ${title}`, description: title, category, city, dailyPriceSek, owner: itemOwner });
const eventListings = [eventItem(10, 'drill', 'tools', 'Stockholm', 100), eventItem(11, 'speaker', 'audio', 'Malmö', 150),
  { ...eventItem(12, 'string lights', 'home', 'Stockholm', 50), description: 'Ljusslinga for a party' }, eventItem(13, 'own speaker', 'audio', 'Stockholm', 20, anna),
  eventItem(14, 'party table', 'home', 'Stockholm', 80), eventItem(15, 'mixer', 'audio', 'Stockholm', 120),
  eventItem(16, 'kayak', 'outdoors', 'Stockholm', 200), eventItem(17, 'skis', 'sports', 'Stockholm', 100), eventItem(18, 'hiking tent', 'outdoors', 'Stockholm', 100)];
const publicCatalogue = occasionMode ? eventListings : listings;
const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Stockholm', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
const date = (offset) => new Date(Date.parse(today) + offset * 864e5).toISOString().slice(0, 10);
const booking = (n, overrides = {}) => ({ id: id(n), listingId: id(11), listingTitle: 'Fixture camera', renter: anna, owner,
  startDate: date(-4), endDate: date(-2), days: 3, dailyPriceSek: 150, totalPriceSek: 450, status: 'confirmed', paymentStatus: 'paid',
  environment: 'mss', payment: null, totalOre: 45000, walletAppliedOre: 0, swishAmountOre: 45000, walletReturnedOre: 0,
  fundingSource: 'swish', ownerCredited: false, approvedAt: null, holdExpiresAt: null, createdAt: `${date(-5)}T12:00:00Z`, ...overrides });
const annaHistory = [booking(20), booking(21, { listingId: id(12), paymentStatus: 'credited' }),
  booking(22, { listingId: id(10), paymentStatus: 'not_paid' }), booking(23, { renter: owner, owner: anna, listingId: id(10) }),
  booking(24, { listingId: id(10), status: 'cancelled' }), booking(25, { listingId: id(10), status: 'pending_approval' }),
  booking(26, { listingId: id(10), status: 'payment_failed', paymentStatus: 'failed' })];
const erikHistory = [booking(30, { renter: erik, listingId: id(10) })];
const publicRequests = [], violations = [];
let preview, browser;
let previewOutput = '';
const api = http.createServer((req, res) => {
  publicRequests.push(`${req.method} ${req.url}`);
  res.setHeader('Content-Type', 'application/json');
  if (req.method !== 'GET') { violations.push(`upstream write ${req.method} ${req.url}`); res.writeHead(405); return res.end('{}'); }
  if (req.url.split('?')[0] === '/v1/listings') return res.end(JSON.stringify({ items: publicCatalogue, total: publicCatalogue.length }));
  if (req.url === '/v1/categories') return res.end(JSON.stringify({ items: categories }));
  const detail = req.url.match(/^\/v1\/listings\/([^/?]+)$/);
  if (detail) {
    const listing = publicCatalogue.find((item) => item.id === detail[1]);
    if (!listing) res.writeHead(404);
    return res.end(JSON.stringify(listing || { error: { code: 'not_found', message: 'Fixture listing not found' } }));
  }
  // Private requests must be handled in the browser fixture, never sent upstream or cached in SSR.
  violations.push(`unexpected upstream ${req.url}`); res.writeHead(404); res.end('{}');
});
const ok = (message) => console.log(`ok - ${message}`);
const titles = (page) => page.locator('.hd-grid:visible .hd-card__title').allTextContents();
const state = (page, value) => page.locator(`[data-personalization="${value}"]:visible`).waitFor();
const gate = () => { let resolve; const promise = new Promise((done) => { resolve = done; }); return { promise, resolve }; };

async function context(width, mode = 'ready', extra = {}) {
  const ctx = await browser.newContext({ viewport: { width, height: 900 }, isMobile: width < 640, hasTouch: width < 1024, reducedMotion: 'reduce', ...extra });
  const scenario = { current: mode === 'anonymous' ? null : anna, historyRequests: 0, mode, holdHistory: null, holdLogout: null, apiRequests: [] };
  await ctx.route('**/*', async (route) => {
    const request = route.request(), url = new URL(request.url());
    if (url.origin !== base) return route.abort('blockedbyclient');
    if (!url.pathname.startsWith('/api/')) return route.continue();
    scenario.apiRequests.push(`${request.method()} ${url.pathname}`);
    const json = (payload, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(payload) });
    const p = url.pathname;
    if (p === '/api/market/auth/session' && request.method() === 'GET') return json({ user: scenario.current });
    if (p === '/api/market/auth/logout' && request.method() === 'POST') {
      if (scenario.holdLogout) await scenario.holdLogout.promise;
      scenario.current = null; return json({ user: null });
    }
    if (p === '/api/market/auth/login' && request.method() === 'POST') { scenario.current = erik; return json({ user: erik }); }
    if (p === '/api/market/search/assist' && request.method() === 'POST') {
      const payload = request.postDataJSON();
      assert.deepEqual(Object.keys(payload).sort(), ['context', 'message']);
      assert.deepEqual(Object.keys(payload.context).sort(), ['category', 'city', 'endDate', 'q', 'startDate']);
      assert.doesNotMatch(JSON.stringify(payload), /completedRentals|paymentStatus|renter|ownerEarnings|walletApplied/);
      return json({ mode: 'rules', message: 'Fixture camera search', filters: { q: occasionMode ? 'speaker' : 'camera', category: occasionMode ? 'audio' : 'photo', city: '', startDate: '', endDate: '' }, missing: [], notice: 'Fixture rules, not AI' });
    }
    if (request.method() !== 'GET') { violations.push(`blocked browser write ${request.method()} ${p}`); return route.abort('blockedbyclient'); }
    if (p === '/api/market/bookings') {
      scenario.historyRequests++;
      const atRequest = scenario.current;
      if (scenario.holdHistory) await scenario.holdHistory.promise;
      try {
        if (mode === 'error') return await json({ error: { code: 'fixture_unavailable', message: 'Fixture unavailable' } }, 503);
        return await json({ items: mode === 'neutral' ? [] : atRequest?.id === anna.id ? annaHistory : erikHistory });
      } catch (error) { if (!request.failure()) throw error; }
      return;
    }
    // Collaborative hints are covered by qa/catalogue-collaborative.cjs; here they stay neutral.
    if (p === '/api/market/recommendations') return json({ items: [], source: 'none' });
    if (p === '/api/market/favorites' || p === '/api/market/conversations') return json({ items: [] });
    if (p === '/api/market/search/config') return json({ aiAvailable: false });
    const availability = p.match(/^\/api\/market\/listings\/([^/]+)\/availability$/);
    if (availability) return json({ listingId: availability[1], owner, today, maxDate: date(60), checkoutAvailable: true, checkoutMaxTotalSek: 1000,
      blocked: availability[1] === id(11) ? [{ startDate: today, endDate: date(3) }] : [] });
    violations.push(`unhandled browser API ${p}`); return json({ error: { code: 'fixture_unhandled', message: 'Not mocked' } }, 404);
  });
  const page = await ctx.newPage();
  page.setDefaultTimeout(10000);
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (message) => { if (message.type() === 'error' && /hydration|did not match|Minified React error/i.test(message.text())) errors.push(message.text()); });
  return { ctx, page, scenario, errors };
}
async function openFilters(page) { await page.getByRole('button', { name: /^Filters(?: · \d+)?$/ }).click(); await page.locator('#sort:visible').waitFor(); }
async function chooseSort(page, sort) { await openFilters(page); await page.locator('#sort:visible').selectOption(sort); await page.getByRole('button', { name: 'Close filters', exact: true }).click(); }
async function signedOut(page) { await page.getByLabel('Account menu for Anna Lind', { exact: true }).click(); await page.getByRole('button', { name: 'Log out', exact: true }).click(); }

async function occasionMatrix() {
  await fs.mkdir(path.join(root, '.local'), { recursive: true });
  for (const width of [1280, 768, 390]) {
    const { ctx, page, scenario, errors } = await context(width);
    await page.goto(base); await state(page, 'ready');
    const group = page.getByRole('group', { name: 'Occasions', exact: true });
    assert.deepEqual(await group.getByRole('button').allTextContents(), ['All occasions', 'Ski trip', 'Hiking trip', 'Garden barbecue', 'Birthday party', 'Party']);
    await group.getByRole('button', { name: 'Party', exact: true }).click();
    assert.deepEqual(await titles(page), ['Fixture speaker', 'Fixture string lights', 'Fixture party table', 'Fixture mixer']);
    assert.deepEqual(await page.locator('.hd-grid:visible .hd-card__cat').allTextContents(), ['Audio', 'Home and events', 'Home and events', 'Audio']);
    assert.equal(new URL(page.url()).searchParams.get('occasion'), 'party');
    assert.equal(await page.locator('[data-personalized="true"]:visible').count(), 1);
    assert.equal((await titles(page)).some((title) => /own|drill|kayak|skis|hiking/.test(title)), false);
    await page.reload(); await state(page, 'ready');
    assert.equal(await group.getByRole('button', { name: 'Party', exact: true }).getAttribute('aria-pressed'), 'true');
    assert.deepEqual(await titles(page), ['Fixture speaker', 'Fixture string lights', 'Fixture party table', 'Fixture mixer']);
    await page.getByRole('button', { name: 'Tools', exact: true }).click();
    assert.equal(new URL(page.url()).searchParams.has('occasion'), false);
    assert.deepEqual(await titles(page), ['Fixture drill']);
    await openFilters(page); await page.locator('#sheet-q:visible').fill('Fixture');
    await page.locator('#sheet-city:visible').selectOption('Stockholm'); await page.locator('#sort:visible').selectOption('price-asc');
    await page.locator('#startDate:visible').fill(today); await page.locator('#endDate:visible').fill(today);
    await page.getByRole('button', { name: 'Close filters', exact: true }).click();
    await group.getByRole('button', { name: 'Party', exact: true }).click();
    await page.waitForFunction(() => [...document.querySelectorAll('.hd-grid .hd-card__title')].filter((item) => item.getClientRects().length).length === 3);
    assert.deepEqual(await titles(page), ['Fixture string lights', 'Fixture party table', 'Fixture mixer']);
    const params = new URL(page.url()).searchParams;
    assert.equal(params.has('category'), false);
    for (const [key, value] of Object.entries({ occasion: 'party', q: 'Fixture', city: 'Stockholm', sort: 'price-asc', startDate: today, endDate: today })) assert.equal(params.get(key), value);
    await page.getByRole('button', { name: 'Filters · 4', exact: true }).waitFor();
    await page.getByRole('button', { name: 'Tools', exact: true }).click();
    assert.equal(new URL(page.url()).searchParams.has('occasion'), false);
    await page.goBack(); await page.waitForFunction(() => new URL(location.href).searchParams.get('occasion') === 'party');
    await page.goForward(); await page.waitForFunction(() => !new URL(location.href).searchParams.has('occasion'));
    await page.getByRole('link', { name: 'Clear filters', exact: true }).click();
    assert.equal(new URL(page.url()).searchParams.size, 0);
    await page.getByRole('button', { name: 'Filters', exact: true }).waitFor();
    await group.getByRole('button', { name: 'Hiking trip', exact: true }).click();
    assert.deepEqual(await titles(page), ['Fixture hiking tent']);
    await group.getByRole('button', { name: 'Ski trip', exact: true }).click();
    assert.deepEqual(await titles(page), ['Fixture skis']);
    await group.getByRole('button', { name: 'Party', exact: true }).click();
    await page.getByRole('button', { name: 'AI search', exact: true }).click();
    const ai = page.locator('[data-ai-search-panel="open"]');
    await ai.getByRole('textbox').fill('A speaker'); await ai.getByRole('button', { name: 'Send', exact: true }).click();
    await ai.getByRole('button', { name: 'Show matching items', exact: true }).click();
    assert.equal(new URL(page.url()).searchParams.has('occasion'), false);
    assert.deepEqual(await titles(page), ['Fixture speaker']);
    assert.equal(scenario.historyRequests, 2, 'only initial mount and intentional hard refresh fetch private history');
    await page.getByRole('link', { name: 'Clear filters', exact: true }).click();
    const info = page.getByRole('button', { name: 'About occasion filters', exact: true });
    if (width < 1024) await info.tap(); else await info.hover();
    const tip = page.locator(`#${await info.getAttribute('aria-describedby')}`);
    await tip.waitFor(); assert.match(await tip.innerText(), /across categories/);
    const rect = await tip.boundingBox(); assert.ok(rect.x >= 0 && rect.x + rect.width <= width);
    await page.keyboard.press('Escape'); assert.equal(await info.getAttribute('aria-expanded'), 'false');
    const motion = await group.getByRole('button', { name: 'Party', exact: true }).evaluate((button) => ({ button: getComputedStyle(button).transitionDuration, fill: getComputedStyle(button, '::before').transitionDuration }));
    assert.equal(motion.button, '0s'); assert.equal(motion.fill, '0s');
    for (const theme of ['light', 'dark']) {
      await page.evaluate((theme) => { document.documentElement.dataset.theme = theme; }, theme);
      await page.screenshot({ path: path.join(root, `.local/catalogue-occasions-${width}-${theme}.png`), fullPage: true });
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    }
    assert.deepEqual(errors, []);
    ok(`${width}: Party cross-category results, city/dates/q/sort preservation, category/AI clearing, refresh/history/reset/counts, reduced motion and InfoTip hover/tap`);
    await ctx.close();
  }
  assert.deepEqual(violations, []); ok('occasion matrix never issues an unmocked private, auth, AI or financial request');
}

(async () => {
  await new Promise((resolve) => api.listen(0, '127.0.0.1', resolve));
  const apiBase = `http://127.0.0.1:${api.address().port}`;
  preview = spawn(process.execPath, [path.join(root, 'node_modules/next/dist/bin/next'), 'start', '--hostname', '127.0.0.1', '--port', new URL(base).port], {
    cwd: path.join(root, 'apps/web'), env: { ...process.env, API_BASE_URL: apiBase, NEXT_TELEMETRY_DISABLED: '1' }, stdio: ['ignore', 'pipe', 'pipe'],
  });
  preview.stdout.on('data', (chunk) => { previewOutput += chunk; }); preview.stderr.on('data', (chunk) => { previewOutput += chunk; });
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Preview did not start: ${previewOutput}`)), 30000);
    preview.once('exit', (code) => { clearTimeout(timer); reject(new Error(`Preview exited ${code}: ${previewOutput}`)); });
    const ready = (chunk) => { if (String(chunk).includes('Ready in')) { clearTimeout(timer); resolve(); } };
    preview.stdout.on('data', ready); preview.stderr.on('data', ready);
  });
  browser = await chromium.launch({ executablePath: process.env.CHROME_PATH, headless: true });
  if (occasionMode) { await occasionMatrix(); return; }
  // The first uncached server render must be anonymous and must never fetch private history.
  const cold = await context(1280, 'ready', { javaScriptEnabled: false });
  await cold.page.goto(base, { waitUntil: 'networkidle' });
  // Next's no-JS stream is retained under its hidden reveal boundary; inspect emitted SSR markup here.
  assert.deepEqual(await cold.page.locator('.hd-grid .hd-card__title').allTextContents(), listings.map((item) => item.title));
  assert.equal(await cold.page.locator('[data-personalized="true"]:visible').count(), 0);
  assert.equal(cold.scenario.historyRequests, 0);
  assert.deepEqual([...new Set(publicRequests.map((value) => value.split(' ')[1]))].sort(), ['/v1/categories', '/v1/listings']);
  ok('cold SSR is neutral, public-only and never reads private history'); await cold.ctx.close();

  await fs.mkdir(path.join(root, '.local'), { recursive: true });
  for (const width of [1280, 768, 390]) {
    const { ctx, page, scenario, errors } = await context(width);
    await page.goto(base); await state(page, 'ready');
    assert.deepEqual(await titles(page), ['Fixture camera', 'Fixture lens', 'Fixture drill']);
    assert.equal(await page.locator('[data-personalization]:visible').getAttribute('data-categories'), 'photo');
    await openFilters(page); await page.getByRole('button', { name: 'About sorting', exact: true }).click();
    assert.match(await page.locator('[role="tooltip"]:visible').innerText(), /Based on 2 completed rentals, mostly Cameras/);
    await page.keyboard.press('Escape'); await page.getByRole('button', { name: 'Close filters', exact: true }).click();
    assert.equal(scenario.historyRequests, 1);
    const beforeStorage = await page.evaluate(() => JSON.stringify({ local: { ...localStorage }, session: { ...sessionStorage } }));
    assert.doesNotMatch(beforeStorage, /Fixture camera|completedRentals|categories.*photo|00000000-0000-4000-8000-000000000020/);
    ok(`${width}: paid/credited renter history changes Recommended; unpaid, owner and failed/cancelled rows do not`);
    await openFilters(page);
    await page.locator('#sheet-q:visible').fill('Fixture');
    await page.locator('#sheet-q:visible').fill('lens');
    assert.deepEqual(await titles(page), ['Fixture lens']);
    await page.locator('#sheet-q:visible').fill('');
    await page.getByRole('button', { name: 'Close filters', exact: true }).click();
    assert.equal(scenario.historyRequests, 1);
    for (const [sort, expected] of [['price-asc', ['Fixture lens', 'Fixture drill', 'Fixture camera']], ['price-desc', ['Fixture camera', 'Fixture drill', 'Fixture lens']], ['nearest', ['Fixture drill', 'Fixture camera', 'Fixture lens']], ['availability', ['Fixture drill', 'Fixture lens', 'Fixture camera']]]) {
      await chooseSort(page, sort);
      await page.waitForFunction((expected) => JSON.stringify([...document.querySelectorAll('.hd-grid .hd-card__title')].filter((item) => item.getClientRects().length).map((item) => item.textContent)) === JSON.stringify(expected), expected);
      assert.equal(await page.locator('[data-personalized="true"]:visible').count(), 0);
    }
    await chooseSort(page, 'recommended');
    assert.deepEqual(await titles(page), ['Fixture camera', 'Fixture lens', 'Fixture drill']);
    await openFilters(page); await page.locator('#sheet-city:visible').selectOption('Stockholm');
    await page.locator('#startDate:visible').fill(today); await page.locator('#endDate:visible').fill(today);
    await page.getByRole('button', { name: 'Close filters', exact: true }).click();
    await page.waitForFunction(() => [...document.querySelectorAll('.hd-grid .hd-card__title')].filter((item) => item.getClientRects().length).length === 2);
    assert.deepEqual(await titles(page), ['Fixture lens', 'Fixture drill']);
    assert.equal(scenario.historyRequests, 1);
    await page.getByRole('button', { name: 'Tools', exact: true }).click();
    await page.waitForFunction(() => [...document.querySelectorAll('.hd-grid .hd-card__title')].find((item) => item.getClientRects().length)?.textContent === 'Fixture drill');
    assert.deepEqual(await titles(page), ['Fixture drill']);
    await page.getByRole('link', { name: 'Clear filters', exact: true }).click();
    assert.deepEqual(await titles(page), ['Fixture camera', 'Fixture lens', 'Fixture drill']);
    assert.equal(await page.locator('.results-summary:visible').innerText().then((text) => /3 items/.test(text)), true);
    // Occasion replaces category but retains the other explicit hard filters and chosen sort.
    await page.getByRole('button', { name: 'Tools', exact: true }).click();
    await openFilters(page);
    await page.locator('#sheet-q:visible').fill('Fixture');
    await page.locator('#sheet-city:visible').selectOption('Stockholm');
    await page.locator('#sort:visible').selectOption('price-asc');
    await page.locator('#startDate:visible').fill(today); await page.locator('#endDate:visible').fill(today);
    await page.getByRole('button', { name: 'Close filters', exact: true }).click();
    await page.getByRole('group', { name: 'Occasions', exact: true }).getByRole('button', { name: 'Party', exact: true }).click();
    const occasionParams = new URL(page.url()).searchParams;
    assert.equal(occasionParams.get('occasion'), 'party'); assert.equal(occasionParams.has('category'), false);
    for (const [key, value] of Object.entries({ q: 'Fixture', city: 'Stockholm', sort: 'price-asc', startDate: today, endDate: today })) assert.equal(occasionParams.get(key), value);
    assert.deepEqual(await titles(page), []);
    assert.match(await page.locator('.results-summary:visible').innerText(), /0 items/);
    await page.getByRole('button', { name: 'Filters · 4', exact: true }).waitFor();
    await page.getByRole('button', { name: 'Tools', exact: true }).click();
    assert.equal(new URL(page.url()).searchParams.has('occasion'), false);
    await page.goBack();
    await page.waitForFunction(() => [...document.querySelectorAll('[data-occasion="party"]')].some((item) => item.getClientRects().length && item.getAttribute('aria-pressed') === 'true'));
    await page.goForward();
    await page.waitForFunction(() => !new URL(location.href).searchParams.has('occasion'));
    await page.getByRole('link', { name: 'Clear filters', exact: true }).click();
    assert.equal(new URL(page.url()).searchParams.size, 0);
    assert.equal(scenario.historyRequests, 1);
    if (width === 1280) {
      await page.getByRole('group', { name: 'Occasions', exact: true }).getByRole('button', { name: 'Party', exact: true }).click();
      await page.getByRole('button', { name: 'AI search', exact: true }).click();
      const ai = page.locator('[data-ai-search-panel="open"]');
      await ai.getByRole('textbox').fill('A camera'); await ai.getByRole('button', { name: 'Send', exact: true }).click();
      await ai.getByRole('button', { name: 'Show matching items', exact: true }).click();
      assert.equal(new URL(page.url()).searchParams.has('occasion'), false);
      assert.deepEqual(await titles(page), ['Fixture camera']);
      await page.getByRole('link', { name: 'Clear filters', exact: true }).click();
    }
    ok(`${width}: occasion/category are mutually exclusive, URL history/reset work, and preferences cannot broaden empty occasion results`);
    await openFilters(page);
    const info = page.getByRole('button', { name: 'About sorting', exact: true });
    await info.focus();
    const tip = page.locator(`#${await info.getAttribute('aria-describedby')}`);
    await tip.waitFor(); assert.match(await tip.innerText(), /never sent to AI/);
      assert.match(await tip.innerText(), /Newest and oldest first/);
    const bounds = await tip.boundingBox(); assert.ok(bounds.x >= 0 && bounds.x + bounds.width <= width);
    await page.keyboard.press('Escape'); assert.equal(await info.getAttribute('aria-expanded'), 'false');
    await page.getByRole('button', { name: 'About rental dates', exact: true }).click();
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('dialog[open]').count(), 0);
      assert.equal(await page.locator('#catalogue-filters[data-open="true"]').count(), 1, 'Escape dismissed only the tooltip');
    await page.getByRole('button', { name: 'Close filters', exact: true }).click();
    await page.screenshot({ path: path.join(root, `.local/catalogue-personalization-${width}-light.png`), fullPage: true });
    ok(`${width}: InfoTip focus/tap works inside viewport; Escape dismisses tooltip without closing filters`);
    await page.evaluate(() => { document.documentElement.dataset.theme = 'dark'; });
    await page.screenshot({ path: path.join(root, `.local/catalogue-personalization-${width}-dark.png`), fullPage: true });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth), false);
    assert.deepEqual(errors, []);
    ok(`${width}: all explicit sorts and hard filters authoritative; no keystroke refetch, own-listing leak, overflow or hydration error`);
    await ctx.close();
  }

  for (const mode of ['anonymous', 'neutral', 'error']) {
    const { ctx, page, scenario, errors } = await context(1280, mode);
    await page.goto(base); await state(page, mode);
    assert.equal(await page.locator('[data-personalized="true"]:visible').count(), 0);
    assert.deepEqual(await titles(page), (mode === 'anonymous' ? listings : listings.filter((item) => item.owner.id !== anna.id)).map((item) => item.title));
    assert.equal(scenario.historyRequests, mode === 'anonymous' ? 0 : 1);
    assert.deepEqual(errors, []); ok(`${mode}: truthful neutral order and no fake personalized claim`); await ctx.close();
  }

  // Exercise actual client auth transitions while private history and logout responses are held.
  const identity = await context(1280);
  identity.scenario.holdHistory = gate(); identity.scenario.holdLogout = gate();
  await identity.page.goto(base); await state(identity.page, 'loading');
  await signedOut(identity.page);
  await state(identity.page, 'anonymous');
  assert.equal(await identity.page.locator('[data-personalized="true"]:visible').count(), 0);
  identity.scenario.holdHistory.resolve(); identity.scenario.holdLogout.resolve();
  await identity.page.getByRole('link', { name: 'Log in', exact: true }).first().waitFor();
  await identity.page.getByRole('link', { name: 'Log in', exact: true }).first().click();
  await identity.page.getByRole('button', { name: /Erik Berg.*erik@demo.example/ }).click();
  await identity.page.waitForURL(`${base}/`); await state(identity.page, 'ready');
  assert.deepEqual(await titles(identity.page), ['Fixture drill', 'Fixture camera', 'Fixture lens', 'Fixture own camera']);
  assert.equal(await identity.page.locator('[data-personalization]:visible').getAttribute('data-categories'), 'tools');
  assert.deepEqual(identity.errors, []);
  ok('logout clears immediately during pending auth, stale history cannot publish, and account switch uses only the new renter');
  await identity.ctx.close();
  assert.deepEqual(violations, []);
  ok('strict fixture: no real auth, financial mutation, private SSR/cache access or unrecognised network request');
})().catch(async (error) => {
  console.error(error); console.error(previewOutput); process.exitCode = 1;
  const pages = browser?.contexts().flatMap((ctx) => ctx.pages()) || [];
  const page = pages.at(-1);
  if (page) {
    await fs.mkdir(path.join(root, '.local'), { recursive: true });
    await page.screenshot({ path: path.join(root, '.local/catalogue-personalization-failure.png'), fullPage: true });
    await fs.writeFile(path.join(root, '.local/catalogue-personalization-failure.html'), await page.content());
    console.error(await page.locator('.hd-grid').evaluateAll((grids) => grids.map((grid) => ({ visible: grid.getBoundingClientRect().height, parents: [grid.parentElement?.outerHTML.slice(0, 300), grid.parentElement?.parentElement?.outerHTML.slice(0, 300)] }))));
  }
}).finally(async () => {
  if (browser) await browser.close();
  if (preview && preview.exitCode === null) { preview.kill('SIGTERM'); await new Promise((resolve) => preview.once('exit', resolve)); }
  await new Promise((resolve) => api.close(resolve));
});
