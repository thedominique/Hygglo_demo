/* Tour anchor QA: expanded panel keeps its bottom-left anchor, incl. All steps, close/reopen,
 * and above a fixed mobile booking bar. Isolated: mocked session, non-GET API blocked, no screenshots.
 * QA_BASE=http://127.0.0.1:4599 PLAYWRIGHT_MODULE=... CHROME_PATH=... node apps/web/qa/demo-tour-anchor.cjs */
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright-core');
const base = process.env.QA_BASE || 'http://127.0.0.1:4599';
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
const box = (l) => l.evaluate(e => { const r = e.getBoundingClientRect(); return { l: r.left, b: r.bottom, t: r.top, r: r.right, vw: innerWidth, vh: innerHeight, sw: document.documentElement.scrollWidth }; });
(async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH, headless: true });
  try {
    for (const width of [390, 768, 1280]) for (const scheme of ['light', 'dark']) {
      console.log('--', width, scheme);
      const c = await browser.newContext({ viewport: { width, height: 800 }, colorScheme: scheme, reducedMotion: 'reduce' });
      await c.route('**/api/**', r => {
        const u = new URL(r.request().url());
        if (u.pathname === '/api/market/auth/session') return r.fulfill({ json: { user: USER } });
        return r.request().method() === 'GET' ? r.continue() : r.abort('blockedbyclient');
      });
      const p = await c.newPage(); const errs = []; p.on('pageerror', e => errs.push(e.message));
      await p.goto(base + '/about', { waitUntil: 'networkidle' });
      await launchTour(p);
      // The panel is the only floating UI: first placement is the anchor; minimise + menu resume must return to it.
      const cb = await box(card(p));
      ok(cb.sw <= cb.vw && cb.r <= cb.vw && cb.l >= 0 && cb.t >= 0, 'panel inside viewport, no horizontal overflow');
      await p.getByRole('button', { name: 'All steps' }).click();
      const lb = await box(card(p));
      ok(Math.abs(lb.l - cb.l) < 1 && lb.l >= 0 && lb.r <= lb.vw && lb.t >= 0 && lb.b <= lb.vh, 'panel with all steps keeps left anchor and fits');
      await p.getByRole('button', { name: 'All steps' }).click();
      // minimise (pause) and resume from the nav menu
      await p.getByRole('button', { name: 'Minimise test steps' }).click();
      ok(!(await p.locator('aside[aria-label="Test steps minimised"], #demo-tour-resume').count()), 'no floating chip or resume button when paused');
      await launchTour(p);
      const rb = await box(card(p));
      ok(Math.abs(rb.l - cb.l) < 1 && Math.abs(rb.b - cb.b) < 1, 'resumed panel keeps the same anchor');
      // fixed booking bar: tour lifts above it
      await p.getByRole('button', { name: 'Minimise test steps' }).click();
      await p.evaluate(() => { const d = document.createElement('div'); d.className = 'mobileBar_qa'; d.id = 'qa-bar'; d.style.cssText = 'position:fixed;left:0;right:0;bottom:0;height:72px;z-index:30;background:#888'; document.body.appendChild(d); });
      await p.waitForTimeout(250);
      const barTop = (await box(p.locator('#qa-bar'))).t;
      await launchTour(p);
      await p.waitForTimeout(250);
      const pb2 = await box(card(p));
      ok(pb2.b <= barTop + 0.5, 'panel above booking bar');
      ok(errs.length === 0, 'no page errors ' + errs.join('|'));
      await c.close();
    }
  } finally { await browser.close(); }
  console.log(fails ? `${fails} FAILED` : 'ALL PASSED'); process.exit(fails ? 1 : 0);
})();
