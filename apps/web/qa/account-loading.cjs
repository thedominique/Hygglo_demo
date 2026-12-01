/* Isolated /account loading QA (fixtures only; no payments/DB). Start a local Next app, then:
 * QA_BASE=http://127.0.0.1:4810 PLAYWRIGHT_MODULE=... CHROME_PATH=... node apps/web/qa/account-loading.cjs
 * Checks widths 390/1280, light/dark, normal/reduced motion: signed out, delayed loading (skeleton shows no
 * identity/balance/status and the main keeps its final width), success, error persistence. */
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright-core');
const assert = require('node:assert/strict');
const base = process.env.QA_BASE || 'http://127.0.0.1:4810';
assert(['127.0.0.1', 'localhost'].includes(new URL(base).hostname));
const anna = { id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', name: 'Anna Lind', email: 'anna@demo.example' };
const json = (route, data, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(data) });
// The app has no theme switcher; the test applies data-theme after the document is parsed (after goto/domcontentloaded,
// before any held fixture response is released) so it never differs from the server HTML during hydration.
const setTheme = (page, theme) => page.evaluate(t => { document.documentElement.dataset.theme = t; }, theme);
/** Collects hydration warnings/errors from the console and page errors. */
const watchHydration = (page) => { const hits = []; const rx = /hydrat|did not match|server rendered/i;
  page.on('console', m => { if (rx.test(m.text())) hits.push(`${m.type()}: ${m.text().slice(0, 200)}`); });
  page.on('pageerror', e => { if (rx.test(String(e))) hits.push(`pageerror: ${String(e).slice(0, 200)}`); });
  return hits; };
const REAL = { light: { bg: 'rgb(242, 242, 242)', ink: 'rgb(10, 10, 10)' }, dark: { bg: 'rgb(10, 10, 10)', ink: 'rgb(255, 255, 255)' } };
/** Asserts the theme is really applied: attribute, --bg/--ink tokens and the painted body colours. */
const assertTheme = async (page, theme, tag) => {
  const r = await page.evaluate(() => { const cs = getComputedStyle(document.documentElement), b = getComputedStyle(document.body);
    const probe = document.createElement('i'); document.body.append(probe);
    const tok = (n) => { probe.style.color = `var(${n})`; return getComputedStyle(probe).color; }; const bg = tok('--bg'), ink = tok('--ink'); probe.remove();
    return { attr: document.documentElement.dataset.theme, bg, ink, bodyBg: b.backgroundColor, bodyInk: b.color, scheme: cs.colorScheme }; });
  assert.equal(r.attr, theme, `${tag}: data-theme attribute ${r.attr}`);
  assert.equal(r.bg, REAL[theme].bg, `${tag}: --bg ${r.bg}`); assert.equal(r.ink, REAL[theme].ink, `${tag}: --ink ${r.ink}`);
  assert.equal(r.bodyBg, REAL[theme].bg, `${tag}: body background ${r.bodyBg}`); assert.equal(r.bodyInk, REAL[theme].ink, `${tag}: body colour ${r.bodyInk}`);
};
const CITY_FIXTURE = { manualCity: null, deviceCity: null, city: null, source: 'none', confidence: 'none', evidenceCount: 0, mismatch: false, cities: ['Stockholm', 'Göteborg'] };
const wait = (ms) => new Promise(r => setTimeout(r, ms));
(async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH, args: ['--no-sandbox'] });
  for (const width of [390, 1280]) for (const theme of ['light', 'dark']) for (const motion of ['no-preference', 'reduce']) {
    for (const mode of ['signedout', 'success', 'error']) {
      const tag = `${width}/${theme}/${motion}/${mode}`;
      const ctx = await browser.newContext({ viewport: { width, height: 800 }, colorScheme: theme, reducedMotion: motion });
      await ctx.route('**/api/**', async route => {
        const u = new URL(route.request().url());
        if (!u.pathname.startsWith('/api/market/')) return route.request().method() === 'GET' ? route.continue() : json(route, {}, 501);
        const ep = u.pathname.slice(11);
        if (ep === '/auth/session') { await wait(1200); return json(route, { user: mode === 'signedout' ? null : anna }); }
        if (ep === '/bookings') { await wait(1200); return mode === 'error' ? json(route, { error: { code: 'unavailable', message: 'Fixture failure' } }, 503) : json(route, { items: [] }); }
        if (ep === '/wallet') { await wait(1500); return json(route, { balanceOre: 12300, entries: [], payouts: [], payoutAvailable: true, maxPayoutOre: 100000 }); }
        if (ep === '/notifications') return json(route, { items: [] });
        if (ep === '/my-listings') return json(route, { items: [], total: 0, limit: 5, offset: 0, nextOffset: null });
        return json(route, { items: [] });
      });
      const page = await ctx.newPage();
    const hydration = watchHydration(page);
      await page.goto(base + '/account', { waitUntil: 'domcontentloaded' });
    await setTheme(page, theme);
      const sk = page.locator('[data-account-skeleton]');
      await sk.first().waitFor({ timeout: 8000 });
      await assertTheme(page, theme, tag + ' loading');
      const main = page.locator('#main-content');
      const early = await main.innerText();
      assert.doesNotMatch(early, /Anna|123|kr|SEK|Confirmed|Paid|Approve/i, `${tag}: skeleton must not fabricate identity/money/status`);
      const widthLoading = (await main.boundingBox()).width;
      assert.equal(await page.locator('#main-content').getAttribute('class').then(c => !!c), true);
      const anim = await page.locator('[data-account-skeleton] > div').first().evaluate(e => getComputedStyle(e).animationName);
      assert.equal(anim === 'none', motion === 'reduce', `${tag}: pulse ${anim}`);
      if (mode === 'signedout') {
        await page.getByRole('link', { name: 'Sign in' }).waitFor({ timeout: 8000 });
      } else {
        await page.locator('#account-overview').waitFor({ timeout: 8000 });
        if (mode === 'success') await page.waitForSelector('[data-account-skeleton]', { state: 'detached', timeout: 8000 });
        const widthLoaded = (await main.boundingBox()).width;
        if (width === 1280) assert.equal(Math.round(widthLoading), Math.round(widthLoaded), `${tag}: width jump ${widthLoading} -> ${widthLoaded}`);
        if (mode === 'error') { await page.getByRole('alert').first().waitFor(); await wait(1500); assert(await page.getByRole('alert').count(), `${tag}: error persists`); }
        const sx = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
        assert(sx <= 0, `${tag}: horizontal overflow`);
      }
      await assertTheme(page, theme, tag + ' settled');
      if (process.env.QA_OUTPUT && mode === 'success') await page.screenshot({ path: `${process.env.QA_OUTPUT}/account-${width}-${theme}-${motion}.png` });
      assert.deepEqual(hydration, [], `${tag}: hydration warnings`);
      await ctx.close();
      console.log('ok', tag, 'hydrationWarnings', hydration.length);
    }
  }
  await browser.close();
})().catch(e => { console.error(e); process.exit(1); });
