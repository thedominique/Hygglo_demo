/* Read-only design-system/browser regression. No account or payment mutations.
 * PLAYWRIGHT_MODULE=/path/to/playwright-core CHROME_PATH=/path/to/chrome node apps/web/qa/design-system.cjs
 * QA_PHOTOS_ONLY=1 verifies the independently released detail-gallery hotfix.
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright-core');
const base = process.env.QA_BASE || 'https://dominique-hygglo-demo.fly.dev';
const out = process.env.QA_OUTPUT || path.join(__dirname, 'output');
const photosOnly = process.env.QA_PHOTOS_ONLY === '1';
const results = [];
fs.mkdirSync(out, { recursive: true });
const listing = '/listings/7b1f3a52-0c1e-4a57-9a6e-1d1c0b2a0001';
(async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH, headless: true });
  try {
    for (const width of [390, 768, 1280]) {
      const context = await browser.newContext({ viewport: { width, height: 1000 }, isMobile: width < 640, hasTouch: width < 1024, reducedMotion: 'reduce' });
      await context.route('**/api/**', route => ['GET', 'HEAD'].includes(route.request().method()) ? route.continue() : route.abort('blockedbyclient'));
      const page = await context.newPage();
      page.setDefaultTimeout(10000);
      const errors = [];
      page.on('pageerror', error => errors.push(`${page.url()}: ${error.message}`));
      const go = route => page.goto(base + route, { waitUntil: 'networkidle' });
      const overflow = async () => assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'horizontal page overflow');
      const test = async (name, run) => {
        try { const detail = await run(); results.push({ width, name, status: 'PASS', detail }); }
        catch (error) { results.push({ width, name, status: 'FAIL', error: error.message }); }
        console.log(JSON.stringify(results.at(-1)));
      };
      await test('detail photos load above description and controls change photo without navigation', async () => {
        await go(listing);
        const gallery = page.locator('article [aria-roledescription="carousel"]').first();
        await gallery.waitFor();
        const image = gallery.locator('img');
        await image.scrollIntoViewIfNeeded();
        await page.waitForFunction(() => { const image = document.querySelector('article [aria-roledescription="carousel"] img'); return image && image.complete && image.naturalWidth > 0; });
        assert.match(await image.getAttribute('alt'), /illustrative demo photo/i);
        const before = await image.getAttribute('src');
        await gallery.getByRole('button', { name: /^Show photo 2 / }).click();
        assert.notEqual(await image.getAttribute('src'), before);
        await page.waitForFunction(() => { const image = document.querySelector('article [aria-roledescription="carousel"] img'); return image && image.complete && image.naturalWidth > 0; });
        assert.equal(new URL(page.url()).pathname, listing);
        const imageBox = await gallery.boundingBox(), description = await page.locator('article .detail-description, article p[class*="description"]').first().boundingBox();
        assert(imageBox && description && imageBox.y < description.y, 'gallery must precede item description');
        await overflow();
        await page.screenshot({ path: path.join(out, `design-${width}-listing-light.png`), fullPage: true });
        return { image: await image.getAttribute('src'), top: imageBox.y };
      });
      if (!photosOnly) {
        await test('catalogue uses supplied classes and responsive grid', async () => {
          await go('/');
          await page.locator('.hd-grid article').first().waitFor();
          const columns = await page.locator('.hd-grid').first().evaluate(el => getComputedStyle(el).gridTemplateColumns.split(' ').length);
          assert.equal(columns, width < 640 ? 1 : width < 1024 ? 2 : 3);
          assert.equal(await page.getByRole('button', { name: /Show all categories|Show fewer categories/i }).count(), 0);
          const card = page.locator('.hd-grid article').first();
          assert.doesNotMatch(await card.innerText(), /Fictional/);
            assert.match(await page.locator('.demo-catalogue-notice').innerText(), /Demo catalogue — fictional items and illustrative photos\. No real money moves\./);
          assert.doesNotMatch(await card.innerText(), /Illustrative demo photos|1 \/ [2-5]/);
          const image = card.locator('img').first();
          assert.match(await image.getAttribute('alt'), /illustrative demo photo/i);
          await overflow();
          await page.screenshot({ path: path.join(out, `design-${width}-catalogue-light.png`), fullPage: true });
          return { columns, cards: await page.locator('.hd-grid article').count() };
        });
        await test('navigation matches desktop pill or mobile menu and restores focus', async () => {
          if (width >= 1024) {
            await page.locator('header .hd-nav').waitFor();
            assert(await page.locator('header .hd-nav').getByRole('link', { name: 'Rent', exact: true }).isVisible());
            assert(await page.locator('header .hd-nav').getByRole('link', { name: 'Create listing', exact: true }).isVisible());
            assert(await page.locator('header .hd-nav').getByRole('link', { name: 'Log in', exact: true }).isVisible());
          } else {
            const opener = page.getByRole('button', { name: /^Menu(?:,|$)/ });
            await opener.click();
            const menu = page.getByRole('dialog', { name: 'Menu', exact: true });
            await menu.waitFor();
            assert(await menu.getByRole('link', { name: 'About the demo', exact: true }).isVisible());
            assert(await menu.getByRole('link', { name: 'Create listing', exact: true }).isVisible());
            await page.keyboard.press('Escape');
            await menu.waitFor({ state: 'hidden' });
            assert(await opener.evaluate(el => el === document.activeElement));
          }
        });
        await test('light and dark catalogue/detail/about have no overflow or invisible page body', async () => {
          for (const route of ['/', listing, '/about']) {
            await go(route);
            await page.evaluate(() => { document.documentElement.dataset.theme = 'dark'; });
            await overflow();
            const colors = await page.locator('body').evaluate(el => ({ ink: getComputedStyle(el).color, bg: getComputedStyle(el).backgroundColor }));
            assert.notEqual(colors.ink, colors.bg);
            assert((await page.locator('main').innerText()).length > 100, 'missing main content');
            const shot = route === '/' ? 'catalogue' : route === '/about' ? 'about' : 'listing';
            await page.screenshot({ path: path.join(out, `design-${width}-${shot}-dark.png`), fullPage: true });
          }
        });
      }
      await test('no browser runtime errors', async () => assert.deepEqual(errors, []));
      await context.close();
    }
  } finally { await browser.close(); }
  fs.writeFileSync(path.join(out, photosOnly ? 'detail-photo-results.json' : 'design-results.json'), JSON.stringify(results, null, 2));
  if (results.some(result => result.status === 'FAIL')) process.exitCode = 1;
})().catch(error => { console.error(error); process.exitCode = 1; });
