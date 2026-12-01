/* Signed-in responsive design QA. Uses the existing fictional Anna account.
 * Creates/ends one login session; no booking, wallet, listing, or message mutations.
 * QA_BASE defaults to the local integration preview.
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright-core');
const base = process.env.QA_BASE || 'http://127.0.0.1:4340';
const out = process.env.QA_OUTPUT || path.join(__dirname, 'output');
fs.mkdirSync(out, { recursive: true });
(async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH, headless: true });
  const context = await browser.newContext({ viewport: { width: 1280, height: 1000 }, reducedMotion: 'reduce' });
  await context.route('**/api/**', route => {
    const r = route.request(), p = new URL(r.url()).pathname;
    return ['GET', 'HEAD'].includes(r.method()) || /^\/api\/market\/auth\/(login|logout)$/.test(p) ? route.continue() : route.abort('blockedbyclient');
  });
  const page = await context.newPage();
  page.setDefaultTimeout(10000);
  const results = [], errors = [];
  page.on('pageerror', error => errors.push({ url: page.url(), message: error.message }));
  try {
    await page.goto(base + '/login', { waitUntil: 'networkidle' });
    await page.getByRole('button', { name: /Anna Lind/ }).click();
    await page.waitForURL('**/account');
    await page.getByRole('heading', { name: 'Your account', exact: true }).waitFor();
    for (const width of [390, 768, 1280]) {
      await page.setViewportSize({ width, height: 1000 });
      for (const route of ['/account', '/messages', '/create', '/requests/new']) {
        await page.goto(base + route, { waitUntil: 'networkidle' });
        await page.locator('main').waitFor();
        const text = await page.locator('main').innerText();
        assert(!/Resource not found|Sign in to continue/.test(text), `${route} unavailable after login`);
        if (route === '/account') {
          assert.match(text, /Signed in as Anna Lind/);
          assert.match(text, /Requests & bookings/);
          assert.match(text, /Available.*balance|Available balance|Demo wallet/i);
          assert.match(text, /Messages/);
        }
        if (route === '/create') {
          await page.getByRole('textbox', { name: 'Title', exact: true }).waitFor();
          assert.equal(await page.locator('[aria-label="Listing progress"] li').count(), 3);
          assert.equal(await page.locator('[aria-current="step"]').innerText(), '1. Your item');
          assert(await page.getByRole('button', { name: 'Choose a photo', exact: true }).isVisible());
          assert(await page.getByRole('button', { name: 'Next step →', exact: true }).isDisabled());
          for (const input of await page.locator('main input[type="file"]').all()) {
            assert.equal(await input.evaluate(el => getComputedStyle(el).clipPath), 'inset(50%)');
          }
          assert(!/Välj fil|Ingen fil är vald/.test(text));
        }
        if (route === '/requests/new') assert(await page.locator('main input').count() >= 3, 'rental-wanted form missing');
        for (const theme of ['light', 'dark']) {
          await page.evaluate(t => { document.documentElement.dataset.theme = t; }, theme);
          await page.waitForTimeout(300);
          const overflow = await page.evaluate(() => ({ width: innerWidth, scroll: document.documentElement.scrollWidth, elements: [...document.querySelectorAll('main *')].filter(el => el.getBoundingClientRect().right > innerWidth + 1).slice(0, 8).map(el => ({ tag: el.tagName, class: el.className, right: el.getBoundingClientRect().right })) }));
          assert(overflow.scroll <= overflow.width, `${route} overflow at ${width} ${theme}: ${JSON.stringify(overflow)}`);
          await page.screenshot({ path: path.join(out, `design-${width}-${route.slice(1).replace('/', '-')}-${theme}.png`) });
          results.push({ width, route, theme, status: 'PASS' });
          console.log(JSON.stringify(results.at(-1)));
        }
      }
    }
    assert.deepEqual(errors, [], 'browser runtime errors');
  } finally {
    await page.goto(base + '/login', { waitUntil: 'networkidle' }).catch(() => undefined);
    const signOut = page.getByRole('button', { name: 'Sign out', exact: true });
    if (await signOut.count()) { await signOut.click(); await page.locator('input[type="email"]').waitFor(); }
    fs.writeFileSync(path.join(out, 'design-account-results.json'), JSON.stringify({ results, errors }, null, 2));
    await context.close(); await browser.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
