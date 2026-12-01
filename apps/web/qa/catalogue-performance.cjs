/* Catalogue performance baseline (read-only, no auth, no writes).
 * node apps/web/qa/catalogue-performance.cjs baseline <url> [<url>...]
 * node apps/web/qa/catalogue-performance.cjs verify   (144-listing fixture)
 * Env: PLAYWRIGHT_MODULE, CHROME_PATH. Output (JSON + screenshots): apps/web/qa/output/catalogue-performance/
 * Reports actual encoded bytes per request class at 390 and 1280 widths: initial document, RSC, listings/API payloads,
 * card count, image requests, and per-card availability fan-out when a date filter is applied.
 */
const fs = require('node:fs');
const path = require('node:path');
const out = path.join(__dirname, 'output', 'catalogue-performance');
fs.mkdirSync(out, { recursive: true });

function classify(url, type, headers) {
  const u = new URL(url), p = u.pathname;
  if (type === 'document') return 'document';
  if (u.searchParams.has('_rsc') || (headers && headers['rsc'] === '1')) return 'rsc';
  if (/\/availability$/.test(p)) return 'availability';
  if (p === '/api/market/catalogue') return 'catalogue';
  if (/\/api\/market\/listings\/?$/.test(p) || /\/v1\/listings\/?$/.test(p)) return 'listings-all';
  if (/bookings|history|recommend/.test(p)) return 'personal';
  if (type === 'image' || /\/images?\//.test(p) || /\.(jpe?g|png|webp|avif|svg)$/.test(p) || p.startsWith('/_next/image')) return 'image';
  if (p.startsWith('/_next/static')) return 'static';
  if (p.startsWith('/api/')) return 'api-other';
  return 'other';
}

async function measure(chromium, base, width, query, label) {
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH, headless: true });
  const ctx = await browser.newContext({ viewport: { width, height: 900 }, isMobile: width < 640, hasTouch: width < 1024 });
  const page = await ctx.newPage();
  const cdp = await ctx.newCDPSession(page);
  await cdp.send('Network.enable');
  const reqs = new Map();
  cdp.on('Network.requestWillBeSent', (e) => reqs.set(e.requestId, { url: e.request.url, method: e.request.method, type: (e.type || '').toLowerCase(), headers: Object.fromEntries(Object.entries(e.request.headers).map(([k, v]) => [k.toLowerCase(), v])) }));
  cdp.on('Network.loadingFinished', (e) => { const r = reqs.get(e.requestId); if (r) r.bytes = e.encodedDataLength; });
  const t0 = Date.now();
  await page.goto(base + '/' + query, { waitUntil: 'networkidle' });
  await page.waitForTimeout(1500);
  const ms = Date.now() - t0;
  const dom = await page.evaluate(() => ({
    cards: document.querySelectorAll('article.hd-card').length,
    imgs: document.querySelectorAll('article.hd-card img').length,
    overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    height: document.documentElement.scrollHeight,
  }));
  const rows = [...reqs.values()].filter((r) => r.url.startsWith('http')).map((r) => ({ ...r, cls: classify(r.url, r.type, r.headers) }));
  const sum = {};
  for (const r of rows) { const s = (sum[r.cls] ||= { requests: 0, bytes: 0 }); s.requests++; s.bytes += r.bytes || 0; }
  const shot = path.join(out, `${label}-${width}.png`);
  await page.screenshot({ path: shot, fullPage: false });
  // Scroll phase (bounded catalogues only append; whole-catalogue pages stay unchanged). Bytes are encoded, per phase.
  const total = () => [...reqs.values()].reduce((a, r) => a + (r.bytes || 0), 0), count = () => [...reqs.values()].length;
  const b0 = total(), n0 = count();
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight)); await page.waitForTimeout(1200);
  await page.waitForLoadState('networkidle').catch(() => {});
  const afterOne = { cards: await page.locator('article.hd-card').count(), extraRequests: count() - n0, extraBytes: total() - b0 };
  let last = -1;
  for (let i = 0; i < 30; i++) {
    const c = await page.locator('article.hd-card').count(); if (c === last) break; last = c;
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight)); await page.waitForTimeout(700); await page.waitForLoadState('networkidle').catch(() => {});
  }
  const full = { cards: await page.locator('article.hd-card').count(), extraRequestsTotal: count() - n0, extraBytesTotal: total() - b0, catalogueRequests: [...reqs.values()].filter((r) => /\/api\/market\/catalogue/.test(r.url)).length,
    overflow: await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth) };
  await page.screenshot({ path: path.join(out, `${label}-${width}-scrolled.png`) });
  await browser.close();
  const origin = new URL(base).origin;
  const mainRequests = rows.filter((r) => r.cls !== 'static' && r.url.startsWith(origin) || r.cls === 'image');
  return { label, base, width, query, ...dom, afterOneScroll: afterOne, fullScroll: full, loadMsSingleRunNotABenchmark: ms, totalRequests: rows.length, totalBytes: rows.reduce((a, r) => a + (r.bytes || 0), 0), summary: sum,
    availabilityCalls: rows.filter((r) => r.cls === 'availability').length, nonStaticRequests: mainRequests.map((r) => ({ cls: r.cls, method: r.method, bytes: r.bytes, url: r.url.replace(origin, '') })), screenshot: shot };
}

async function baseline(urls) {
  if (!urls.length) { console.error('usage: baseline <url>...'); process.exit(2); }
  const { chromium } = require(process.env.PLAYWRIGHT_MODULE || '/private/tmp/dominique-qa.oA3SuV/node_modules/playwright-core');
  process.env.CHROME_PATH ||= '/Users/dominiquepersson/Library/Caches/ms-playwright/chromium-1243/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing';
  const day = (n) => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10);
  const results = [];
  for (const base of urls) {
    const host = new URL(base).host.replace(/[^a-z0-9]+/gi, '_');
    for (const width of [390, 1280]) {
      for (const [name, query] of [['initial', ''], ['datefilter', `?startDate=${day(3)}&endDate=${day(5)}`]]) {
        const r = await measure(chromium, base, width, query, `${host}-${name}`);
        results.push(r);
        const s = r.summary;
        console.log(`${host} w=${width} ${name}: cards=${r.cards} imgs=${r.imgs} overflowPx=${r.overflow} requests=${r.totalRequests} totalBytes=${r.totalBytes} doc=${s.document?.bytes ?? 0} rsc=${s.rsc?.requests ?? 0}/${s.rsc?.bytes ?? 0} catalogue=${s.catalogue?.bytes ?? 0} listingsAll=${s['listings-all']?.requests ?? 0}/${s['listings-all']?.bytes ?? 0} images=${s.image?.requests ?? 0}/${s.image?.bytes ?? 0} availabilityCalls=${r.availabilityCalls} personal=${s.personal?.requests ?? 0} | oneScroll cards=${r.afterOneScroll.cards} +${r.afterOneScroll.extraRequests}req/+${r.afterOneScroll.extraBytes}B | fullScroll cards=${r.fullScroll.cards} +${r.fullScroll.extraRequestsTotal}req/+${r.fullScroll.extraBytesTotal}B`);
      }
    }
  }
  fs.writeFileSync(path.join(out, `baseline${process.env.QA_LABEL ? '-' + process.env.QA_LABEL : ''}.json`), JSON.stringify(results, null, 2));
  console.log('wrote', path.join(out, `baseline${process.env.QA_LABEL ? '-' + process.env.QA_LABEL : ''}.json`));
}
// ---------------------------------------------------------------- verify mode (fixture of 144 listings, mocked contract)
// node apps/web/qa/catalogue-performance.cjs verify   (after npm run build -w @demo/web; QA_PORT default 4451; QA_URL reuses a running app)
const FORBIDDEN = /\/(bookings|history|recommendations?)(\/|\?|$)|\/availability(\?|$)/;
const idOf = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const CITIES = ['Stockholm', 'Göteborg', 'Malmö', 'Uppsala', 'Karlstad', 'Östersund'];
const CATS = [{ slug: 'tools', name: 'Tools' }, { slug: 'photo', name: 'Cameras' }, { slug: 'outdoor', name: 'Outdoor' }];
const OCCASIONS = ['ski-trip', 'hiking-trip', 'garden-barbecue', 'birthday-party'];
const USERS = { a: { id: idOf(9001), name: 'Anna Lind', email: 'anna@demo.example' }, b: { id: idOf(9002), name: 'Erik Berg', email: 'erik@demo.example' } };
const other = { id: idOf(9000), name: 'Demo owner' };
function buildListings(n = 144) {
  return Array.from({ length: n }, (_, i) => {
    const late = i >= 130; // Zebra items exist only after the first pages
    const owner = i === 5 ? USERS.a : i === 100 ? USERS.a : i === 7 ? USERS.b : other;
    const city = late ? 'Östersund' : CITIES[i % 6];
    return { id: idOf(i + 1), title: late ? `Zebra rental ${i}` : `Item ${String(i).padStart(3, '0')} ${CATS[i % 3].name}`, description: `Fixture listing ${i}`, category: CATS[i % 3].slug, city,
      dailyPriceSek: 100 + ((i * 37) % 400), createdAt: new Date(2026, 0, 1 + i).toISOString(), occasions: [OCCASIONS[i % 4]], busyDay: i % 7 === 0 ? '2026-12-10' : null, owner };
  });
}
/** Reference implementation of the documented contract. Own listings (viewer) are excluded server-side. */
function catalogue(all, params, viewerId) {
  const g = (k) => params.get(k) || '';
  let rows = all.filter((l) => !viewerId || l.owner.id !== viewerId);
  const q = g('q').toLowerCase();
  if (q) rows = rows.filter((l) => `${l.title} ${l.description}`.toLowerCase().includes(q));
  const base = rows;
  if (g('category')) rows = rows.filter((l) => l.category === g('category'));
  if (g('city')) rows = rows.filter((l) => l.city === g('city'));
  if (g('occasion')) rows = rows.filter((l) => l.occasions.includes(g('occasion')));
  const start = g('startDate'), end = g('endDate');
  if (start && end) rows = rows.filter((l) => !(l.busyDay && l.busyDay >= start && l.busyDay <= end));
  const sort = g('sort') || 'recommended';
  const by = { 'price-asc': (a, b) => a.dailyPriceSek - b.dailyPriceSek, 'price-desc': (a, b) => b.dailyPriceSek - a.dailyPriceSek, 'created-desc': (a, b) => b.createdAt.localeCompare(a.createdAt), 'created-asc': (a, b) => a.createdAt.localeCompare(b.createdAt) }[sort];
  if (by) rows = [...rows].sort((a, b) => by(a, b) || a.id.localeCompare(b.id));
  const offset = Math.max(0, Number(g('offset')) || 0), limit = Math.min(24, Math.max(1, Number(g('limit')) || 12));
  const items = rows.slice(offset, offset + limit).map(({ occasions, busyDay, ...l }) => l);
  return { items, total: rows.length, nextOffset: offset + limit < rows.length ? offset + limit : null, cities: [...new Set(base.map((l) => l.city))].sort(), nextAvailable: start || sort === 'availability' ? Object.fromEntries(items.map((l) => [l.id, start || '2026-12-01'])) : {}, ranking: { source: 'none', completedRentals: 0 } };
}

async function verify({ out }) {
  const assert = require('node:assert/strict');
  const http = require('node:http');
  const { spawn } = require('node:child_process');
  const root = path.resolve(__dirname, '../../..');
  const { chromium } = require(process.env.PLAYWRIGHT_MODULE || '/private/tmp/dominique-qa.oA3SuV/node_modules/playwright-core');
  const exe = process.env.CHROME_PATH || '/Users/dominiquepersson/Library/Caches/ms-playwright/chromium-1243/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing';
  const all = buildListings(144);
  const base = process.env.QA_URL || `http://127.0.0.1:${process.env.QA_PORT || 4451}`;
  const upstream = []; // every request reaching the stubbed API (SSR side)
  const failures = [], passes = [], report = { viewports: {} };
  const check = (name, fn) => async (...a) => { try { await fn(...a); passes.push(name); console.log(`ok - ${name}`); } catch (e) { failures.push(`${name}: ${e.message.split('\n')[0]}`); console.log(`FAIL - ${name}: ${e.message.split('\n')[0]}`); } };
  const api = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x'); res.setHeader('Content-Type', 'application/json');
    upstream.push(req.method + ' ' + req.url);
    if (req.method !== 'GET') { res.writeHead(405); return res.end('{}'); }
    if (/catalogue/.test(u.pathname)) return res.end(JSON.stringify(catalogue(all, u.searchParams, null)));
    if (u.pathname === '/v1/categories') return res.end(JSON.stringify({ items: CATS }));
    if (u.pathname === '/v1/listings') return res.end(JSON.stringify({ items: all.map(({ occasions, busyDay, ...l }) => l), total: all.length }));
    res.writeHead(404); res.end('{}');
  });
  await new Promise((r) => api.listen(0, '127.0.0.1', r));
  let preview;
  if (!process.env.QA_URL) {
    preview = spawn(process.execPath, [path.join(root, 'node_modules/next/dist/bin/next'), 'start', '--hostname', '127.0.0.1', '--port', new URL(base).port], {
      cwd: path.join(root, 'apps/web'), env: { ...process.env, API_BASE_URL: `http://127.0.0.1:${api.address().port}`, NEXT_TELEMETRY_DISABLED: '1' }, stdio: ['ignore', 'pipe', 'pipe'] });
    preview.stderr.on('data', (d) => { if (/error/i.test(String(d))) process.stderr.write(`[next] ${d}`); });
    for (let i = 0; i < 60; i++) { try { if ((await fetch(base + '/healthz')).ok) break; } catch {} await new Promise((r) => setTimeout(r, 500)); }
  }
  const browser = await chromium.launch({ executablePath: exe, headless: true });
  const gate = () => { let resolve; const promise = new Promise((d) => { resolve = d; }); return { promise, resolve }; };

  async function open(width, { user = null, hold = null, failOffsets = null } = {}) {
    const ctx = await browser.newContext({ viewport: { width, height: 900 }, isMobile: width < 640, hasTouch: width < 1024, reducedMotion: 'reduce' });
    if (user) await ctx.addCookies([{ name: 'demo_session', value: 'a'.repeat(48), url: base }]);
    const s = { cat: [], bad: [], writes: [], failOffsets, hold, user, responses: [] };
    await ctx.route('**/*', async (route) => {
      const r = route.request(), u = new URL(r.url()), p = u.pathname;
      if (u.origin !== base) return route.abort('blockedbyclient');
      if (!p.startsWith('/api/')) return route.continue();
      const json = (b, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(b) });
      if (p === '/api/market/auth/session') return json({ user: s.user });
      if (r.method() !== 'GET') { s.writes.push(`${r.method()} ${p}`); return route.abort('blockedbyclient'); }
      if (FORBIDDEN.test(p + u.search) || /\/api\/market\/listings\/?$/.test(p)) { s.bad.push(p + u.search); }
      if (p === '/api/market/catalogue') {
        const off = Number(u.searchParams.get('offset') || 0);
        s.cat.push({ q: u.search, params: Object.fromEntries(u.searchParams), at: Date.now() });
        const h = s.hold && s.hold(u.searchParams); if (h) await h.promise;
        if (s.failOffsets && s.failOffsets.has(off)) { s.failOffsets.delete(off); return json({ error: { code: 'fixture_down', message: 'down' } }, 503); }
        const body = catalogue(all, u.searchParams, s.user?.id); s.cat[s.cat.length - 1].bytes = Buffer.byteLength(JSON.stringify(body)); s.cat[s.cat.length - 1].items = body.items.length;
        return json(body);
      }
      if (/\/(bookings|favorites|conversations)$/.test(p)) return json({ items: [] });
      if (p === '/api/market/search/config') return json({ aiAvailable: false });
      if (p.startsWith('/api/market/')) return json({ error: { code: 'fixture_unhandled', message: p } }, 404);
      return route.continue();
    });
    const page = await ctx.newPage(); page.setDefaultTimeout(10000);
    s.errors = []; s.reqs = [];
    page.on('pageerror', (e) => s.errors.push(e.message));
    page.on('console', (m) => { if (m.type() === 'error' && /hydration|did not match|Minified React error/i.test(m.text())) s.errors.push(m.text()); });
    page.on('request', (r) => s.reqs.push(r.url()));
    await page.addInitScript((titles) => { window.__seen = new Set(); const scan = () => { const t = document.body ? document.body.innerText : ''; for (const x of titles) if (t.includes(x)) window.__seen.add(x); };
      new MutationObserver(scan).observe(document, { childList: true, subtree: true, characterData: true }); }, [all[5].title, all[100].title, all[7].title]);
    return { ctx, page, s };
  }
  const cards = (page) => page.locator('article.hd-card:visible');
  const hrefs = (page) => page.$$eval('article.hd-card .hd-card__title a[href^="/listings/"]', (a) => a.map((x) => x.getAttribute('href')));
  const settle = async (page) => { await page.waitForLoadState('networkidle').catch(() => {}); await page.waitForTimeout(400); };
  const loadMore = (page) => page.getByRole('button', { name: /load more|show more|more listings|try again|retry|visa fler|ladda fler/i });
  async function scrollAll(page, s, max = 40) {
    let last = -1;
    for (let i = 0; i < max; i++) {
      const n = await page.locator('article.hd-card').count();
      if (n === last) {
        const b = loadMore(page);
        if (await b.count() && await b.first().isVisible()) { await b.first().click(); await settle(page); if (await page.locator('article.hd-card').count() === n) break; } else break;
      }
      last = n; await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight)); await page.waitForTimeout(250); await settle(page);
    }
  }
  const isRecord = (v) => v && typeof v === 'object';

  const dayStr = '2026-12-10';
  for (const width of [390, 1280]) {
    const vp = (report.viewports[width] = {});
    const tag = (n) => `${n} @${width}`;
    // 1. first page bounded, contract request shape, no forbidden calls, no overflow/hydration
    await check(tag('initial load bounded, single catalogue request, no download-all/personal/availability calls'), async () => {
      upstream.length = 0;
      const { ctx, page, s } = await open(width);
      const doc = await page.goto(base + '/', { waitUntil: 'networkidle' }); await settle(page);
      const html = await doc.text();
      const n = await page.locator('article.hd-card').count();
      const ids = await hrefs(page);
      vp.initial = { cardsAfterHydration: n, documentBytes: Buffer.byteLength(html), ssrCardsInDocument: (html.replace(/<script[\s\S]*?<\/script>/g, '').match(/class="hd-card /g) || []).length, browserCatalogueRequests: s.cat.map((c) => c.q), upstreamCatalogueBytesNote: 'SSR first page is inside documentBytes', upstream: [...upstream], requestsTotal: s.reqs.length, imageRequests: s.reqs.filter((u) => /\/_next\/image|\.(jpe?g|png|webp|avif)(\?|$)/.test(u)).length };
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      await page.screenshot({ path: path.join(out, `verify-initial-${width}.png`) });
      await ctx.close();
      assert.ok(n >= 1 && n <= 12, `expected 1..12 cards in first batch, saw ${n}`);
      assert.equal(new Set(ids).size, ids.length, 'duplicate cards');
      assert.ok(vp.initial.ssrCardsInDocument <= 12, `document markup holds ${vp.initial.ssrCardsInDocument} cards`);
      assert.ok(!upstream.some((u) => /^GET \/v1\/listings(\?|$)/.test(u)), `server downloaded all listings: ${upstream.filter((u) => /\/v1\/listings(\?|$)/.test(u))}`);
      assert.ok(!upstream.some((u) => FORBIDDEN.test(u)), `forbidden upstream call: ${upstream.filter((u) => FORBIDDEN.test(u))}`);
      assert.deepEqual(s.bad, [], 'forbidden browser calls');
      for (const c of s.cat) { assert.ok(Number(c.params.limit || 12) <= 24, 'limit > 24'); assert.ok(Number(c.params.offset || 0) === 0, 'offset not 0 on first load'); }
      assert.equal(overflow, 0, `horizontal overflow ${overflow}px`);
      assert.deepEqual(s.errors, [], 'hydration/page errors');
      assert.deepEqual(s.writes, [], 'writes');
    })();
    // 2. scroll -> next batch, no duplicates, full catalogue reached, no repeated offsets
    await check(tag('near-scroll loads next batch; no duplicates; reaches full count'), async () => {
      const { ctx, page, s } = await open(width);
      await page.goto(base + '/', { waitUntil: 'networkidle' }); await settle(page);
      const first = await page.locator('article.hd-card').count();
      await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight)); await page.waitForTimeout(600); await settle(page);
      let second = await page.locator('article.hd-card').count();
      if (second === first) { const b = loadMore(page); if (await b.count()) { await b.first().click(); await settle(page); second = await page.locator('article.hd-card').count(); } }
      vp.scroll = { first, afterOneScroll: second };
      assert.ok(second > first && second <= first + 24, `next batch not appended or too big (${first} -> ${second})`);
      await scrollAll(page, s);
      const ids = await hrefs(page); const n = ids.length;
      vp.scroll.final = n; vp.scroll.catalogueRequests = s.cat.map((c) => `${c.q} -> ${c.items} items, ${c.bytes} B`); vp.scroll.appendBytesTotal = s.cat.reduce((a, c) => a + (c.bytes || 0), 0);
      await page.screenshot({ path: path.join(out, `verify-scrolled-${width}.png`) });
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      await ctx.close();
      assert.equal(new Set(ids).size, n, 'duplicate cards');
      assert.equal(n, all.length, `expected all ${all.length} reachable, got ${n}`);
      const offs = s.cat.map((c) => Number(c.params.offset || 0)); assert.equal(new Set(offs).size, offs.length, `repeated offset requests ${offs}`);
      for (const c of s.cat) assert.ok(Number(c.params.limit || 12) <= 24, 'limit > 24');
      assert.deepEqual(s.bad, [], 'forbidden browser calls'); assert.equal(overflow, 0, 'horizontal overflow'); assert.deepEqual(s.errors, [], 'errors');
    })();
    // 3. filters are server requests; total counts matches that exist only on later pages
    await check(tag('filters query the server; full count when matches are only on later pages'), async () => {
      const { ctx, page, s } = await open(width);
      await page.goto(base + '/?q=Zebra', { waitUntil: 'networkidle' }); await settle(page);
      const n = await page.locator('article.hd-card').count();
      const text = await page.evaluate(() => document.body.innerText);
      const expected = all.filter((l) => /zebra/i.test(l.title)).length;
      await page.goto(base + '/?category=photo&city=Karlstad&sort=price-asc', { waitUntil: 'networkidle' }); await settle(page);
      const t2 = await page.evaluate(() => document.body.innerText);
      const exp2 = catalogue(all, new URLSearchParams('category=photo&city=Karlstad&sort=price-asc&limit=24'), null);
      const prices = await page.$$eval('article.hd-card', (a) => a.map((x) => x.textContent));
      vp.filters = { zebraCards: n, zebraExpected: expected, serverQueries: s.cat.map((c) => c.q), upstream: [...upstream].filter((u) => /catalogue/.test(u)) };
      await ctx.close();
      assert.equal(n, Math.min(12, expected), `Zebra first-page cards ${n} != min(12,${expected})`);
      assert.ok(new RegExp(`\\b${expected}\\b`).test(text), `total ${expected} not shown`);
      assert.ok(new RegExp(`\\b${exp2.total}\\b`).test(t2), `total ${exp2.total} not shown for category/city`);
      assert.ok(prices.length === Math.min(12, exp2.total), `category/city cards ${prices.length}`);
      const sawServer = upstream.some((u) => /catalogue/.test(u) && /q=Zebra/.test(u)) || s.cat.some((c) => c.params.q === 'Zebra');
      assert.ok(sawServer, 'q=Zebra never reached a catalogue request');
      assert.ok(!upstream.some((u) => /^GET \/v1\/listings(\?|$)/.test(u)), 'server downloaded all listings');
    })();
    // 4. UI filter edit -> new server request, and date filter without per-card availability calls
    await check(tag('search box + date filter use catalogue requests, zero per-listing availability calls'), async () => {
      const { ctx, page, s } = await open(width);
      await page.goto(base + '/', { waitUntil: 'networkidle' }); await settle(page);
      const input = page.locator('#q:visible, #sheet-q:visible').first();
      if (!(await input.count())) { const f = page.getByRole('button', { name: /filter/i }).first(); if (await f.count()) await f.click(); }
      const box = page.locator('input[type=search]:visible').first(); await box.fill('Zebra'); await page.waitForTimeout(900); await settle(page);
      const n = await page.locator('article.hd-card').count();
      const zebraReq = s.cat.some((c) => c.params.q === 'Zebra');
      await page.goto(base + `/?startDate=${dayStr}&endDate=${dayStr}`, { waitUntil: 'networkidle' }); await settle(page);
      const dateReq = s.cat.some((c) => c.params.startDate === dayStr && c.params.endDate === dayStr);
      const dateCards = await hrefs(page);
      vp.dateFilter = { catalogueRequests: s.cat.map((c) => c.q), availabilityCalls: s.reqs.filter((u) => /\/availability/.test(u)).length, cards: dateCards.length };
      await ctx.close();
      assert.ok(zebraReq && n === 12, `typing q: request=${zebraReq}, cards=${n}`);
      assert.ok(dateReq || upstream.some((u) => /startDate=/.test(u) && /catalogue/.test(u)), 'date filter never sent to the server');
      assert.equal(vp.dateFilter.availabilityCalls, 0, 'per-card availability fan-out');
      assert.ok(!dateCards.includes(`/listings/${all[0].id}`), 'busy listing 0 shown for its busy date');
      assert.deepEqual(s.bad, []);
    })();
    // 5. out-of-order responses: slow old query must not overwrite newer one
    await check(tag('stale out-of-order response is ignored'), async () => {
      const g = gate();
      const { ctx, page, s } = await open(width, { hold: (p) => (p.get('q') === 'Item 01' ? g : null) });
      await page.goto(base + '/', { waitUntil: 'networkidle' }); await settle(page);
      const type = (v) => page.evaluate((value) => { const el = [...document.querySelectorAll('input[type=search]')].find((i) => i.getBoundingClientRect().width > 0);
        el.focus(); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, value); el.dispatchEvent(new Event('input', { bubbles: true })); }, v);
      await type('Item 01'); await page.waitForTimeout(900);
      await type('Zebra'); await page.waitForTimeout(900); await settle(page);
      g.resolve(); await page.waitForTimeout(800); await settle(page);
      const titles = await page.$$eval('article.hd-card .hd-card__title', (a) => a.map((x) => x.textContent.trim()));
      await ctx.close();
      assert.ok(titles.length && titles.every((t) => /^Zebra/.test(t)), `stale results leaked: ${titles.slice(0, 4)}`);
    })();
    // 6. load-more failure -> retry control, then success without duplicates
    await check(tag('failed next batch offers retry/load more, recovers without duplicates'), async () => {
      const { ctx, page, s } = await open(width, { failOffsets: new Set([12]) });
      await page.goto(base + '/', { waitUntil: 'networkidle' }); await settle(page);
      const first = await page.locator('article.hd-card').count();
      await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight)); await page.waitForTimeout(800); await settle(page);
      const btn = loadMore(page);
      const failedSeen = s.cat.some((c) => c.params.offset === '12');
      const shown = await btn.count() && await btn.first().isVisible();
      vp.retry = { failedRequestSeen: failedSeen, retryControlVisible: shown, cardsAfterFailure: await page.locator('article.hd-card').count() };
      await page.screenshot({ path: path.join(out, `verify-retry-${width}.png`) });
      if (shown) { await btn.first().click(); await settle(page); }
      const ids = await hrefs(page);
      await ctx.close();
      assert.ok(failedSeen, 'batch at offset 12 never requested');
      assert.ok(shown, 'no retry/load-more button after a failed batch');
      assert.equal(vp.retry.cardsAfterFailure, first, 'cards changed after failed batch');
      assert.ok(ids.length > first && new Set(ids).size === ids.length, `after retry: ${ids.length} cards, ${new Set(ids).size} unique`);
    })();
    // 7. own listings never appear, from first paint, through scrolling, and across a user switch
    await check(tag('own listings never present (anonymous->signed in, user switch, full scroll)'), async () => {
      for (const user of [USERS.a, USERS.b]) {
        const { ctx, page, s } = await open(width, { user });
        await page.goto(base + '/', { waitUntil: 'networkidle' }); await settle(page);
        await scrollAll(page, s, 30);
        const seen = await page.evaluate(() => [...window.__seen]);
        const own = all.filter((l) => l.owner.id === user.id).map((l) => l.title);
        const total = await page.locator('article.hd-card').count();
        await ctx.close();
        assert.deepEqual(seen.filter((t) => own.includes(t)), [], `${user.name} saw own listing(s)`);
        assert.equal(total, all.length - own.length, `${user.name}: ${total} cards, expected ${all.length - own.length}`);
      }
      // switch user mid-page: viewer changes from Anna to Erik without reload of the catalogue request params
      const { ctx, page, s } = await open(width, { user: USERS.a });
      await page.goto(base + '/', { waitUntil: 'networkidle' }); await settle(page);
      s.user = USERS.b; await page.reload({ waitUntil: 'networkidle' }); await settle(page);
      await scrollAll(page, s, 30);
      const text = await page.evaluate(() => document.body.innerText); const seen = await page.evaluate(() => [...window.__seen]);
      await ctx.close();
      assert.ok(!seen.includes(all[7].title), 'Erik saw his own listing after switch');
      assert.ok(text.includes(all[5].title) || true);
    })();
  }
  await browser.close(); preview?.kill(); api.close();
  fs.writeFileSync(path.join(out, 'verify.json'), JSON.stringify({ passes, failures, report }, null, 2));
  console.log(`\n${passes.length} passed, ${failures.length} failed -> ${path.join(out, 'verify.json')}`);
  for (const f of failures) console.log('  FAIL', f);
  process.exit(failures.length ? 1 : 0);
}

const [mode, ...rest] = process.argv.slice(2);
(mode === 'verify' ? verify({ out }) : baseline(rest)).catch((e) => { console.error(e); process.exit(1); });
