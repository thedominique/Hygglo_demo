/* Production verification: signed-in users never see their own listings in the catalogue (first paint included).
 * Only writes: demo auth login/logout for the two fictional demo accounts. Reads public listings from the public API.
 * QA_BASE must be https://dominique-hygglo-demo.fly.dev or a localhost URL.
 * PLAYWRIGHT_MODULE=/private/tmp/dominique-qa.oA3SuV/node_modules/playwright-core CHROME_PATH=... QA_BASE=... node apps/web/qa/catalogue-own-live.cjs
 * Optional: QA_API (default https://dominique-hygglo-demo-api.fly.dev). Uses 2 logins total. Never prints cookies or tokens. */
const assert = require('node:assert/strict');
const BASE = (process.env.QA_BASE || '').replace(/\/$/, '');
const API = (process.env.QA_API || 'https://dominique-hygglo-demo-api.fly.dev').replace(/\/$/, '');
const allowed = BASE === 'https://dominique-hygglo-demo.fly.dev' || /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(BASE);
if (!allowed) { console.error('QA_BASE must be https://dominique-hygglo-demo.fly.dev or http://localhost[:port]'); process.exit(2); }
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright-core');
const ACCOUNTS = {
  anna: { email: 'anna@demo.example', password: 'Demo-Anna-2026!' },
  erik: { email: 'erik@demo.example', password: 'Demo-Erik-2026!' },
};
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ok = (m) => console.log(`ok - ${m}`);
const hrefRe = (id) => `a[href*="/listings/${id}"]`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function publicListings() {
  const res = await fetch(`${API}/v1/listings`);
  assert.equal(res.status, 200, 'public listings 200');
  const body = await res.json();
  assert.ok(Array.isArray(body.items) && body.items.length > 0, 'public listings non-empty');
  assert.equal(body.items.length, body.total, 'public listings complete (not paginated)');
  for (const l of body.items) {
    assert.match(l.id, UUID); assert.equal(typeof l.title, 'string');
    if (l.owner) { assert.match(l.owner.id, UUID); assert.equal(typeof l.owner.name, 'string'); }
  }
  return body.items;
}

async function login(browser, who) {
  const ctx = await browser.newContext({ baseURL: BASE });
  const res = await ctx.request.post('/api/market/auth/login', { headers: { Origin: BASE, 'Content-Type': 'application/json' }, data: ACCOUNTS[who] });
  assert.equal(res.status(), 200, `${who} login status`);
  const sess = await ctx.request.get('/api/market/auth/session');
  assert.equal(sess.status(), 200);
  const { user } = await sess.json();
  assert.ok(user && UUID.test(user.id), `${who} session user id is a UUID`);
  assert.equal(user.email === undefined || user.email === ACCOUNTS[who].email, true);
  const state = await ctx.storageState();
  return { ctx, state, id: user.id };
}
async function logout(s) {
  const res = await s.ctx.request.post('/api/market/auth/logout', { headers: { Origin: BASE, 'Content-Type': 'application/json' }, data: {} });
  assert.equal(res.status(), 200, 'logout status');
}

async function main() {
  const listings = await publicListings();
  const sessions = {};
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH, headless: true });
  let failure;
  try {
    sessions.anna = await login(browser, 'anna');
    await sleep(16000);
    sessions.erik = await login(browser, 'erik');
    for (const [who, s] of Object.entries(sessions)) {
      s.own = listings.filter((l) => l.owner && l.owner.id === s.id);
      s.others = listings.filter((l) => !(l.owner && l.owner.id === s.id));
      assert.ok(s.own.length > 0, `${who} owns at least one public listing (schema owner.id)`);
      assert.ok(s.others.length > 0);
    }
    ok(`owner ids resolved: anna owns ${sessions.anna.own.length}, erik owns ${sessions.erik.own.length}, ${listings.length} public`);

    // SSR first paint with the same session cookie: markup (scripts stripped) has no own links.
    for (const [who, s] of Object.entries(sessions)) {
      const html = await (await s.ctx.request.get('/')).text();
      const markup = html.replace(/<script[\s\S]*?<\/script>/g, '');
      for (const l of s.own) assert.equal(markup.includes(`/listings/${l.id}`), false, `${who} SSR markup has own link`);
    }
    const anonHtml = await (await fetch(BASE + '/')).text();
    for (const l of listings.slice(0, 3)) assert.ok(anonHtml.includes(l.id) || anonHtml.includes(l.title.replace(/&/g, '&amp;')), 'anonymous SSR shows public listings');
    ok('SSR markup with session cookie excludes own listing links; anonymous SSR includes public ones');

    const cardState = (page) => page.evaluate(() => ({
      hrefs: [...document.querySelectorAll('.hd-grid .hd-card .hd-card__title a[href*="/listings/"]')].filter((a) => a.offsetParent !== null).map((a) => a.getAttribute('href')),
    }));
    async function open(width, storageState, ownIds) {
      const ctx = await browser.newContext({ baseURL: BASE, storageState, viewport: { width, height: 900 }, isMobile: width < 640, hasTouch: width < 1024, reducedMotion: 'reduce' });
      const page = await ctx.newPage(); page.setDefaultTimeout(20000);
      const errors = [];
      page.on('pageerror', (e) => errors.push(e.message));
      page.on('console', (m) => { if (m.type() === 'error' && /hydration|did not match|Minified React error/i.test(m.text())) errors.push(m.text()); });
      await ctx.route('**/*', (route) => {
        const r = route.request(), path = new URL(r.url()).pathname;
        if (r.method() === 'GET' || r.method() === 'HEAD' || /^\/api\/market\/auth\/(login|logout)$/.test(path)) return route.continue();
        errors.push(`blocked browser write ${r.method()} ${path}`); return route.abort('blockedbyclient');
      });
      await page.addInitScript((ids) => {
        window.__ownSeen = [];
        const scan = () => { for (const id of ids) if (document.querySelector(`a[href*="/listings/${id}"]`) && !window.__ownSeen.includes(id)) window.__ownSeen.push(id); };
        new MutationObserver(scan).observe(document, { childList: true, subtree: true, attributes: true });
      }, ownIds);
      return { ctx, page, errors };
    }
    const check = async (page, s, label) => {
      await page.locator('.hd-grid:visible .hd-card').first().waitFor();
      const { hrefs } = await cardState(page);
      for (const l of s.own) assert.equal(hrefs.some((h) => h.includes(l.id)), false, `${label}: own card present`);
      assert.deepEqual([...new Set(hrefs.map((h) => h.split('/listings/')[1]))].sort(), s.others.map((l) => l.id).sort(), `${label}: cards equal public non-owned`);
      assert.equal(hrefs.length, s.others.length, `${label}: count`);
      assert.equal(Number(await page.locator('.results-summary strong').first().innerText()), s.others.length, `${label}: results-summary count`);
      assert.deepEqual(await page.evaluate(() => window.__ownSeen), [], `${label}: own link ever in DOM`);
    };

    for (const width of [1280, 390]) {
      const s = sessions.anna, ids = s.own.map((l) => l.id);
      // Delayed session: route reads the real response, then releases after a hold.
      let { ctx, page, errors } = await open(width, s.state, ids);
      let held = false;
      await ctx.route('**/api/market/auth/session', async (route) => {
        if (route.request().method() !== 'GET') return route.fallback();
        const response = await route.fetch(); held = true; await sleep(2500); await route.fulfill({ response });
      });
      await page.goto('/');
      await page.waitForFunction(() => document.querySelector('[data-session-pending]') || document.querySelector('.hd-grid .hd-card'));
      assert.deepEqual(await page.evaluate(() => window.__ownSeen), [], `${width}: own link during delayed session`);
      await check(page, s, `${width} delayed first load`);
      assert.deepEqual(errors, [], `${width}: hydration/page errors`);
      ok(`${width}: delayed session never shows own cards; cards equal public non-owned (${s.others.length})`);
      await ctx.close();

      // Plain load, reload, account correctness.
      ({ ctx, page, errors } = await open(width, s.state, ids));
      await page.goto('/'); await check(page, s, `${width} load`);
      await page.reload(); await check(page, s, `${width} reload`);
      const me = await page.evaluate(async () => (await (await fetch('/api/market/auth/session')).json()).user.id);
      assert.equal(me, s.id, 'current account');
      assert.deepEqual(errors, [], `${width}: errors`);
      ok(`${width}: reload and current account correct`);

      // Unique own title search: no own card, even with empty recommendations.
      const target = s.own.find((l) => l.title.length <= 100) ;
      await page.goto(`/?q=${encodeURIComponent(target.title.slice(0, 100))}`);
      await page.waitForLoadState('networkidle');
      await sleep(1000);
      assert.equal(await page.locator(`${hrefRe(target.id)}`).count(), 0, `${width}: own item in search`);
      assert.deepEqual(await page.evaluate(() => window.__ownSeen), [], `${width}: own link in search`);
      assert.deepEqual(errors, []);
      ok(`${width}: searching own title shows no own card`);
      await ctx.close();
    }

    // Erik at 1280: his own hidden, Anna's shown.
    {
      const s = sessions.erik;
      const { ctx, page, errors } = await open(1280, s.state, s.own.map((l) => l.id));
      await page.goto('/'); await check(page, s, 'erik 1280');
      assert.deepEqual(errors, []);
      ok('erik: own hidden, account switch correct');
      await ctx.close();
    }
    // Logged out: all public listings.
    for (const width of [1280, 390]) {
      const ctx = await browser.newContext({ baseURL: BASE, viewport: { width, height: 900 }, isMobile: width < 640, hasTouch: width < 1024, reducedMotion: 'reduce' });
      const page = await ctx.newPage(); page.setDefaultTimeout(20000);
      const errors = []; page.on('pageerror', (e) => errors.push(e.message));
      page.on('console', (m) => { if (m.type() === 'error' && /hydration|did not match|Minified React error/i.test(m.text())) errors.push(m.text()); });
      await page.goto('/'); await page.locator('.hd-grid:visible .hd-card').first().waitFor();
      const { hrefs } = await cardState(page);
      assert.deepEqual([...new Set(hrefs.map((h) => h.split('/listings/')[1]))].sort(), listings.map((l) => l.id).sort(), 'logged-out shows all public');
      assert.deepEqual(errors, []);
      await ctx.close();
    }
    ok('logged-out context shows all public listings at 1280 and 390');
  } catch (e) { failure = e; }
  finally {
    for (const [who, s] of Object.entries(sessions)) {
      try { await logout(s); ok(`${who} logout 200`); } catch (e) { failure = failure || e; console.error(`${who} logout failed: ${e.message}`); }
      await s.ctx.close().catch(() => {});
    }
    await browser.close();
  }
  if (failure) { console.error('FAIL', failure.message); process.exit(1); }
  console.log('PASS');
}
main().catch((e) => { console.error('FAIL', e.message); process.exit(1); });
