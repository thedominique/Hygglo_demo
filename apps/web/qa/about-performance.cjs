/* About → Performance visual QA (read-only). QA_URL=http://127.0.0.1:5350 node apps/web/qa/about-performance.cjs
 * Env: PLAYWRIGHT_MODULE, CHROME_PATH. Screenshots: apps/web/qa/output/about-performance/ */
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright-core');
const out = path.join(__dirname, 'output', 'about-performance');
fs.mkdirSync(out, { recursive: true });
const base = process.env.QA_URL || 'http://127.0.0.1:5350';

(async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH, headless: true });
  let failed = 0;
  for (const width of [390, 1280]) for (const scheme of ['light', 'dark']) {
    const ctx = await browser.newContext({ viewport: { width, height: 900 }, colorScheme: scheme, isMobile: width < 640, hasTouch: width < 640 });
    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto(`${base}/about#performance`, { waitUntil: 'networkidle' });
    await page.evaluate((t) => { document.documentElement.dataset.theme = t; }, scheme);
    const r = await page.evaluate(() => {
      const s = document.getElementById('performance');
      s.querySelectorAll('details').forEach((d) => { d.open = true; });
      const box = s.getBoundingClientRect();
      const wide = [...s.querySelectorAll('*')].filter((el) => { const b = el.getBoundingClientRect(); return b.width && (b.right > box.right + 1 || b.left < box.left - 1); }).map((el) => el.tagName + '.' + el.className).slice(0, 5);
      const cards = [...s.querySelectorAll('ol[aria-label="Performance priorities"] > li')];
      const cols = new Set(cards.map((c) => Math.round(c.getBoundingClientRect().left))).size;
      return { overflow: document.documentElement.scrollWidth - innerWidth, wide, cards: cards.length, cols, rows: s.querySelectorAll('dt').length, summaries: s.querySelectorAll('summary').length, cardBg: getComputedStyle(cards[0]).backgroundColor, ink: getComputedStyle(cards[0]).color };
    });
    const el = page.locator('#performance');
    await el.screenshot({ style: 'header, [class*=tour], [class*=Tour] { visibility: hidden !important; }', path: path.join(out, `performance-${width}-${scheme}.png`) });
    const ok = r.overflow <= 0 && !r.wide.length && r.cards === 4 && r.rows === 16 && r.summaries === 2 && r.cols === (width >= 760 ? 2 : 1) && !errors.length;
    if (!ok) failed++;
    console.log(`${ok ? 'PASS' : 'FAIL'} ${width} ${scheme}`, JSON.stringify({ ...r, errors }));
    await ctx.close();
  }
  await browser.close();
  process.exit(failed ? 1 : 0);
})();
