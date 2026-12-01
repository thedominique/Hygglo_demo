/* Guided tour browser QA against deterministic local fixtures. No live API, no shared data, no session writes.
 * The script starts its own fixture API (QA_FIXTURE_API_PORT, default 5461); start the web app pointed at it first:
 *   API_BASE_URL=http://127.0.0.1:5461 npx next start -H 127.0.0.1 -p 5460   (in apps/web, after a build)
 *   QA_BASE=http://127.0.0.1:5460 PLAYWRIGHT_MODULE=... CHROME_PATH=... node apps/web/qa/demo-tour.cjs
 * Browser /api/market requests are fulfilled from fixtures (fictional Erik session); every other non-GET is blocked.
 * Waits are explicit element/state waits with bounded timeouts, never networkidle. QA_SHOTS=<dir> saves screenshots. */
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const base = process.env.QA_BASE || 'http://127.0.0.1:5460';
if (!['127.0.0.1', 'localhost'].includes(new URL(base).hostname)) { console.error('demo-tour QA runs only against a local app backed by its fixture API'); process.exit(2); }
const FIXTURE_PORT = Number(process.env.QA_FIXTURE_API_PORT || 5461);
const SHOTS = process.env.QA_SHOTS || '';
if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
const shot = async (p, name) => { if (SHOTS) await p.screenshot({ path: path.join(SHOTS, `${name}.png`) }).catch(() => {}); };
const KEY = 'demo-tour:v1';
const STEPS = 14;
let fails = 0;
const ok = (c, m) => { if (!c) { fails++; console.log('FAIL', m); } else console.log('ok  ', m); };
const card = (p) => p.locator('section[aria-labelledby="demo-tour-title"]');
const title = async (p) => (await card(p).locator('h2').textContent());
const LOAD = { waitUntil: 'domcontentloaded' };
/** Streamed Suspense content arrives in hidden <div id="S:n"> holders that React swaps in (throttled); wait for that
    instead of networkidle, which never settles on pages that poll. */
const settled = (p) => p.waitForFunction(() => document.readyState !== 'loading' && !document.querySelector('div[hidden][id^="S:"]'), null, { timeout: 10000 });

// ---- fixtures (fictional) ----
const ERIK = { id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', name: 'Erik Berg', email: 'erik@demo.example' };
const OWNER = { id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', name: 'Anna Lind' };
const LISTINGS = Array.from({ length: 6 }, (_, i) => ({ id: `dddddddd-dddd-4ddd-8ddd-${String(i + 1).padStart(12, '0')}`, title: `Fixture drill ${i + 1}`, description: 'Fictional demo listing for tour QA.', category: 'tools', city: 'Stockholm', dailyPriceSek: 100 + i, createdAt: '2026-11-01T12:00:00.000Z', hasPhoto: true, photoCount: 3, owner: OWNER }));
const CATEGORIES = { items: [{ slug: 'tools', name: 'Tools' }, { slug: 'garden', name: 'Garden' }] };
const json = (res, status, data) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(data)); };
function startFixtureApi() {
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://fixture');
    if (req.method !== 'GET' && req.method !== 'HEAD') return json(res, 501, { error: { code: 'qa_blocked', message: 'Fixture API is read-only' } });
    if (url.pathname === '/v1/categories') return json(res, 200, CATEGORIES);
    if (url.pathname === '/v1/catalogue') return json(res, 200, { items: LISTINGS, total: LISTINGS.length, nextOffset: null, cities: ['Stockholm'], nextAvailable: {}, ranking: { source: 'none', completedRentals: 0 } });
    if (url.pathname === '/v1/listings') return json(res, 200, { items: LISTINGS, total: LISTINGS.length });
    const one = url.pathname.match(/^\/v1\/listings\/([^/]+)$/);
    if (one) { const l = LISTINGS.find(x => x.id === one[1]); return l ? json(res, 200, l) : json(res, 404, { error: { code: 'not_found', message: 'Not found' } }); }
    return json(res, 404, { error: { code: 'not_found', message: 'No fixture' } });
  });
  return new Promise((resolve, reject) => { server.once('error', reject); server.listen(FIXTURE_PORT, '127.0.0.1', () => resolve(server)); });
}
// Browser-side market proxy fixtures. `user` null = guest.
async function marketFixtures(c, user) {
  const fulfill = (route, data, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(data) });
  await c.route('**/api/**', route => {
    const req = route.request(), url = new URL(req.url()), method = req.method();
    if (!url.pathname.startsWith('/api/market/')) return ['GET', 'HEAD'].includes(method) ? route.continue() : fulfill(route, { error: { code: 'qa_blocked', message: 'Blocked' } }, 501);
    const ep = url.pathname.slice('/api/market'.length);
    if (/\/photos\/\d+$/.test(ep)) return route.fulfill({ status: 200, contentType: 'image/gif', body: Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64') });
    if (method !== 'GET') return fulfill(route, { error: { code: 'qa_blocked', message: 'Fixture mutation blocked' } }, 501);
    const avail = ep.match(/^\/listings\/([^/]+)\/availability$/);
    if (avail) return fulfill(route, { listingId: avail[1], owner: OWNER, blocked: [], today: '2026-11-29', maxDate: '2027-05-29', checkoutAvailable: true, checkoutMaxTotalSek: 50000 });
    if (ep === '/auth/session') return fulfill(route, { user });
    if (!user) return fulfill(route, { error: { code: 'unauthorized', message: 'Sign in' } }, 401);
    if (ep === '/wallet') return fulfill(route, { balanceOre: 0, entries: [], payouts: [], payoutAvailable: true, maxPayoutOre: 100000 });
    if (ep === '/profile-location') return fulfill(route, { manualCity: null, deviceCity: null, city: null, source: 'none', confidence: 'none', evidenceCount: 0, mismatch: false, cities: ['Stockholm', 'Malmö'] });
    if (ep === '/my-listings') return fulfill(route, { items: [], total: 0, nextOffset: null, cities: [], nextAvailable: {}, ranking: { source: 'none', completedRentals: 0 } });
    if (process.env.QA_DEBUG) console.log('fixture default', ep);
    return fulfill(route, { items: [] });
  });
}
async function ctx(browser, width, extra = {}, user = null) {
  const c = await browser.newContext({ viewport: { width, height: 900 }, isMobile: width < 640, hasTouch: width < 1024, reducedMotion: 'reduce', serviceWorkers: 'block', ...extra });
  await marketFixtures(c, user);
  return c;
}
/** Open the guide the only way a visitor can: the nav menu item (desktop dropdown or mobile sheet). */
async function openFromMenu(p, label) {
  const wide = (p.viewportSize()?.width || 0) >= 1024;
  let item;
  if (wide) {
    const trigger = p.locator('[data-tour-menu-trigger]:visible').first();
    await trigger.click();
    item = p.locator('details[open] [data-tour-menu-item]');
  } else {
    await p.getByRole('button', { name: /^Menu/ }).click();
    item = p.locator('dialog[open] [data-tour-menu-item]');
  }
  await item.waitFor({ state: 'visible' });
  const text = (await item.innerText()).trim();
  if (label) ok(label instanceof RegExp ? label.test(text) : text === label, `menu item reads "${text}"`);
  await item.click();
  await card(p).waitFor();
}
async function fixtureApi() {
  try { return await startFixtureApi(); } catch (e) {
    if (e.code !== 'EADDRINUSE') throw e;
    const body = await fetch(`http://127.0.0.1:${FIXTURE_PORT}/v1/categories`).then(r => r.json()).catch(() => null);
    if (JSON.stringify(body) !== JSON.stringify(CATEGORIES)) { console.error(`port ${FIXTURE_PORT} is busy with something that is not this fixture API`); process.exit(2); }
    return null; // a long-lived copy (--serve-fixture-api) is already serving
  }
}
if (process.argv.includes('--serve-fixture-api')) {
  startFixtureApi().then(() => console.log(`demo-tour fixture API on http://127.0.0.1:${FIXTURE_PORT}`));
} else (async () => {
  const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright-core');
  const api = await fixtureApi();
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH, headless: true });
  try {
    // Real rendered targets backed by fixtures, not the generic missing-target fallback.
    const live = await ctx(browser, 1280, {}, ERIK);
    const lp = await live.newPage(); lp.setDefaultTimeout(10000);
    console.log('-- fixture targets with fictional Erik session');
    const showStep = async (route, step, selector) => {
      await lp.goto(base + route, LOAD);
      await lp.evaluate(({ key, step }) => localStorage.setItem(key, JSON.stringify({ v: 1, status: 'active', step, inviteDismissed: true })), { key: KEY, step });
      await lp.reload(LOAD); await settled(lp);
      await lp.locator('[data-tour-menu-trigger], header button[aria-haspopup="dialog"]').first().waitFor({ state: 'attached' });
      await lp.waitForTimeout(150);
      ok(!(await card(lp).count()), `step ${step + 1}: stored active progress does not pop up on load`);
      await openFromMenu(lp, `Resume test steps · ${step + 1}/${STEPS}`);
      await lp.locator(selector).first().waitFor({ state: 'visible' }).catch(async (e) => { await shot(lp, `fail-step-${step + 1}`); console.log(await lp.evaluate(s => { const e = document.querySelector(s); let n = e, out = []; while (n && n !== document.body) { const cs = getComputedStyle(n); if (cs.display === 'none' || cs.visibility === 'hidden' || n.hidden) out.push(n.tagName + '.' + n.className + (n.hidden ? '[hidden]' : '')); n = n.parentElement; } return out.join(' < '); }, selector)); throw e; });
      await lp.waitForFunction(sel => {
        const target = document.querySelector(sel), ring = document.querySelector('[data-demo-tour-ring]');
        if (!target || !ring) return false;
        const a = target.getBoundingClientRect(), b = ring.getBoundingClientRect();
        return Math.abs(a.top - b.top - 6) < 2 && Math.abs(a.width + 12 - b.width) < 2;
      }, selector);
      ok(!(await card(lp).getByRole('status').count()), `step ${step + 1} highlights actual ${selector}`);
    };
    try {
      for (const width of [390, 768, 1280]) for (const colorScheme of ['light', 'dark']) {
        console.log('-- targets', width, colorScheme);
        await lp.setViewportSize({ width, height: 900 }); await lp.emulateMedia({ colorScheme });
        await lp.goto(base, LOAD);
        await lp.locator('a[href^="/listings/"]').first().waitFor();
        const listing = await lp.locator('a[href^="/listings/"]').first().getAttribute('href');
        ok(!!listing, 'fixture catalogue has listing');
        await showStep('/', 0, 'form[role="search"]');
        { const t = await card(lp).innerText(); ok(t.includes('rough spelling') && t.includes('Related items') && t.includes('darker top fade'), 'search step mentions rough spelling, related items and the header fade'); }
        await showStep('/', 1, '[role="group"][aria-label="Categories and filters"]');
        ok((await card(lp).innerText()).includes('saved city') && (await card(lp).innerText()).includes('Any dates'), 'filter step explains the city choice and no automatic date filter');
        await showStep(listing, 2, '[role="group"][aria-label$=" photos"]');
        ok((await card(lp).innerText()).includes('placeholder') && (await card(lp).innerText()).includes('soft light sweep') && (await card(lp).innerText()).includes('reduced motion') && (await card(lp).innerText()).includes('illustrative'), 'photo step explains item placeholders, reduced motion and illustrative photos');
        ok((await card(lp).innerText()).includes('restores your place'), 'photo step explains catalogue return');
        const before = await lp.evaluate(() => scrollY);
        await lp.getByRole('button', { name: 'Next', exact: true }).click();
        await lp.waitForTimeout(250);
        ok((await card(lp).innerText()).includes('private pending requests') && (await card(lp).innerText()).includes('pick new dates immediately') && (await card(lp).innerText()).includes('View request') && (await card(lp).innerText()).includes('keyboard focus') && (await card(lp).innerText()).includes('requests can exceed SEK 1,000'), 'dates step explains private requests, direct repeat booking, keyboard focus and request details');
        const target = width < 1024 ? '.hd-mbar' : 'aside[aria-label="Booking"]';
        ok(await lp.locator(target).isVisible(), 'dates target visible');
        const ring = lp.locator('[data-demo-tour-ring]');
        await ring.waitFor();
        const rb = await ring.boundingBox(), tb = await lp.locator(target).boundingBox();
        ok(rb && tb && Math.abs(rb.y - tb.y + 6) < 2 && Math.abs(rb.width - tb.width - 12) < 2, 'dates ring matches actual booking target');
        if (width < 1024) {
          ok(await lp.evaluate(y => scrollY === y, before), 'fixed mobile dates target does not jump page');
          const cb = await card(lp).boundingBox();
          ok(cb && tb && cb.y + cb.height <= tb.y, 'tour panel stays above mobile booking CTA');
          await lp.locator('.hd-mbar button').click();
          await lp.locator('dialog[open]').waitFor();
          // Modal tracking runs via MutationObserver + rAF, then React commits the hide.
          // Waiting only for dialog[open] races that commit in the production build.
          await card(lp).waitFor({ state: 'detached' });
          ok(!(await card(lp).count()), 'real booking dialog pauses tour');
          await lp.keyboard.press('Escape'); await card(lp).waitFor();
          ok((await title(lp)) === 'Pick dates to book', 'tour resumes same step after real dialog closes');
        }
        await showStep(listing, 4, width < 1024 ? '.hd-mbar' : 'aside[aria-label="Booking"]');
        { const t = await card(lp).locator('p', { hasText: 'Swish' }).first().innerText(); ok((await title(lp)) === 'Pay by QR (demo)' && /Sign in; dates return/.test(t) && /Swish/.test(t) && /demo number on phones only/.test(t) && /Pay → scan with your camera/.test(t) && /Choose outcome → Simulate verification/.test(t) && /Fail verification: Try again or Cancel/.test(t) && /Results update automatically/.test(t) && /Unknown stays recoverable/.test(t) && /Real BankID test is separate/.test(t) && t.length < 260, 'compact payment step explains sign-in return, phone-only number, camera QR, simulated verification and recovery'); }
        await showStep('/account', 5, '#account-overview');
        ok((await card(lp).innerText()).includes('days until return') && (await card(lp).innerText()).includes('without a Confirmed badge'), 'request step explains the ongoing return countdown');
        await showStep('/account', 6, 'section[aria-labelledby="wallet-heading"]');
        ok((await card(lp).innerText()).includes('Wallet-only success shows a large blue check') && (await card(lp).innerText()).includes('Swish for any remainder'), 'wallet step explains split funding and its distinct blue confirmation');
        await showStep(listing, 7, width < 1024 ? '.hd-mbar' : 'aside[aria-label="Booking"]');
        ok((await title(lp)) === 'Optional note to the owner', 'booking note step replaces messages');
        ok((await card(lp).innerText()).includes('grows as you type') && (await card(lp).innerText()).includes('then scrolls') && (await card(lp).innerText()).includes('edit or cancel while awaiting approval') && (await card(lp).innerText()).includes('explicit replacement payment'), 'note step explains capped growth, pending cancellation and explicit request replacement');
        ok(!(await lp.locator('a[href="/messages"]').count()), 'no messages navigation link');
        await showStep('/create', 8, 'form');
        ok(await lp.getByRole('textbox', { name: 'Title' }).isVisible(), 'actual create form present (step 1: Your item)');
        const createText = await card(lp).innerText();
        ok(createText.includes('drafts from title and cover') && createText.includes('review the price') && createText.includes('Date fields ease into place; reduced motion stays still') && createText.includes('never generates or publishes'), 'create step explains cover-photo AI, price review and reduced-motion-safe fields without generating');
          const prog = await lp.locator('ol[aria-label="Listing progress"]').innerText();
          ok(/1\.\s*Your item/.test(prog) && /2\.\s*Description/.test(prog) && /3\.\s*Review/.test(prog), 'create progress shows Your item / Description / Review');
        await showStep('/account', 9, '[data-tour="account-removal"]');
        ok((await title(lp)) === 'Remove a listing or your account', 'removal step shows the real account control');
        ok(await lp.locator('[data-tour="account-removal"] button[aria-haspopup="dialog"]').count() > 0, 'removal control present; tour never opens or confirms it');
        await showStep('/account', 10, '[data-tour="profile-location"]');
        ok((await title(lp)) === 'Your city, chosen by you' && (await card(lp).innerText()).includes('Retry city'), 'profile step shows the real city settings and retry guidance');
        await showStep('/demand', 11, '#how-it-works');
        ok((await title(lp)) === 'Demo dashboard', 'dashboard step shows the real methodology');
        await showStep('/about/tests?tab=manual', 12, '[data-manual-test-checklist]');
        ok((await title(lp)) === 'Test results and manual checklist' && (await card(lp).innerText()).includes('Features start collapsed'), 'tests step explains the row list beside the real manual checklist');
        ok(/Expand smoothly/.test(await card(lp).innerText()) && /scrollbar beside the list/.test(await card(lp).innerText()), 'tests step describes the smooth sections and clear scrollbar lane');
        await showStep('/about', 13, '#walkthrough');
        ok((await title(lp)) === 'About and how it was tested', 'about step is the last step');
        ok(/No ranking scores are shown/.test(await card(lp).innerText()), 'about step keeps ranking scores hidden');
        ok(/numbered Swish flow map/.test(await card(lp).innerText()) && await lp.locator('#integration-swish [data-step]').count() === 16, 'About tour points to the real 16-step Swish map');
        ok(/Architecture has a numbered flow/.test(await card(lp).innerText()) && await lp.locator('#architecture [data-step]').count() === 12 && /Decision/i.test(await lp.locator('#performance').innerText()) && /Trade-off/i.test(await lp.locator('#performance').innerText()), 'About explains architecture and performance decisions');
        ok((await card(lp).innerText()).includes('Integrations') && await lp.locator('#integrations').count() === 1, 'about step points to the actual integrations section');
        ok((await card(lp).innerText()).includes('Open automated tests') && await lp.locator('#test-suite').getByRole('link', { name: 'Open automated tests', exact: true }).getAttribute('href') === '/about/tests' && await lp.locator('[data-provider-logo="bankid"]').count() === 3, 'About has the named tests action and BankID provider logos');
        ok(/Message analysis is planned only/.test(await card(lp).innerText()) && /Planned, not implemented/.test(await lp.locator('#recommendations #future-message-analysis').innerText()), 'About marks message analysis as planned inside recommendations');
        ok(!/\b\d+\s*\/\s*100\b|50\s*\+\s*50|60%|40%|85%|15%/.test(await lp.locator('#recommendations').innerText()), 'About has no numeric ranking or history scores or formulas');
        await lp.getByRole('button', { name: 'Finish', exact: true }).click();
        await card(lp).waitFor({ state: 'detached' });
        ok(!(await lp.locator('aside[aria-label^="Test steps"]').count()), 'finish leaves no floating invitation or launcher');
        if (width < 1024) {
          await lp.getByRole('button', { name: /^Menu/ }).click();
          const row = await lp.locator('dialog[open] [data-tour-menu-item]').boundingBox();
          ok(row && row.height >= 44, 'mobile Test steps row hit target at least 44px');
          await lp.keyboard.press('Escape'); await lp.locator('dialog[open]').waitFor({ state: 'detached' }).catch(() => {});
        }
      }
    } finally {
      await live.close();
    }
    for (const width of [1280, 768, 390]) {
      console.log('--', width);
      const c = await ctx(browser, width); const p = await c.newPage();
      const errs = []; p.on('pageerror', e => errs.push(e.message)); p.on('console', m => { if (m.type() === 'error' && /hydrat|did not match|418/i.test(m.text())) errs.push(m.text()); });
      await p.goto(base + '/about', LOAD); await settled(p);
      await p.locator('#walkthrough').waitFor();
      await p.evaluate(() => localStorage.setItem('other-key', 'keep'));
      await p.waitForTimeout(300);
      ok(!(await p.locator('aside[aria-label^="Test steps"]').count()), 'first visit: no invitation pill or floating launcher');
      ok(!(await card(p).count()), 'no overlay before the menu is used');
      await shot(p, `guest-${width}-hidden`);
      if (width >= 1024) {
        const trigger = p.locator('summary[aria-label="Menu, test steps"]');
        await trigger.click();
        ok(await p.locator('details[open] [data-tour-menu-item]').isVisible(), 'guest top-nav dropdown has Test steps');
        await shot(p, `guest-${width}-dropdown`);
        await p.keyboard.press('Escape');
        await p.locator('details[open]').waitFor({ state: 'detached' }).catch(() => {});
        ok(!(await p.locator('header details[open]').count()) && await p.evaluate(() => document.activeElement?.getAttribute('aria-label') === 'Menu, test steps'), 'Escape closes dropdown and returns focus to its trigger');
        await trigger.click(); await p.mouse.click(5, 450);
        ok(!(await p.locator('header details[open]').count()), 'outside click closes dropdown');
      } else {
        await p.getByRole('button', { name: /^Menu/ }).click();
        ok(await p.locator('dialog[open] [data-tour-menu-item]').isVisible(), 'guest mobile menu has Test steps row');
        await shot(p, `guest-${width}-sheet`);
        await p.keyboard.press('Escape'); await p.locator('dialog[open]').waitFor({ state: 'detached' });
      }
      await openFromMenu(p, 'Test steps');
      ok((await title(p)) === 'Search the catalogue', 'start -> step 1');
      ok(await p.getByRole('link', { name: 'Go to page' }).isVisible(), 'Go to page CTA when off-page');
      ok(await card(p).getByRole('status').isVisible(), 'fallback text shown off-page');
      ok(await p.evaluate(() => document.activeElement && document.activeElement.id === 'demo-tour-title'), 'focus moved to step heading');
      const box = await card(p).boundingBox();
      ok(box && box.x >= 0 && box.x + box.width <= width && box.y >= 0 && box.y + box.height <= 900, 'card inside viewport');
      ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'no horizontal overflow');
      await p.getByRole('button', { name: 'Next', exact: true }).click();
      await p.getByRole('button', { name: 'Next', exact: true }).click();
      ok((await title(p)) === 'Listing photos', 'next x2');
      await p.getByRole('button', { name: 'Back', exact: true }).click();
      ok((await title(p)) === 'Filter by category, city and dates', 'back');
      await p.reload(LOAD); await settled(p);
      await p.locator('#walkthrough').waitFor(); await p.waitForTimeout(300);
      ok(!(await card(p).count()), 'reload does not reopen an active guide unasked');
      await openFromMenu(p, `Resume test steps · 2/${STEPS}`);
      ok((await title(p)) === 'Filter by category, city and dates', 'menu resumes the same step after reload');
      // Go to page then browser back
      const href = await p.getByRole('link', { name: 'Go to page' }).getAttribute('href');
      await p.getByRole('link', { name: 'Go to page' }).click(); await p.waitForURL(u => u.pathname === '/');
      await p.goBack(); await p.waitForURL(u => u.pathname === '/about');
      ok(href && (await title(p)) === 'Filter by category, city and dates', 'Go to page + browser back keeps route and step');
      // modal dialog hides tour
      await p.evaluate(() => { const d = document.createElement('dialog'); d.id = 'qa-d'; d.textContent = 'x'; document.body.append(d); d.showModal(); });
      await p.waitForTimeout(200);
      ok(!(await card(p).count()), 'hidden while native modal open');
      await p.evaluate(() => document.getElementById('qa-d').close());
      await p.waitForTimeout(200);
      ok(await card(p).isVisible(), 'returns after modal closes');
      // ESC pauses
      await p.keyboard.press('Escape');
      ok(!(await card(p).count()), 'Esc closes tour');
      const st = JSON.parse(await p.evaluate(k => localStorage.getItem(k), KEY));
      ok(st.v === 1 && st.status === 'paused' && st.step === 1, 'paused state persisted versioned');
      await p.waitForTimeout(150);
      ok(!(await p.locator('aside[aria-label^="Test steps"]').count()), 'paused guide hides completely (no floating resume)');
      ok(await p.evaluate(() => { const a = document.activeElement; return !!a && (a.hasAttribute('data-tour-menu-trigger') || a.id === 'demo-tour-launch' || a.matches('header button[aria-haspopup="dialog"]')); }) || width < 1024, 'focus returns to a launcher after Esc');
      await openFromMenu(p, `Resume test steps · 2/${STEPS}`);
      ok((await title(p)) === 'Filter by category, city and dates', 'resume from the nav menu');
      // walk to last step and finish
      for (let i = 0; i < 9; i++) await p.getByRole('button', { name: 'Next', exact: true }).click();
      ok((await title(p)) === 'Your city, chosen by you', 'profile step');
      await p.getByRole('button', { name: 'Next', exact: true }).click();
      ok((await title(p)) === 'Demo dashboard', 'dashboard step');
      await p.getByRole('button', { name: 'Next', exact: true }).click();
      ok((await title(p)) === 'Test results and manual checklist', 'tests step');
      await p.getByRole('button', { name: 'Next', exact: true }).click();
      ok((await title(p)) === 'About and how it was tested', 'last step');
      ok(await p.locator('#walkthrough').count() === 1 && !(await p.getByRole('link', { name: 'Go to page' }).count()), 'on-page target, no CTA');
      for (let i = 0; i < 8; i++) await p.getByRole('button', { name: 'Back', exact: true }).click();
      await ok((await title(p)) === 'Requests and owner approval', 'requests step reachable');
      const reqText = await card(p).innerText();
      await ok(/Only owner approval reserves dates/.test(reqText) && /days until return/.test(reqText) && /auto-declined and refunded/.test(reqText), 'requests step explains overlap rule');
      for (let i = 0; i < 8; i++) await p.getByRole('button', { name: 'Next', exact: true }).click();
      await p.getByRole('button', { name: 'Finish' }).click();
      ok(!(await card(p).count()), 'finish closes');
      ok(JSON.parse(await p.evaluate(k => localStorage.getItem(k), KEY)).status === 'done', 'done persisted');
      await p.getByRole('button', { name: 'Test steps done: restart' }).click();
      ok((await title(p)) === 'Search the catalogue', 'restart -> step 1');
      await p.getByRole('button', { name: 'Skip' }).click();
      await p.getByRole('button', { name: 'Reset tour' }).click();
      ok((await p.evaluate(k => localStorage.getItem(k), KEY)) === null || JSON.parse(await p.evaluate(k => localStorage.getItem(k), KEY)).status === null, 'reset clears tour progress');
      ok((await p.evaluate(() => localStorage.getItem('other-key'))) === 'keep', 'reset leaves other storage alone');
      ok(errs.length === 0, 'no page errors / hydration errors ' + errs.join('|'));
      await c.close();
    }
    {
      console.log('-- menu motion (no reduced-motion preference) and signed-in account menu');
      const c = await ctx(browser, 1280, { reducedMotion: 'no-preference' }, ERIK); const p = await c.newPage();
      await p.goto(base + '/about', LOAD); await settled(p);
      const trigger = p.locator('summary[aria-label^="Account menu for"]');
      await trigger.click();
      const rot = () => p.evaluate(() => getComputedStyle(document.querySelector('summary[aria-label^="Account menu for"] svg')).transform);
      const anim = await p.evaluate(() => getComputedStyle(document.querySelector('details[open] > div')).animationName);
      ok(/menu-in/.test(anim), 'dropdown opens with an easing animation ' + anim);
      const openMid = await p.evaluate(() => new Promise(r => setTimeout(() => { const d = document.querySelector('header details'); r({ opacity: Number(getComputedStyle(d.querySelector(':scope > div')).opacity), arrow: getComputedStyle(d.querySelector('summary svg')).transform }); }, 70)));
      ok(openMid.opacity > 0 && openMid.opacity < 1 && openMid.arrow !== 'none' && !/matrix\(-1, /.test(openMid.arrow), `open midpoint is partly faded and chevron mid-rotation (${openMid.opacity.toFixed(2)}, ${openMid.arrow})`);
      await p.waitForTimeout(260);
      await p.keyboard.press('Tab');
      ok(await p.evaluate(() => !!document.activeElement?.closest('header details[open] > div')), 'keyboard Tab moves from the trigger into the open menu list');
      await p.waitForTimeout(260);
      ok((await rot()) !== 'none', 'chevron rotated while open');
      ok(await p.locator('details[open] [data-tour-menu-item]').isVisible(), 'signed-in account menu has Test steps');
      await shot(p, 'signed-in-1280-dropdown');
      await trigger.click();
      const closing = await p.evaluate(() => { const d = document.querySelector('header details'); return { open: d.open, state: d.dataset.state, anim: getComputedStyle(d.querySelector(':scope > div')).animationName }; });
      ok(closing.open && closing.state === 'closing' && /menu-out/.test(closing.anim), 'close plays an exit animation before the menu is removed');
      ok(await p.evaluate(() => document.querySelector('header details > div').inert), 'closing panel is inert: links are not keyboard-focusable mid-exit');
      await p.waitForTimeout(90);
      const mid = await p.evaluate(() => { const d = document.querySelector('header details'); const cs = getComputedStyle(d.querySelector(':scope > div')); return { open: d.open, opacity: Number(cs.opacity), arrow: getComputedStyle(d.querySelector('summary svg')).transform }; });
      ok(mid.open && mid.opacity > 0 && mid.opacity < 1, `close midpoint is partly faded (opacity ${mid.opacity.toFixed(2)})`);
      ok(mid.arrow !== 'none' && !/matrix\(-1, /.test(mid.arrow) && !/matrix\(1, 0, 0, 1/.test(mid.arrow), `chevron mid-rotation while closing (${mid.arrow})`);
      await p.waitForFunction(() => !document.querySelector('header details').open, null, { timeout: 1000 });
      await p.waitForTimeout(260);
      ok((await rot()) === 'none' || /matrix\(1, 0, 0, 1/.test(await rot()), 'chevron rotates back after close');
      await trigger.click(); await p.locator('details[open] [data-tour-menu-item]').click();
      await card(p).waitFor();
      ok(!(await p.locator('header details[open]').count()) || await p.locator('header details[data-state="closing"]').count() > 0, 'choosing Test steps closes the menu');
      ok(await p.evaluate(() => document.activeElement?.id === 'demo-tour-title'), 'focus moves to the guide heading');
      await p.getByRole('link', { name: 'Rent' }).first().click(); await p.waitForURL(u => u.pathname === '/');
      await trigger.click(); await p.getByRole('link', { name: 'Create a listing' }).first().click(); await p.waitForURL(u => u.pathname === '/create');
      await p.waitForFunction(() => !document.querySelector('header details').open, null, { timeout: 1000 });
      ok(true, 'route change closes the account menu');
      await c.close();
      const m = await ctx(browser, 390, { reducedMotion: 'no-preference' }); const mp = await m.newPage();
      await mp.goto(base + '/about', LOAD); await settled(mp);
      await mp.getByRole('button', { name: /^Menu/ }).click();
      await mp.locator('dialog[open]').waitFor();
      await mp.getByRole('button', { name: 'Close menu' }).click();
      ok(await mp.evaluate(() => document.querySelector('dialog[data-closing="true"]')?.open === true), 'mobile sheet animates out before closing');
      await mp.locator('dialog[open]').waitFor({ state: 'detached', timeout: 1000 });
      await openFromMenu(mp, 'Test steps');
      ok((await title(mp)) === 'Search the catalogue' && !(await mp.locator('dialog[open]').count()), 'mobile sheet item closes the sheet and shows the guide');
      await shot(mp, 'guest-390-guide-open');
      await m.close();
    }
    console.log('-- missing target (signed out wallet) + blocked storage');
    const c = await ctx(browser, 1280);
    await c.addInitScript(() => { Object.defineProperty(window, 'localStorage', { get() { throw new DOMException('blocked', 'SecurityError'); } }); });
    const p = await c.newPage(); const errs = []; p.on('pageerror', e => errs.push(e.message));
    await p.goto(base + '/account', LOAD);
    await p.locator('[data-tour-menu-trigger]').first().waitFor();
    await openFromMenu(p, 'Test steps');
    ok(await card(p).isVisible(), 'start works with blocked storage');
    for (let i = 0; i < 6; i++) await p.getByRole('button', { name: 'Next', exact: true }).click();
    ok((await title(p)) === 'Wallet: demo money only', 'wallet step');
    await p.waitForTimeout(3000);
    ok(await card(p).getByRole('status').isVisible() && !(await p.locator('div[aria-hidden=true]').filter({ hasNot: p.locator('*') }).count() > 99), 'missing wallet target explained');
    ok(errs.length === 0, 'no page errors with blocked storage ' + errs.join('|'));
    await c.close();
  } finally { await browser.close(); if (api) api.close(); }
  console.log(fails ? `${fails} FAILED` : 'ALL PASSED'); process.exit(fails ? 1 : 0);
})();
