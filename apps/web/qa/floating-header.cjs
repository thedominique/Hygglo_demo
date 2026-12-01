/* Isolated navigation/visual fixture. Build web first. No external API calls or writes.
 * QA_PORT=4556 QA_API_PORT=4557 PLAYWRIGHT_MODULE=/path/playwright-core CHROME_PATH=/path/chrome node apps/web/qa/floating-header.cjs
 */
const assert = require('node:assert/strict');
const http = require('node:http');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright-core');
const base = `http://127.0.0.1:${process.env.QA_PORT || 4556}`;
const apiPort = Number(process.env.QA_API_PORT || 4557);
const root = path.resolve(__dirname, '../../..');
const id = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const listings = Array.from({ length: 60 }, (_, n) => ({ id: id(n + 10), title: `Fixture ${n + 1}`, description: 'Fictional rental fixture.', category: 'tools', city: 'Stockholm', dailyPriceSek: n + 1, owner: { id: id(2), name: 'Demo owner' } }));
function catalogue(url) {
  const offset = Number(url.searchParams.get('offset') || 0), limit = Number(url.searchParams.get('limit') || 12);
  const items = listings.slice(offset, offset + limit);
  return { items, total: listings.length, nextOffset: offset + items.length < listings.length ? offset + items.length : null, cities: ['Stockholm'], nextAvailable: {}, ranking: { source: 'none', completedRentals: 0 } };
}
const api = http.createServer((req, res) => {
  assert.equal(req.method, 'GET', 'fixture never permits writes');
  const url = new URL(req.url, base);
  res.setHeader('Content-Type', 'application/json');
  if (url.pathname === '/v1/categories') return res.end(JSON.stringify({ items: [{ slug: 'tools', name: 'Tools' }] }));
  if (url.pathname === '/v1/catalogue') return res.end(JSON.stringify(catalogue(url)));
  const item = listings.find(item => url.pathname === `/v1/listings/${item.id}`);
  if (item) return res.end(JSON.stringify(item));
  res.writeHead(404); res.end('{}');
});
let web, browser, logs = '';
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
async function nav(page, width, name) {
  if (width < 1024) {
    await page.getByRole('button', { name: 'Menu', exact: true }).click();
    await page.getByRole('dialog', { name: 'Menu', exact: true }).getByRole('link', { name, exact: true }).click();
  } else await page.locator('header nav').getByRole('link', { name, exact: true }).click();
}
async function run(width, colorScheme, reducedMotion = 'no-preference') {
  const context = await browser.newContext({ viewport: { width, height: 844 }, colorScheme, reducedMotion });
  await context.route('**/*', route => {
    const request = route.request(), url = new URL(request.url());
    if (url.origin !== base) return route.abort();
    if (!url.pathname.startsWith('/api/')) return route.continue();
    assert.equal(request.method(), 'GET', 'no browser writes or AI calls');
    let json = {};
    if (url.pathname.endsWith('/auth/session')) json = { user: null };
    else if (url.pathname.endsWith('/search/config')) json = { aiAvailable: false };
    else if (url.pathname.endsWith('/catalogue')) json = catalogue(url);
    else if (url.pathname.endsWith('/favorites')) json = { items: [] };
    else return route.fulfill({ status: 404, json: { error: { code: 'fixture_unavailable', message: 'Not part of navigation fixture' } } });
    return route.fulfill({ json });
  });
  const page = await context.newPage();
  page.on('pageerror', error => console.error('Browser error:', error.message));
  page.setDefaultTimeout(15000);
  await page.goto(base + '/?sort=price-asc');
  await page.locator('#catalogue .hd-grid h3 a').first().waitFor();
  const header = page.locator('[data-site-header]');
  const height = (await header.boundingBox()).height;
  const visual = await header.evaluate(el => ({ bg: getComputedStyle(el).backgroundColor, shadow: getComputedStyle(el).boxShadow }));
  assert.equal(visual.bg, 'rgba(0, 0, 0, 0)', 'no full-width opaque strip');
  assert.equal(visual.shadow, 'none', 'no full-width separator shadow');
  await page.evaluate(() => scrollTo({ top: 900, behavior: 'instant' }));
  assert((await page.evaluate(() => scrollY)) > 200, 'actually scrolled before same-page action');
  const url = page.url(), history = await page.evaluate(() => window.history.length);
  const count = await page.locator('#catalogue .hd-grid h3 a').count();
  await nav(page, width, 'Rent');
  await page.waitForFunction(() => scrollY === 0);
  assert.equal(page.url(), url, 'same-path Rent preserves filters and hash');
  assert.equal(await page.evaluate(() => window.history.length), history, 'same-path does not add history');
  assert((await page.locator('#catalogue .hd-grid h3 a').count()) >= count, 'same-path preserves loaded cards');
  assert.equal((await header.boundingBox()).height, height, 'stable sticky height');
  await page.evaluate(() => scrollTo({ top: 800, behavior: 'instant' }));
  await nav(page, width, 'About the demo');
  await page.waitForURL('**/about');
  await page.waitForFunction(() => scrollY === 0);
  await page.evaluate(() => scrollTo({ top: 900, behavior: 'instant' }));
  assert((await page.evaluate(() => scrollY)) > 200);
  await nav(page, width, 'About the demo');
  await page.waitForFunction(() => scrollY === 0);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), 0, 'no horizontal overflow');
  // Re-enter catalogue, load multiple pages, then verify the existing return protocol unchanged.
  await page.goto(url);
  for (let n = 0; n < 10 && await page.locator('#catalogue .hd-grid h3 a').count() < 36; n++) {
    await page.evaluate(() => scrollTo({ top: document.documentElement.scrollHeight, behavior: 'instant' }));
    await delay(400);
  }
  const loaded = await page.locator('#catalogue .hd-grid h3 a').count();
  assert(loaded >= 36, `multiple catalogue pages loaded: ${loaded}`);
  const before = await page.locator('#catalogue .hd-grid h3 a').nth(28).evaluate(el => {
    scrollTo({ top: scrollY + el.getBoundingClientRect().top - 300, behavior: 'instant' });
    return { href: el.getAttribute('href'), y: scrollY, title: el.textContent };
  });
  await delay(250);
  await page.locator(`#catalogue h3 a[href="${before.href}"]`).click();
  await page.waitForURL('**' + before.href);
  await page.locator('h1').waitFor();
  await page.waitForFunction(() => scrollY === 0);
  await page.goBack();
  await page.waitForURL(url);
  await page.waitForFunction(y => Math.abs(scrollY - y) <= 4, before.y);
  assert((await page.locator('#catalogue .hd-grid h3 a').count()) >= loaded, 'Back preserves loaded cards');
  assert.equal(page.url(), url, 'Back preserves filters');
  await delay(600); // Let native/Next restoration settle before beginning a second navigation.
  await page.evaluate(y => scrollTo({ top: y, behavior: 'instant' }), before.y);
  await delay(200);
  await page.locator(`#catalogue h3 a[href="${before.href}"]`).click();
  await page.waitForURL('**' + before.href);
  await delay(600);
  await page.getByRole('link', { name: /Back to the catalogue/ }).first().waitFor();
  await page.getByRole('link', { name: /Back to the catalogue/ }).first().click();
  await page.waitForURL(url);
  await page.waitForFunction(y => Math.abs(scrollY - y) <= 4, before.y);
  if (process.env.QA_SCREENSHOT_DIR) await page.screenshot({ path: path.join(process.env.QA_SCREENSHOT_DIR, `header-${width}-${colorScheme}.png`) });
  console.log(`PASS floating header ${width}px ${colorScheme} ${reducedMotion}: same-page top, new route top, browser/link Back filters/cards/scroll, transparent stable header, no overflow`);
  await context.close();
}
(async () => {
  await new Promise(resolve => api.listen(apiPort, '127.0.0.1', resolve));
  web = spawn(process.execPath, [path.join(root, 'node_modules/next/dist/bin/next'), 'start', '--hostname', '127.0.0.1', '--port', new URL(base).port], { cwd: path.join(root, 'apps/web'), env: { ...process.env, API_BASE_URL: `http://127.0.0.1:${apiPort}`, NEXT_TELEMETRY_DISABLED: '1' }, stdio: ['ignore', 'pipe', 'pipe'] });
  web.stdout.on('data', data => { logs += data; }); web.stderr.on('data', data => { logs += data; });
  try {
    for (let n = 0; !logs.includes('Ready in') && n < 100; n++) await delay(100);
    assert(logs.includes('Ready in'), logs);
    browser = await chromium.launch({ executablePath: process.env.CHROME_PATH, headless: true });
    for (const width of [390, 768, 1280]) for (const scheme of ['light', 'dark']) await run(width, scheme);
    await run(390, 'light', 'reduce');
    if (process.env.QA_STICKY_AI === '1') {
      const child = spawn(process.execPath, [path.join(__dirname, 'sticky-ai-navigation.cjs')], { env: { ...process.env, QA_BASE: base }, stdio: 'inherit' });
      assert.equal(await new Promise(resolve => child.on('exit', resolve)), 0, 'existing sticky AI state/focus regression');
    }
  } finally {
    if (logs.includes('Error')) console.error(logs);
    await browser?.close(); web?.kill('SIGTERM'); api.close(); api.closeAllConnections();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
