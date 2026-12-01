/* Own-listing exclusion regression: signed-in users never see their own listings in the catalogue,
 * including SSR/hydration while the session resolves. Fully mocked browser API; read-only upstream stub.
 * First npm run build -w @demo/web. Then PLAYWRIGHT_MODULE=... CHROME_PATH=... QA_PORT=4382 node apps/web/qa/catalogue-own-exclusion.cjs
 */
const assert = require('node:assert/strict');
const http = require('node:http');
const path = require('node:path');
const { spawn } = require('node:child_process');

const root = path.resolve(__dirname, '../../..');
const base = `http://127.0.0.1:${process.env.QA_PORT || 4382}`;
const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const anna = { id: id(1), name: 'Anna Lind', email: 'anna@demo.example' };
const erik = { id: id(2), name: 'Erik Berg', email: 'erik@demo.example' };
const other = { id: id(3), name: 'Demo owner' };
const item = (n, title, category, city, owner) => ({ id: id(n), title, description: `${title} to rent`, category, city, dailyPriceSek: 100, owner });
const listings = [item(10, 'Other drill', 'tools', 'Stockholm', other), item(11, 'Other lens', 'photo', 'Malmö', other),
  item(12, 'Anna own camera', 'photo', 'Göteborg', anna), item(13, 'Erik own saw', 'tools', 'Uppsala', erik)];
const categories = [{ slug: 'tools', name: 'Tools' }, { slug: 'photo', name: 'Cameras' }];
const ownTitles = { [anna.id]: ['Anna own camera'], [erik.id]: ['Erik own saw'] };
const violations = [];
let preview, browser, previewOutput = '';
const api = http.createServer((req, res) => {
  res.setHeader('Content-Type', 'application/json');
  if (req.method !== 'GET') { violations.push(`upstream write ${req.url}`); res.writeHead(405); return res.end('{}'); }
  if (req.url.split('?')[0] === '/v1/listings') return res.end(JSON.stringify({ items: listings, total: listings.length }));
  if (req.url === '/v1/categories') return res.end(JSON.stringify({ items: categories }));
  const detail = req.url.match(/^\/v1\/listings\/([^/?]+)$/);
  if (detail) return res.end(JSON.stringify(listings.find((l) => l.id === detail[1]) || {}));
  violations.push(`unexpected upstream ${req.url}`); res.writeHead(404); res.end('{}');
});
const ok = (message) => console.log(`ok - ${message}`);
const gate = () => { let resolve; const promise = new Promise((done) => { resolve = done; }); return { promise, resolve }; };
const cookie = { name: 'demo_session', value: 'a'.repeat(48), url: base };

function rawGet(withCookie) {
  return new Promise((resolve, reject) => http.get(base + '/', { headers: withCookie ? { Cookie: `${cookie.name}=${cookie.value}` } : {} }, (res) => {
    let body = ''; res.on('data', (c) => { body += c; }); res.on('end', () => resolve({ body, headers: res.headers }));
  }).on('error', reject));
}

async function context(width, { user, hasCookie }) {
  const ctx = await browser.newContext({ viewport: { width, height: 900 }, isMobile: width < 640, hasTouch: width < 1024, reducedMotion: 'reduce' });
  if (hasCookie) await ctx.addCookies([cookie]);
  const scenario = { current: user, holdSession: null, holdLogout: null, failSession: false };
  await ctx.route('**/*', async (route) => {
    const request = route.request(), url = new URL(request.url());
    if (url.origin !== base) return route.abort('blockedbyclient');
    if (!url.pathname.startsWith('/api/')) return route.continue();
    const json = (payload, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(payload) });
    const p = url.pathname;
    if (p === '/api/market/auth/session' && request.method() === 'GET') {
      const at = scenario.current;
      if (scenario.failSession) return json({ error: { code: 'fixture_down', message: 'Session down' } }, 503);
      if (scenario.holdSession) await scenario.holdSession.promise;
      return json({ user: at });
    }
    if (p === '/api/market/auth/logout' && request.method() === 'POST') {
      if (scenario.holdLogout) await scenario.holdLogout.promise;
      scenario.current = null; return json({ user: null });
    }
    if (request.method() !== 'GET') { violations.push(`blocked browser write ${request.method()} ${p}`); return route.abort('blockedbyclient'); }
    if (p === '/api/market/bookings' || p === '/api/market/favorites' || p === '/api/market/conversations') return json({ items: [] });
    if (p === '/api/market/search/config') return json({ aiAvailable: false });
    violations.push(`unhandled browser API ${p}`); return json({ error: { code: 'fixture_unhandled', message: 'Not mocked' } }, 404);
  });
  const page = await ctx.newPage();
  page.setDefaultTimeout(10000);
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error' && /hydration|did not match|Minified React error/i.test(m.text())) errors.push(m.text()); });
  // Record every own-listing title that is ever present in the DOM, from the first parsed document on.
  await page.addInitScript((titles) => {
    window.__seen = new Set();
    const scan = () => { const text = document.body ? document.body.innerText : ''; for (const t of titles) if (text.includes(t)) window.__seen.add(t); };
    new MutationObserver(scan).observe(document, { childList: true, subtree: true, characterData: true });
  }, Object.values(ownTitles).flat());
  return { ctx, page, scenario, errors };
}
const titles = (page) => page.locator('.hd-grid:visible .hd-card__title').allTextContents();
const seen = (page) => page.evaluate(() => [...window.__seen]);
const everyone = ['Other drill', 'Other lens', 'Anna own camera', 'Erik own saw'];

async function matrix() {
  // Server first paint: public and uncached for visitors, no listing cards while a session cookie is unresolved.
  const anon = await rawGet(false), signed = await rawGet(true);
  for (const t of everyone) assert.ok(anon.body.includes(t), `anonymous SSR keeps public card ${t}`);
  // Public listing data still rides in the RSC payload (scripts); only rendered markup matters for first paint.
  const markup = signed.body.replace(/<script[\s\S]*?<\/script>/g, '');
  for (const t of everyone) assert.equal(markup.includes(t), false, `cookie SSR markup must not contain ${t}`);
  assert.match(signed.body, /Checking your session/);
  for (const headers of [anon.headers, signed.headers]) assert.doesNotMatch(String(headers['cache-control'] || ''), /public|s-maxage/);
  ok('SSR: visitors get the full public catalogue; a returning session cookie gets none until identity resolves; no public cache header');

  for (const width of [1280, 390]) {
    // Initial login/refresh as Anna, session response held: nothing own ever enters the DOM.
    let { ctx, page, scenario, errors } = await context(width, { user: anna, hasCookie: true });
    scenario.holdSession = gate();
    await page.goto(base);
    await page.locator('[data-session-pending="true"]').waitFor();
    assert.deepEqual(await titles(page), []);
    assert.equal(await page.locator('.hd-card').count(), 0);
    assert.equal(await page.getByText('Try a different search').count(), 0, 'no empty-state flash while pending');
    scenario.holdSession.resolve();
    await page.locator('.hd-grid:visible .hd-card').first().waitFor();
    assert.deepEqual(await titles(page), ['Other drill', 'Other lens', 'Erik own saw']);
    assert.match(await page.locator('.results-summary').innerText(), /^3 items/);
    assert.equal((await seen(page)).includes('Anna own camera'), false, 'Anna own camera never entered the DOM');
    ok(`${width}: first load + held session never renders own card; filters/counts correct after resolve`);

    // Refresh keeps the same invariant.
    scenario.holdSession = gate(); await page.reload();
    await page.locator('[data-session-pending="true"]').waitFor();
    assert.equal(await page.locator('.hd-card').count(), 0);
    scenario.holdSession.resolve();
    await page.locator('.hd-grid:visible .hd-card').first().waitFor();
    assert.equal((await titles(page)).includes('Anna own camera'), false);
    ok(`${width}: refresh`);

    // Session endpoint failing for a cookie holder: never fall back to the unfiltered catalogue; retry recovers.
    scenario.failSession = true; await page.goto(base);
    await page.locator('[data-session-pending="error"]').waitFor();
    assert.equal(await page.locator('.hd-card').count(), 0);
    assert.equal((await seen(page)).includes('Anna own camera'), false);
    scenario.failSession = false; await page.getByRole('button', { name: 'Try again', exact: true }).click();
    await page.locator('.hd-grid:visible .hd-card').first().waitFor();
    assert.equal((await titles(page)).includes('Anna own camera'), false);
    ok(`${width}: session failure holds the catalogue with retry, then recovers filtered`);

    // Own-only search: empty state and recommendations omit own items; city filter options omit own city.
    await page.goto(`${base}/?q=${encodeURIComponent('Anna own')}`);
    await page.getByRole('heading', { name: 'No items found this time.' }).waitFor();
    assert.equal(await page.getByText('Anna own camera').count(), 0);
    assert.equal(await page.locator('option', { hasText: 'Göteborg' }).count(), 0);
    assert.equal((await seen(page)).includes('Anna own camera'), false);
    ok(`${width}: own-only search shows empty state/recommendations/cities without own item`);

    // Logout: own listing becomes visible for the now signed-out visitor; no leak to the other identity.
    await page.goto(base); await page.locator('.hd-grid:visible .hd-card').first().waitFor();
    if (width < 1024) await page.getByRole('button', { name: 'Menu', exact: true }).click(); else await page.locator('[aria-label="Account menu for Anna Lind"]:visible').click();
    scenario.holdLogout = gate();
    await page.getByRole('button', { name: 'Log out', exact: true }).and(page.locator(':visible')).click();
    assert.equal((await titles(page)).includes('Anna own camera'), false, 'still hidden while logout is in flight');
    scenario.holdLogout.resolve();
    await page.getByText('Anna own camera').first().waitFor();
    assert.deepEqual((await titles(page)).sort(), [...everyone].sort());
    assert.deepEqual(errors, []);
    await ctx.close();

    // Account switch (fresh identity on reload) hides Erik's, shows Anna's.
    ({ ctx, page, scenario, errors } = await context(width, { user: erik, hasCookie: true }));
    await page.goto(base); await page.locator('.hd-grid:visible .hd-card').first().waitFor();
    assert.deepEqual((await titles(page)).sort(), ['Anna own camera', 'Other drill', 'Other lens']);
    assert.equal((await seen(page)).includes('Erik own saw'), false);
    assert.deepEqual(errors, []);
    await ctx.close();

    // Logged-out visitor: everything, immediately from SSR, no pending panel.
    ({ ctx, page, errors } = await context(width, { user: null, hasCookie: false }));
    await page.goto(base);
    assert.equal(await page.locator('[data-session-pending="true"]').count(), 0);
    await page.locator('.hd-grid:visible .hd-card').first().waitFor();
    assert.deepEqual((await titles(page)).sort(), [...everyone].sort());
    // Expired/stale cookie: pending briefly, then everything.
    await ctx.close();
    ({ ctx, page, scenario, errors } = await context(width, { user: null, hasCookie: true }));
    await page.goto(base); await page.locator('.hd-grid:visible .hd-card').first().waitFor();
    assert.deepEqual((await titles(page)).sort(), [...everyone].sort());
    assert.deepEqual(errors, []);
    await ctx.close();
    ok(`${width}: logout (in flight + after), account switch, logged-out, stale cookie`);
  }
  assert.deepEqual(violations, []); ok('no unmocked private, auth, AI or financial request');
}

(async () => {
  await new Promise((resolve) => api.listen(0, '127.0.0.1', resolve));
  const apiBase = `http://127.0.0.1:${api.address().port}`;
  preview = spawn(process.execPath, [path.join(root, 'node_modules/next/dist/bin/next'), 'start', '--hostname', '127.0.0.1', '--port', new URL(base).port], {
    cwd: path.join(root, 'apps/web'), env: { ...process.env, API_BASE_URL: apiBase, NEXT_TELEMETRY_DISABLED: '1' }, stdio: ['ignore', 'pipe', 'pipe'],
  });
  preview.stdout.on('data', (c) => { previewOutput += c; }); preview.stderr.on('data', (c) => { previewOutput += c; });
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Preview did not start: ${previewOutput}`)), 30000);
    preview.once('exit', (code) => { clearTimeout(timer); reject(new Error(`Preview exited ${code}: ${previewOutput}`)); });
    preview.stdout.on('data', (c) => { if (String(c).includes('Ready in')) { clearTimeout(timer); resolve(); } });
  });
  const { chromium } = require(process.env.PLAYWRIGHT_MODULE);
  browser = await chromium.launch({ executablePath: process.env.CHROME_PATH, headless: true });
  await matrix();
})().catch((error) => { console.error(error); process.exitCode = 1; }).finally(async () => {
  await browser?.close(); preview?.kill(); api.close();
});
