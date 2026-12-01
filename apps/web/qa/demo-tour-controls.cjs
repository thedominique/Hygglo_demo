/* Tour controls QA: Minimise, All steps, Reset test steps in account menus. Isolated: mocked session, all non-GET API blocked.
 * QA_BASE=http://127.0.0.1:4464 PLAYWRIGHT_MODULE=... CHROME_PATH=... node apps/web/qa/demo-tour-controls.cjs */
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright-core');
const base = process.env.QA_BASE || 'http://127.0.0.1:4464';
const KEY = 'demo-tour:v1';
let fails = 0;
const ok = (c, m) => { if (!c) { fails++; console.log('FAIL', m); } else console.log('ok  ', m); };
const USER = { id: '11111111-1111-4111-8111-111111111111', name: 'QA Demo', email: 'qa@example.com' };
const card = (p) => p.locator('section[aria-labelledby="demo-tour-title"]');
/** Explicit user launch: nav menu item (desktop dropdown or mobile sheet). */
async function launchTour(p) {
  if ((p.viewportSize()?.width || 0) >= 1024) {
    await p.locator('[data-tour-menu-trigger]:visible').first().click();
    await p.locator('details[open] [data-tour-menu-item]').click();
  } else {
    await p.getByRole('button', { name: /^Menu/ }).click();
    await p.locator('dialog[open] [data-tour-menu-item]').click();
  }
  await card(p).waitFor();
}
const st = (p) => p.evaluate(k => JSON.parse(localStorage.getItem(k) || 'null'), KEY);
(async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH, headless: true });
  try {
    for (const [width, blocked] of [[1280, false], [390, false], [1280, true]]) {
      console.log('--', width, blocked ? 'storage blocked' : '');
      const c = await browser.newContext({ viewport: { width, height: 900 }, isMobile: width < 640, hasTouch: width < 640, reducedMotion: 'reduce' });
      if (blocked) await c.addInitScript(() => { Object.defineProperty(window, 'localStorage', { get() { throw new DOMException('blocked', 'SecurityError'); } }); });
      await c.route('**/api/**', r => {
        const u = new URL(r.request().url());
        if (u.pathname === '/api/market/auth/session') return r.fulfill({ json: { user: USER } });
        return r.request().method() === 'GET' ? r.continue() : r.abort('blockedbyclient');
      });
      const p = await c.newPage(); const errs = []; p.on('pageerror', e => errs.push(e.message));
      await p.goto(base + '/about', { waitUntil: 'networkidle' });
      await launchTour(p);
      ok(await card(p).isVisible(), 'tour starts');
      await p.getByRole('button', { name: 'Next', exact: true }).click();
      await p.waitForSelector('[data-demo-tour-highlight]', { timeout: 3000 }).catch(() => {});
      await p.waitForFunction(() => !document.querySelector('[data-demo-tour-highlight]'), null, { timeout: 6000 }).then(() => ok(true, 'highlight expires on its own'), () => ok(false, 'highlight expires on its own'));
      ok(await card(p).isVisible(), 'card stays after highlight expiry');
      // Minimise pauses: no floating chip or panel; the step is kept and resumed from the nav menu
      await p.getByRole('button', { name: 'Minimise test steps' }).click();
      ok(!(await card(p).count()), 'minimise hides the big panel');
      ok(!(await p.locator('aside[aria-label="Test steps minimised"], #demo-tour-resume').count()), 'no floating chip or resume button');
      await p.waitForTimeout(150);
      ok(await p.evaluate(() => { const a = document.activeElement; return !!a && a !== document.body && !!a.closest('header, footer'); }) || width < 1024, 'focus moves to a launcher');
      await launchTour(p);
      ok((await card(p).locator('h2').textContent()) === 'Filter by category, city and dates', 'expand returns to step 2');
      // All steps list
      await p.getByRole('button', { name: 'All steps' }).click();
      const items = p.getByRole('list', { name: 'All test steps' }).getByRole('listitem');
      const N = await items.count();
      ok(N >= 9, 'list has every step (' + N + ')');
      ok(/current/.test(await items.nth(1).innerText()) && await items.nth(1).getAttribute('aria-current') === 'step', 'current step marked');
      ok((await items.nth(1).innerText()).split('\n').length >= 2, 'items carry a brief description');
      ok((await p.getByRole('link', { name: /Go to page for/ }).count()) === N - 1, 'Go to page for steps off this page');
      await p.keyboard.press('Escape');
      ok(!(await p.getByRole('list', { name: 'All test steps' }).count()) && await card(p).isVisible(), 'Esc closes list before guide');
      ok(await p.getByRole('button', { name: 'All steps' }).evaluate(e => e === document.activeElement), 'focus returns to All steps');
      await p.getByRole('button', { name: 'All steps' }).click();
      await items.nth(N - 1).getByRole('button').click();
      ok((await card(p).locator('h2').textContent()) === 'About and how it was tested', 'choosing a step jumps');
      ok(!(await p.getByRole('list', { name: 'All test steps' }).count()), 'list closes after choice');
      await p.keyboard.press('Escape');
      ok(!(await card(p).count()) && !(await p.locator('aside[aria-label="Test steps minimised"]').count()), 'Esc with list closed minimises (paused, no floating chip)');
      // Reset from account menu
      if (width >= 640) { await p.getByRole('button').filter({ has: p.locator('svg') }).first(); await p.locator('summary[aria-label^="Account menu"]').click(); }
      else { await p.getByRole('button', { name: /^Menu/ }).click(); }
      await p.evaluate(() => localStorage.setItem('other-key', 'keep')).catch(() => {});
      await p.getByRole('button', { name: 'Reset test steps' }).click();
      ok(!(await p.locator('aside[aria-label="Test steps minimised"]').count()) && !(await card(p).count()), 'reset leaves no chip or guide');
      await p.waitForTimeout(300);
      ok(await p.locator('aside[aria-label="Test steps invitation"]').count() === 0, 'reset shows no invitation (launch is explicit)');
      if (!blocked) {
        const s = await st(p); ok(!s || s.status === null, 'stored tour progress cleared');
        ok((await p.evaluate(() => localStorage.getItem('other-key'))) === 'keep', 'reset leaves other storage alone');
      }
      ok(errs.length === 0, 'no page errors ' + errs.join('|'));
      await c.close();
    }
  } finally { await browser.close(); }
  console.log(fails ? `${fails} FAILED` : 'ALL PASSED'); process.exit(fails ? 1 : 0);
})();
