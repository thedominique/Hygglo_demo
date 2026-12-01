/* Account-switch QA (fixtures only; no payments/DB). Anna's session/bookings/wallet/listings are HELD, anna logs out and
 * erik signs in through the UI, then anna's old responses are released. Nothing of anna (name, titles, money, actions) may
 * ever appear in erik's view. Erik's first bookings read fails (error stays visible), Try again succeeds.
 * QA_BASE=http://127.0.0.1:4811 PLAYWRIGHT_MODULE=... CHROME_PATH=... node apps/web/qa/account-switch.cjs  (QA_OUTPUT for screenshots) */
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright-core');
const assert = require('node:assert/strict');
const base = process.env.QA_BASE || 'http://127.0.0.1:4811';
assert(['127.0.0.1', 'localhost'].includes(new URL(base).hostname));
const U = {
  anna: { id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', name: 'Anna Lind', email: 'anna@demo.example' },
  erik: { id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', name: 'Erik Berg', email: 'erik@demo.example' },
};
const json = (route, data, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(data) }).catch(() => {});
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
const OLD = /Anna|ANNA-SECRET|123,00|123 kr|Approve|Decline/;
(async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH, args: ['--no-sandbox'] });
  for (const theme of ['light', 'dark']) for (const motion of ['no-preference', 'reduce']) {
    const tag = `1280/${theme}/${motion}`;
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, colorScheme: theme, reducedMotion: motion });
    let current = U.anna, release, held = new Promise(r => (release = r)), erikBookingFails = true, annaHeld = 0;
    await ctx.route('**/api/**', async route => {
      const req = route.request(), u = new URL(req.url());
      if (!u.pathname.startsWith('/api/market/')) return req.method() === 'GET' ? route.continue() : json(route, {}, 501);
      const ep = u.pathname.slice(11), who = current;
      if (ep === '/auth/logout') { current = null; return json(route, { ok: true }); }
      if (ep === '/auth/login') { current = U.erik; return json(route, { user: U.erik }); }
      if (ep === '/profile-location') return json(route, CITY_FIXTURE);
      if (ep === '/auth/session') return json(route, { user: current });
      if (who === U.anna && ['/bookings', '/wallet', '/notifications', '/my-listings'].includes(ep) && req.method() === 'GET') {
        annaHeld++; await held;
        if (ep === '/bookings') return json(route, { items: [] });
        if (ep === '/wallet') return json(route, { balanceOre: 12300, entries: [], payouts: [], payoutAvailable: true, maxPayoutOre: 100000 });
        if (ep === '/my-listings') return json(route, { items: [{ id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd', title: 'ANNA-SECRET drill' }], total: 1, limit: 5, offset: 0, nextOffset: null });
        return json(route, { items: [] });
      }
      if (ep === '/bookings') { await wait(400); if (erikBookingFails) return json(route, { error: { code: 'unavailable', message: 'Fixture failure' } }, 503); return json(route, { items: [] }); }
      if (ep === '/wallet') return json(route, { balanceOre: 4500, entries: [], payouts: [], payoutAvailable: true, maxPayoutOre: 100000 });
      if (ep === '/my-listings') return json(route, { items: [], total: 0, limit: 5, offset: 0, nextOffset: null });
      return json(route, { items: [] });
    });
    const page = await ctx.newPage();
    const hydration = watchHydration(page);
    await page.goto(base + '/account', { waitUntil: 'domcontentloaded' });
    await setTheme(page, theme);
    // Anna is signed in (session answered) but her data is held: skeleton only.
    await page.locator('[data-account-skeleton]').first().waitFor({ timeout: 10000 });
    await assertTheme(page, theme, tag + ' loading');
    await page.waitForFunction(() => document.querySelector('[aria-label^="Account menu for"]'), null, { timeout: 10000 });
    assert(annaHeld > 0, `${tag}: anna's requests are in flight`);
    assert.doesNotMatch(await page.locator('#account-overview').innerText(), OLD, `${tag}: overview skeleton shows no data`);
    // Switch identity through the real UI while anna's requests are still pending.
    await page.locator('summary[aria-label^="Account menu for"]').click();
    await page.getByRole('button', { name: 'Log out' }).click();
    await page.getByRole('link', { name: 'Sign in' }).first().click();
    await page.locator('input[name=email]').fill(U.erik.email);
    await page.locator('input[name=password]').fill('demo-password');
    // Watch erik's view for any flash of anna's values, before and after anna's responses resolve.
    await page.evaluate((re) => {
      window.__flash = [];
      const rx = new RegExp(re);
      const scan = () => { const m = document.querySelector('#main-content'); if (m && location.pathname === '/account' && rx.test(m.innerText)) window.__flash.push(m.innerText.slice(0, 200)); };
      new MutationObserver(scan).observe(document.body, { subtree: true, childList: true, characterData: true });
    }, OLD.source);
    await page.locator('button[type=submit]').click();
    await page.waitForURL('**/account', { timeout: 10000 });
    // A full document load after sign-in would drop the test-applied theme; re-apply it (still before anna's release).
    const reapplied = await page.evaluate(t => document.documentElement.dataset.theme !== t, theme);
    if (reapplied) { await page.waitForLoadState('domcontentloaded'); await setTheme(page, theme); }
    const overview = page.locator('#account-overview');
    await overview.waitFor({ timeout: 10000 });
    const skeletonH = async () => (await page.locator('[data-account-skeleton]').first().boundingBox())?.height ?? null;
    // Release anna's stale responses now, while erik's view is loading / failed.
    release(); await wait(800);
    // Erik's first bookings read failed: the error stays visible and persistent.
    await page.getByRole('alert').first().waitFor({ timeout: 10000 });
    await wait(1200);
    assert(await page.getByRole('alert').count(), `${tag}: error persists`);
    const errCard = await overview.boundingBox();
    assert(errCard.height >= 180, `${tag}: error state keeps reserved space (${errCard.height})`);
    if (process.env.QA_OUTPUT) await page.screenshot({ path: `${process.env.QA_OUTPUT}/switch-error-${theme}-${motion}.png` });
    erikBookingFails = false;
    await page.getByRole('button', { name: 'Try again' }).click();
    await page.waitForSelector('[data-account-skeleton]', { state: 'detached', timeout: 10000 }).catch(() => {});
    await page.locator('#account-overview [data-account-priority]').waitFor({ timeout: 10000 });
    await wait(500);
    const txt = await page.locator('#main-content').innerText();
    assert.doesNotMatch(txt, OLD, `${tag}: no anna value or action in erik's view`);
    assert.match(await page.locator('[aria-label^="Account menu for"]').first().getAttribute('aria-label'), /Erik/);
    assert.deepEqual(await page.evaluate(() => window.__flash), [], `${tag}: no flash of anna data`);
    const anim = await page.locator('#account-overview > *').first().evaluate(e => getComputedStyle(e).animationName);
    if (motion === 'reduce') assert.equal(anim, 'none', `${tag}: reveal animation off`);
    await assertTheme(page, theme, tag + ' loaded');
    if (process.env.QA_OUTPUT) await page.screenshot({ path: `${process.env.QA_OUTPUT}/switch-loaded-${theme}-${motion}.png` });
    assert.deepEqual(hydration, [], `${tag}: hydration warnings`);
    console.log('ok', tag, 'errorCardH', Math.round(errCard.height), 'themeReapplied', reapplied, 'hydrationWarnings', hydration.length);
    await ctx.close();
  }
  await browser.close();
})().catch(e => { console.error(e); process.exit(1); });
