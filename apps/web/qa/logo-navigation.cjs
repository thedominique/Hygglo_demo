/* Logo navigation regression: the brand link is a client-side Next navigation like Rent, never a document load.
 * Read-only; no API needed. QA_BASE=http://127.0.0.1:4790 PLAYWRIGHT_MODULE=... CHROME_PATH=... node apps/web/qa/logo-navigation.cjs
 */
const assert = require('node:assert/strict');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright-core');
const base = process.env.QA_BASE || 'http://127.0.0.1:4790';
const logo = '[data-site-header] a[aria-label^="Dominique"]';
(async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  for (const width of [390, 1280]) for (const motion of ['no-preference', 'reduce']) for (const from of ['/about', '/create', '/?q=bike']) {
    const page = await (await browser.newContext({ viewport: { width, height: 800 }, reducedMotion: motion })).newPage();
    const errors = []; let documents = 0;
    page.on('pageerror', (e) => errors.push(String(e)));
    page.on('request', (r) => { if (r.resourceType() === 'document') documents++; });
    await page.goto(base + from); await page.waitForTimeout(1200);
    await page.evaluate(() => { document.body.style.minHeight = '4000px'; window.__marker = 1; window.__ys = []; window.scrollTo({ top: 1500, behavior: 'instant' }); const f = () => { window.__ys.push(Math.round(scrollY)); requestAnimationFrame(f); }; f(); });
    await page.waitForTimeout(300);
    const before = documents;
    await page.locator(logo).focus(); await page.keyboard.press('Enter'); await page.waitForTimeout(1200);
    const r = await page.evaluate(() => ({ marker: window.__marker, y: scrollY, path: location.pathname, search: location.search, steps: new Set(window.__ys).size }));
    const tag = `${width} ${motion} ${from}`;
    assert.equal(r.marker, 1, `${tag}: no full document load`); assert.equal(documents, before, `${tag}: no document request`);
    assert.equal(r.path, '/', tag); assert.equal(r.y, 0, `${tag}: at top`);
    if (from === '/?q=bike') { assert.equal(r.search, '?q=bike', `${tag}: filters kept`); assert.equal(r.steps > 3, motion === 'no-preference', `${tag}: smooth only without reduced motion`); }
    assert.deepEqual(errors, [], tag);
    console.log('PASS', tag);
  }
  await browser.close();
})().catch((e) => { console.error(e); process.exit(1); });
