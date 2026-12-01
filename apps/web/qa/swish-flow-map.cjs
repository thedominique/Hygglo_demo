// About → Swish flow map browser QA. Read-only: loads /about only; every non-GET request is aborted and reported.
// QA_BASE (default http://127.0.0.1:5160), QA_OUTPUT (screenshots), CHROME_PATH, PLAYWRIGHT_MODULE.
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright-core');
const fs = require('node:fs');

(async () => {
  const base = process.env.QA_BASE || 'http://127.0.0.1:5160';
  const out = process.env.QA_OUTPUT || 'qa-output/swish-flow-map';
  fs.mkdirSync(out, { recursive: true });
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH, headless: true });
  let failed = false;
  const check = (name, ok, detail) => { console.log(JSON.stringify({ test: name, ok, ...detail })); if (!ok) failed = true; };
  const blocked = [];

  for (const width of [320, 390, 1280]) {
    for (const theme of ['light', 'dark']) {
      const mobile = width < 800;
      const context = await browser.newContext({ viewport: { width, height: mobile ? 844 : 900 }, isMobile: mobile, hasTouch: mobile, colorScheme: theme });
      const page = await context.newPage();
      await page.route('**/*', (route) => { const r = route.request(); if (r.method() !== 'GET' && r.method() !== 'HEAD') { blocked.push(r.method() + ' ' + r.url()); return route.abort(); } return route.continue(); });
      await page.goto(base + '/about', { waitUntil: 'networkidle' });
      await page.evaluate((t) => { document.documentElement.dataset.theme = t; }, theme);
      const tag = `${width}-${theme}`;

      const r = await page.evaluate(() => {
        const ids = [...document.querySelectorAll('[id]')].map((e) => e.id);
        const dup = ids.filter((id, i) => ids.indexOf(id) !== i);
        const maps = [...document.querySelectorAll('[data-variant]')].map((m) => m.dataset.variant);
        const detail = document.querySelector('[data-variant="detail"]');
        const steps = [...detail.querySelectorAll('[data-step]')];
        const lanesShown = getComputedStyle(detail.querySelector('[data-step] > div:last-child')).display !== 'none';
        const minFont = Math.min(...[...document.querySelectorAll('[data-variant] p, [data-variant] li, [data-variant] [data-status]')]
          .filter((e) => e.offsetParent && e.textContent.trim()).map((e) => parseFloat(getComputedStyle(e).fontSize)));
        const overflow = [...document.querySelectorAll('[data-variant], [data-variant] *')].filter((e) => {
          const b = e.getBoundingClientRect(); return e.offsetParent && b.width > 0 && (b.right > innerWidth + 0.5 || b.left < -0.5);
        }).map((e) => e.className).slice(0, 5);
        const statusText = steps.every((s) => s.querySelector('[data-status]')?.textContent.trim().length > 4);
        return { dup, maps, steps: steps.length, lanesShown, minFont, overflow, docOverflow: document.documentElement.scrollWidth - innerWidth, statusText };
      });
      check('both variants once, no duplicate ids', r.maps.join() === 'overview,detail' && r.dup.length === 0, { tag, maps: r.maps, dup: r.dup });
      check('16 steps with text status', r.steps === 16 && r.statusText, { tag, steps: r.steps });
      check('lanes only when wide', r.lanesShown === (width >= 1000), { tag, lanes: r.lanesShown });
      check('readable text (>= 12px)', r.minFont >= 12, { tag, minFont: r.minFont });
      check('no horizontal overflow', r.docOverflow <= 0 && r.overflow.length === 0, { tag, doc: r.docOverflow, overflow: r.overflow });

      for (const v of ['overview', 'detail']) {
        await page.locator(`[data-variant="${v}"]`).screenshot({ path: `${out}/${v}-${tag}.png` });
      }
      await context.close();
    }
  }
  check('no writes attempted', blocked.length === 0, { blocked });
  await browser.close();
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
