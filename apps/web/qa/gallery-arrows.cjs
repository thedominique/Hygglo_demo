/* Gallery QA against the real mapping in lib/listing-images.ts. Isolated: mock API only, no database/AI/payments.
 * Build web first (next build --webpack). Env: PLAYWRIGHT_MODULE, CHROME_PATH, QA_PORT (default 4760), MOCK_PORT (default 4761),
 * SHOT_DIR (optional screenshots). Spawns `next start` itself.
 */
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright-core');
const http = require('node:http'); const fs = require('node:fs'); const path = require('node:path');
const { spawn } = require('node:child_process'); const assert = require('node:assert/strict');
const root = path.resolve(__dirname, '../../..');
const base = `http://127.0.0.1:${process.env.QA_PORT || 4760}`;
const shots = process.env.SHOT_DIR; if (shots) fs.mkdirSync(shots, { recursive: true });
const jpeg = fs.readFileSync(path.join(__dirname, '../public/demo-images/tripod.jpg'));
const mk = (id, title, extra = {}) => ({ id, title, description: 'Fictional demo item', category: 'tools', city: 'Stockholm', dailyPriceSek: 100, owner: { id: '00000000-0000-4000-8000-000000000003', name: 'Fixture owner' }, ...extra });
const seed = (n) => `7b1f3a52-0c1e-4a57-9a6e-1d1c0b2a${String(n).padStart(4, '0')}`;
const hundred = (n) => `5e0d0000-0c1e-4a57-9a6e-${String(n).padStart(12, '0')}`;
// files = expected mapped slides in order (overview, separate photos, detail crops); crops = indexes that are detail crops
const cases = [
  { key: 'seed drill', l: mk(seed(1), 'QA Seed drill'), files: ['drill', 'drill-detail'], crops: [1] },
  { key: 'new drone', l: mk(seed(19), 'QA Drone'), files: ['drone', 'drone-2', 'drone-3', 'drone-4', 'drone-detail-gimbal'], crops: [4] },
  { key: 'rotary hammer', l: mk(hundred(2), 'QA Rotary hammer'), files: ['rotary-hammer', 'rotary-hammer-2', 'rotary-hammer-3'], crops: [] },
  { key: 'crop gallery', l: mk(hundred(56), 'QA Mountain bike'), files: ['mountainbike', 'mountainbike-detail-frame'], crops: [1] },
  { key: 'fat bike series', l: mk(hundred(54), 'QA Fat bike'), files: ['fat-bike', 'fat-bike-2', 'fat-bike-3'], crops: [] },
  { key: 'phone gimbal series', l: mk(hundred(85), 'QA Phone gimbal'), files: ['gimbal', 'gimbal-2', 'gimbal-3'], crops: [] },
  { key: 'upload overrides seed', l: mk(seed(3), 'QA Upload over seed', { hasPhoto: true, photoCount: 3 }), upload: 3 },
];
const artwork = mk(hundred(16), 'QA Long-reach drywall sander');
const all = [...cases.map((c) => c.l), artwork];
const hits = [];
const api = http.createServer((q, r) => {
  if (process.env.DEBUG_QA) console.log('MOCK', q.url); const u = new URL(q.url, 'http://x'); const j = (b, s = 200) => { r.writeHead(s, { 'content-type': 'application/json' }); r.end(JSON.stringify(b)); };
  let m;
  if (u.pathname === '/v1/categories') return j({ items: [{ slug: 'tools', name: 'Tools' }] });
  if (u.pathname === '/v1/catalogue') return j({ items: all, total: all.length, nextOffset: null, cities: ['Stockholm'], nextAvailable: {}, ranking: { source: 'none', completedRentals: 0 } });
  if (u.pathname === '/v1/listings') return j({ items: all, total: all.length });
  if ((m = /^\/v1\/listings\/([^/]+)\/photos\/(\d)$/.exec(u.pathname))) { r.writeHead(200, { 'content-type': 'image/jpeg' }); return r.end(jpeg); }
  if ((m = /^\/v1\/listings\/([^/]+)$/.exec(u.pathname))) { const l = all.find((x) => x.id === m[1]); return l ? j(l) : j({ error: { code: 'not_found', message: 'x' } }, 404); }
  hits.push(u.pathname); j({ error: { code: 'not_found', message: 'x' } }, 404);
});
let passes = 0; const ok = (name) => { passes++; console.log('  ok', name); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
(async () => {
  await new Promise((r) => api.listen(Number(process.env.MOCK_PORT || 4761), '127.0.0.1', r));
  const web = spawn(process.execPath, [path.join(root, 'node_modules/next/dist/bin/next'), 'start', '--hostname', '127.0.0.1', '--port', new URL(base).port], { cwd: path.join(root, 'apps/web'), env: { ...process.env, API_BASE_URL: `http://127.0.0.1:${api.address().port}`, NEXT_TELEMETRY_DISABLED: '1' }, stdio: 'ignore' });
  let b;
  try {
    for (let i = 0; i < 60; i++) { try { await fetch(base + '/nope'); break; } catch { await sleep(500); } }
    b = await chromium.launch({ executablePath: process.env.CHROME_PATH, headless: true });
    for (const [width, touch, colorScheme] of [[390, true, 'light'], [390, true, 'dark'], [1280, false, 'light'], [1280, false, 'dark']]) {
      const ctx = await b.newContext({ viewport: { width, height: 900 }, hasTouch: touch, isMobile: touch, colorScheme });
      const p = await ctx.newPage(); p.setDefaultTimeout(10000);
      const errs = []; p.on('pageerror', (e) => errs.push(e.message)); if (process.env.DEBUG_QA) { p.on('response', (r) => r.status() >= 400 && console.log(r.status(), r.url())); p.on('pageerror', (e) => console.log('PE', e.message)); p.on('request', (r) => console.log('REQ', r.url())); p.on('console', (m) => console.log('C', m.text().slice(0, 200))); }
      await ctx.route('**/api/**', (route) => {
        const url = new URL(route.request().url());
        if (/^\/api\/market\/listings\/[^/]+\/photos\/\d$/.test(url.pathname)) return route.fulfill({ status: 200, contentType: 'image/jpeg', body: jpeg });
        if (url.pathname === '/api/market/catalogue') return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ items: all, total: all.length, nextOffset: null, cities: ['Stockholm'], nextAvailable: {}, ranking: { source: 'none', completedRentals: 0 } }) });
        if (url.pathname.endsWith('/auth/session')) return route.fulfill({ status: 200, contentType: 'application/json', body: '{"user":null}' });
        if (url.pathname.endsWith('/search/config')) return route.fulfill({ status: 200, contentType: 'application/json', body: '{"aiAvailable":false}' });
        if (url.pathname.endsWith('/favorites') || url.pathname.endsWith('/bookings')) return route.fulfill({ status: 200, contentType: 'application/json', body: '{"items":[]}' });
        if (url.pathname.endsWith('/availability')) return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ listingId: url.pathname.split('/')[4], owner: { id: '00000000-0000-4000-8000-000000000003', name: 'Fixture owner' }, blocked: [], today: '2026-11-28', maxDate: '2027-11-28', checkoutAvailable: false, checkoutMaxTotalSek: 1000 }) });
        console.log('unmocked browser API', url.pathname); return route.fulfill({ status: 404, contentType: 'application/json', body: '{}' });
      });
      console.log(`== width ${width} ${touch ? 'touch' : 'pointer'} ${colorScheme}`);
      await p.goto(base + '/#catalogue', { waitUntil: 'networkidle' });
      await p.waitForSelector('.hd-card').catch(async (e) => { console.log((await p.locator('body').innerText()).slice(0, 800)); throw e; });
      for (const c of cases) {
        const title = c.l.title; console.log(`- ${c.key}`);
        const card = p.locator('.hd-card', { hasText: title }).first();
        const g = card.getByRole('group', { name: `${title} photos` });
        await g.scrollIntoViewIfNeeded();
        const n = c.upload ?? c.files.length;
        const next = g.getByRole('button', { name: /^Next photo/ }), prev = g.getByRole('button', { name: /^Previous photo/ });
        const dots = g.getByRole('button', { name: /^Show photo/ });
        assert.equal(await dots.count(), n, 'dot count'); ok(`${n} slides`);
        const cur = () => dots.evaluateAll((d) => d.findIndex((x) => x.getAttribute('aria-current') === 'true'));
        const src = () => g.locator('img').getAttribute('src');
        const alt = () => g.locator('img').getAttribute('alt');
        const expectSrc = async (i) => {
          assert.equal(await cur(), i, 'index ' + i);
          if (c.upload) assert.match(await src(), new RegExp(`/photos/${i}$`));
          else assert.equal(decodeURIComponent(await src()).replace(/.*\/demo-images\//, ''), c.files[i] + '.jpg');
          assert.equal(await g.locator('img').count(), 1, 'only the selected image in DOM');
        };
        const url = p.url();
        await expectSrc(0); ok('first slide is overview/first');
        if (!c.upload) assert.match(await alt(), /illustrative demo photo, not the listed item/);
        const swipe = async (dir) => { // dir -1: finger moves right (previous), +1: left (next)
          const v = await g.locator('.hd-card__media').boundingBox(); const y = v.y + v.height / 2;
          const cdp = await ctx.newCDPSession(p); const t = (type, x) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] });
          const a = v.x + v.width * (dir > 0 ? 0.8 : 0.2), z = v.x + v.width * (dir > 0 ? 0.2 : 0.8);
          await t('touchStart', a); await t('touchMove', (a + z) / 2); await t('touchMove', z); await t('touchEnd'); await sleep(250); await cdp.detach();
        };
        if (touch) {
          assert.equal(await next.isVisible(), false); assert.equal(await prev.isVisible(), false); ok('touch: arrows hidden by design, dots remain');
          await swipe(-1); await expectSrc(n - 1); ok('swipe right from first wraps to last');
          await swipe(1); await expectSrc(0); ok('swipe left from last wraps to first');
          assert.equal(p.url(), url); ok('swipes do not navigate');
        } else {
        await prev.click(); await expectSrc(n - 1); ok('prev from first wraps to last');
        await next.click(); await expectSrc(0); ok('next from last wraps to first');
        for (let i = 1; i < n; i++) { await next.click(); await expectSrc(i); }
        ok('next walks every slide in order');
        }
        for (let i = n - 1; i >= 0; i--) { await dots.nth(i).click(); await expectSrc(i); }
        ok('every dot selects its slide');
        if (!c.upload) {
          for (let i = 0; i < n; i++) {
            await dots.nth(i).click(); const a = await alt();
            if (i === 0) assert.doesNotMatch(a, /Detail crop|Another photo/);
            else if (c.crops.includes(i)) assert.match(a, /^Detail crop of the same photo:/);
            else assert.match(a, /^Another photo of the same item:/);
          }
          ok('labels: overview / separate photo / detail crop');
        }
        await dots.nth(0).click(); assert.equal(p.url(), url);
        if (!touch) {
        await next.click(); await prev.click(); await next.click();
        assert.equal(p.url(), url); assert.equal(await cur(), 1); ok('arrow/dot clicks do not navigate');
        await next.focus(); await p.keyboard.press('ArrowRight'); assert.equal(await cur(), 2 % n);
        await p.keyboard.press('ArrowLeft'); assert.equal(await cur(), 1);
        await p.keyboard.press('End'); assert.equal(await cur(), n - 1); await p.keyboard.press('Home'); assert.equal(await cur(), 0);
        assert.equal(p.url(), url); ok('keyboard arrows/Home/End');
        if (shots && !touch && c.key === 'new drone') { await dots.nth(2).click(); await card.screenshot({ path: path.join(shots, `card-drone-${width}-${colorScheme}.png`) }); }
        const bb = await next.boundingBox(); assert.ok(bb.width >= 40 && bb.height >= 40, 'tap size ' + JSON.stringify(bb)); ok('arrow tap size');
        }
        const dbb = await dots.nth(0).boundingBox(); assert.ok(dbb.width >= 40 && dbb.height >= 40, 'dot tap size'); ok('dot tap size');
        await dots.nth(1).click();
        await Promise.all([p.waitForURL(/\/listings\//), g.locator('a[aria-label^="View"]').click()]);
        assert.ok(p.url().includes('/listings/' + c.l.id)); ok('image anchor navigates to detail');
        const dg = p.getByRole('group', { name: `${title} photos` }); await dg.waitFor().catch(async (e) => { console.log(p.url(), (await p.locator('body').innerText()).slice(0, 500)); throw e; });
        const dd = dg.getByRole('button', { name: /^Show photo/ });
        assert.equal(await dd.count(), n); ok('detail has same slide count');
        if (touch) await dd.nth(n - 1).click(); else await dg.getByRole('button', { name: /^Previous photo/ }).click();
        assert.equal((await p.getByText(new RegExp(`^${n} / ${n}$`)).first().innerText()).trim(), `${n} / ${n}`); ok('detail wraps first -> last, counter');
        if (shots && c.key === 'rotary hammer') await p.screenshot({ path: path.join(shots, `detail-hammer-${width}-${colorScheme}${touch ? '-touch' : ''}.png`) });
        if (c.crops?.length && !c.upload) { await dd.nth(c.crops[0]).click(); await p.getByText(/detail crop of photo 1/).first().waitFor(); ok('detail caption marks crop'); }
        await p.goBack({ waitUntil: 'networkidle' }); await p.waitForSelector('.hd-card');
      }
      await p.goto(`${base}/listings/${artwork.id}`, { waitUntil: 'networkidle' });
      const illustrated = p.getByRole('group', { name: `${artwork.title} photos` });
      await illustrated.getByText('Original demo illustration', { exact: true }).waitFor();
      assert.match(await illustrated.locator('img').getAttribute('alt'), /original demo illustration, not the listed item/);
      assert.equal(await illustrated.getByRole('button').count(), 0);
      await illustrated.locator('img').evaluate((img) => img.decode());
      assert.equal(await illustrated.locator('img').evaluate((img) => img.naturalWidth), 800);
      ok('single original artwork is decoded, truthfully captioned and has no invented photo angles');
      if (shots) await illustrated.screenshot({ path: path.join(shots, `original-artwork-${width}-${colorScheme}.png`) });
      assert.deepEqual(errs, [], 'page errors'); ok('no page errors');
      await ctx.close();
    }
    assert.deepEqual(hits, [], 'unexpected mock API paths: ' + hits.join()); ok('no unexpected upstream calls');
    console.log(`gallery QA ok: ${passes} assertions`);
  } finally { await b?.close(); web.kill('SIGTERM'); api.close(); }
})().catch((e) => { console.error(e); process.exit(1); });
