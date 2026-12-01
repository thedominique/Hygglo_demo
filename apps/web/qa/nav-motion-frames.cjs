/* NAV06 frame-level navigation regression: samples every animation frame (monotonic performance.now) DURING a header
 * navigation, not only the final state. Read-only: every non-GET request is aborted, so it is safe against a live site.
 *   QA_BASE=http://127.0.0.1:4905 PLAYWRIGHT_MODULE=... CHROME_PATH=... QA_SHOTS=/tmp/nav-motion node apps/web/qa/nav-motion-frames.cjs
 * Checks per scenario (390/1280, normal and reduced motion, cold and cached, from scrolled About/Create/listing/account,
 * plus a repeat click on the current catalogue page):
 *  - one client navigation: no document request, window marker kept, focus stays on the clicked link;
 *  - the old page is not scrolled before the new route paints, and no frame lacks <main>;
 *  - header height is constant; the brand pill only grows (no shrink/grow flicker);
 *  - from the first frame of "/" the catalogue grid and heading never move (skeleton geometry = loaded geometry);
 *  - normal motion fades the incoming page in once for 200-250ms (opacity >= .45, back to 1); reduced motion never fades;
 *  - each catalogue/session API URL is requested at most once.
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright-core');
const base = (process.env.QA_BASE || 'http://127.0.0.1:4905').replace(/\/$/, '');
const shots = process.env.QA_SHOTS || '/tmp/nav-motion-frames';
const logo = '[data-site-header] a[aria-label^="Dominique"]';
fs.mkdirSync(shots, { recursive: true });

const sampler = () => {
  window.__marker = 1; window.__samples = []; const t0 = performance.now();
  const box = (el) => (el ? el.getBoundingClientRect() : null);
  const tick = () => {
    const header = document.querySelector('[data-site-header]'); const main = document.querySelector('main');
    const grid = document.querySelector('main .hd-grid'); const h1 = main?.querySelector('h1');
    window.__samples.push({ t: performance.now() - t0, path: location.pathname, y: scrollY, main: Boolean(main), header: box(header)?.height, logo: box(header?.querySelector('a[aria-label^="Dominique"]'))?.width,
      grid: grid ? Math.round(box(grid).top + scrollY) : null, h1: h1 ? Math.round(box(h1).top + scrollY) : null, opacity: main ? Number(getComputedStyle(main).opacity) : null,
      skeleton: Boolean(document.querySelector('main [data-catalogue-skeleton]')), summary: Boolean(document.querySelector('main .results-summary')), focus: document.activeElement?.getAttribute('aria-label') || document.activeElement?.tagName });
    if (performance.now() - t0 < 4000) requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
};

// Signed-in fixture without credentials or POSTs: the browser answers /auth/session and /my-listings itself after 800ms,
// so the catalogue's signed-in defaults stay pending well past arrival. Public catalogue GETs still reach the server.
const slowMs = 800;
const fixtureUser = { id: '00000000-0000-4000-8000-0000000000a6', name: 'QA Renter', email: 'qa-renter@example.test' };
const emptyPage = { items: [], total: 0, nextOffset: null, cities: [], nextAvailable: {}, ranking: { source: 'none', completedRentals: 0 } };
async function signedInFixture(context) {
  const slow = (body) => async (route) => { await new Promise((done) => setTimeout(done, slowMs)); await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) }); };
  await context.route('**/api/market/auth/session', slow({ user: fixtureUser }));
  await context.route('**/api/market/my-listings?*', slow(emptyPage));
}

async function scenario(browser, { width, motion, from, cached, signedIn = false, scroll = 1500 }) {
  const tag = `${width} ${motion} ${cached ? 'cached' : 'cold'}${signedIn ? ' signed-in-slow' : ''} ${from}`;
  const context = await browser.newContext({ viewport: { width, height: 844 }, reducedMotion: motion });
  await context.route('**/*', (route) => (route.request().method() === 'GET' ? route.continue() : route.abort()));
  if (signedIn) await signedInFixture(context);
  const page = await context.newPage(); page.setDefaultTimeout(15000);
  const errors = []; const requests = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('request', (r) => requests.push({ type: r.resourceType(), url: r.url(), at: Date.now() }));
  let start = from;
  if (from === 'listing') { await page.goto(base + '/'); start = await page.locator('main a[href^="/listings/"]').first().getAttribute('href'); }
  if (cached) { await page.goto(base + '/'); await page.waitForSelector('main .hd-grid'); await page.waitForTimeout(800); await page.evaluate((href) => { const a = document.createElement('a'); a.href = href; document.body.append(a); }, start); await page.locator(`body > a[href="${start}"]`).evaluate((a) => a.remove()); await page.evaluate(() => { window.__nav = 1; }); }
  if (cached && start.startsWith('/about')) await page.locator('[data-site-header] nav a[href="/about"]').first().click({ noWaitAfter: true }).catch(() => page.goto(base + start));
  else await page.goto(base + start);
  await page.waitForTimeout(1500);
  if (!start.startsWith(new URL(page.url()).pathname)) await page.goto(base + start);
  await page.evaluate((y) => { document.body.style.minHeight = `${y + 2000}px`; window.scrollTo({ top: y, behavior: 'instant' }); }, scroll);
  await page.waitForTimeout(500);
  const fromPath = new URL(page.url()).pathname; const fromSearch = new URL(page.url()).search;
  const cdp = await context.newCDPSession(page); const frames = [];
  cdp.on('Page.screencastFrame', (f) => { frames.push(f.data); cdp.send('Page.screencastFrameAck', { sessionId: f.sessionId }).catch(() => {}); });
  await cdp.send('Page.startScreencast', { format: 'jpeg', quality: 60 });
  await page.evaluate(sampler);
  await page.waitForTimeout(120);
  const clickedAt = Date.now();
  const box = await page.locator(logo).boundingBox();
  await page.mouse.click(box.x + 20, box.y + box.height / 2); // a real pointer click: no Playwright scroll-into-view
  await page.waitForTimeout(2200);
  await cdp.send('Page.stopScreencast');
  const samples = await page.evaluate(() => window.__samples);
  const state = await page.evaluate(() => ({ marker: window.__marker, path: location.pathname, search: location.search, y: scrollY }));
  const dir = `${shots}/${tag.replace(/[^\w]+/g, '-')}`; fs.mkdirSync(dir, { recursive: true });
  frames.forEach((data, i) => fs.writeFileSync(`${dir}/${String(i).padStart(3, '0')}.jpg`, Buffer.from(data, 'base64')));
  fs.writeFileSync(`${dir}/samples.json`, JSON.stringify(samples, null, 1));

  assert.equal(state.marker, 1, `${tag}: client navigation, not a document load`);
  assert.equal(requests.filter((r) => r.type === 'document' && r.at >= clickedAt).length, 0, `${tag}: no document request`);
  assert.equal(state.path, '/', `${tag}: arrives home`);
  assert.equal(state.y, 0, `${tag}: arrives at top`);
  assert.ok(samples.every((s) => s.main), `${tag}: no frame without <main>`);
  const headers = new Set(samples.map((s) => Math.round(s.header))); assert.equal(headers.size, 1, `${tag}: header height constant ${[...headers]}`);
  for (let i = 1; i < samples.length; i++) assert.ok(samples[i].logo >= samples[i - 1].logo - 0.5, `${tag}: brand pill never shrinks back at ${Math.round(samples[i].t)}ms`);
  const repeat = fromPath === '/';
  if (repeat) {
    assert.equal(state.search, fromSearch, `${tag}: repeat click keeps catalogue query`);
    assert.ok(samples.every((s) => s.opacity === 1), `${tag}: repeat click never fades`);
    const ys = new Set(samples.map((s) => Math.round(s.y))).size; assert.equal(ys > 3, motion === 'no-preference', `${tag}: same-page scroll smooth only without reduced motion (${ys} steps)`);
  } else {
    const swap = samples.findIndex((s) => s.path === '/');
    assert.ok(swap > 0, `${tag}: route change observed`);
    assert.ok(samples.slice(0, swap).every((s) => Math.abs(s.y - scroll) < 1 || s.y >= scroll - 1), `${tag}: old page not scrolled before the new route paints`);
    const after = samples.slice(swap);
    const grids = new Set(after.filter((s) => s.grid !== null).map((s) => s.grid)); const h1s = new Set(after.map((s) => s.h1));
    assert.ok(grids.size <= 1, `${tag}: catalogue grid never moves after arrival (${[...grids]})`);
    assert.equal(h1s.size, 1, `${tag}: heading never moves after arrival (${[...h1s]})`);
    if (signedIn) {
      const pending = after.filter((s) => s.skeleton);
      assert.ok(pending.length && pending.at(-1).t - after[0].t >= slowMs - 150, `${tag}: signed-in defaults stay pending ~${slowMs}ms (${pending.length ? Math.round(pending.at(-1).t - after[0].t) : 0}ms)`);
      assert.ok(after.at(-1).skeleton === false, `${tag}: cards replace the skeleton`);
    }
    assert.ok(after.every((s) => s.summary), `${tag}: count/sort summary row present in every frame after arrival`);
    const swapT = after[0].t; const faded = after.filter((s) => s.opacity < 0.999);
    if (motion === 'reduce') assert.equal(faded.length, 0, `${tag}: reduced motion never fades`);
    else {
      assert.ok(faded.length > 0, `${tag}: incoming page fades in`);
      assert.ok(faded.every((s) => s.opacity >= 0.44), `${tag}: never hidden below .45`);
      const last = faded[faded.length - 1].t - swapT; assert.ok(last <= 260, `${tag}: fade ends within 250ms (${Math.round(last)}ms)`);
      for (let i = 1; i < faded.length; i++) assert.ok(faded[i].opacity >= faded[i - 1].opacity - 0.01, `${tag}: fade never restarts (${faded[i - 1].opacity}->${faded[i].opacity})`);
    }
    assert.equal(after.at(-1).focus, 'Dominique Hygglo Demo home', `${tag}: keyboard focus stays on the brand link`);
  }
  const api = requests.filter((r) => r.at >= clickedAt && /\/api\/(market\/(listings|catalogue|search)\b(?!.*\/photos\/)|session)/.test(r.url) && r.type !== 'image').map((r) => r.url);
  const dupes = api.filter((u, i) => api.indexOf(u) !== i); assert.deepEqual(dupes, [], `${tag}: no duplicate API requests`);
  assert.deepEqual(errors, [], `${tag}: no page errors`);
  const firstHome = samples.find((s) => s.path === '/');
  console.log(`PASS ${tag} frames=${frames.length} samples=${samples.length} grid=${firstHome?.grid} skeletonFirst=${firstHome?.skeleton} fade=${samples.filter((s) => s.opacity < 0.999).length}f`);
  await context.close();
}

// The pending catalogue skeleton (server HTML before defaults resolve, and the first client frame when they resolve late)
// must start its grid where loaded cards do. Without JS the server's pending state stays on screen to be measured.
async function skeletonGeometry(browser, width) {
  const measure = async (javaScriptEnabled) => {
    const context = await browser.newContext({ viewport: { width, height: 844 }, javaScriptEnabled });
    await context.route('**/*', (route) => (route.request().method() === 'GET' ? route.continue() : route.abort()));
    const page = await context.newPage(); await page.goto(base + '/');
    if (javaScriptEnabled) await page.waitForFunction(() => document.querySelector('main .hd-grid article'));
    const r = await page.evaluate(() => ({ skeleton: Boolean(document.querySelector('main [data-catalogue-skeleton]')), grid: Math.round([...document.querySelectorAll('main .hd-grid')].find((g) => g.closest('[data-catalogue-skeleton]') || g.querySelector('article')).getBoundingClientRect().top), h1: Math.round(document.querySelector('main h1').getBoundingClientRect().top) }));
    await page.screenshot({ path: `${shots}/${width}-${javaScriptEnabled ? 'loaded' : 'pending-skeleton'}.png` });
    await context.close(); return r;
  };
  const pending = await measure(false); const loaded = await measure(true);
  assert.equal(pending.skeleton, true, `${width}: server HTML shows the pending skeleton`);
  assert.ok(Math.abs(pending.grid - loaded.grid) <= 2, `${width}: pending skeleton grid ${pending.grid} = loaded grid ${loaded.grid}`);
  assert.equal(pending.h1, loaded.h1, `${width}: heading stable`);
  console.log(`PASS skeleton geometry ${width} grid=${pending.grid}/${loaded.grid}`);
}

(async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  const only = process.env.QA_ONLY ? new RegExp(process.env.QA_ONLY) : null;
  let failed = 0;
  for (const width of [390, 1280]) { try { await skeletonGeometry(browser, width); } catch (e) { failed++; console.error('FAIL skeleton geometry', width, e.message); } }
  for (const width of [390, 1280]) for (const motion of ['no-preference', 'reduce']) for (const [from, cached, signedIn] of [['/about', false, false], ['/about', true, false], ['/about', false, true], ['/create', false, false], ['/account', false, false], ['listing', false, false], ['/?q=bike', false, false]]) {
    const tag = `${width} ${motion} ${cached ? 'cached' : 'cold'}${signedIn ? ' signed-in-slow' : ''} ${from}`;
    if (only && !only.test(tag)) continue;
    try { await scenario(browser, { width, motion, from, cached, signedIn, scroll: from === '/?q=bike' ? 600 : 1500 }); } catch (e) { failed++; console.error('FAIL', tag, e.message); }
  }
  await browser.close();
  if (failed) { console.error(`${failed} scenario(s) failed`); process.exit(1); }
})().catch((e) => { console.error(e); process.exit(1); });
