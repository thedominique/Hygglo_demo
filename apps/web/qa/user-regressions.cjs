/* User-facing regression fixtures, NOT live payment/DB/AI verification.
 * npm run test:regression -w @demo/web builds and runs this + the focused units.
 * Requires playwright-core (or PLAYWRIGHT_MODULE=/absolute/module/path) and a
 * Playwright browser (or CHROME_PATH=/absolute/chrome/path). No running server.
 * QA_PORT=4506 QA_API_PORT=4507 QA_WIDTHS=390,1280 override local defaults.
 * All browser APIs are fixtures; unknown requests/mutations fail closed. The
 * server can only read this loopback fixture, never the real API or database.
 */
const assert = require('node:assert/strict');
const http = require('node:http');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const root = path.resolve(__dirname, '../../..');
const base = `http://127.0.0.1:${process.env.QA_PORT || 4506}`;
const owner = { id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', name: 'Fixture Owner', email: 'owner@demo.example' };
const renter = { id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', name: 'Fixture Renter', email: 'renter@demo.example' };
// Nonzero history is intentional: omitting it would miss the former detail-page score renderer.
const listing = { id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', title: 'Regression drill', description: 'Fictional cordless drill for isolated UI tests.', category: 'tools', city: 'Stockholm', dailyPriceSek: 200, owner, rentalHistory: { completedRentals: 7, trustScore: 92 } };
const related = { ...listing, id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd', title: 'Related regression drill', rentalHistory: { completedRentals: 0, trustScore: 50 } };
const categories = [{ slug: 'tools', name: 'Tools' }];
const catalogue = { items: [listing], total: 1, nextOffset: null, cities: ['Stockholm'], nextAvailable: {}, ranking: { source: 'none', completedRentals: 0 } };
const violations = [], results = [];
const fs = require('node:fs');
let fatal = null;
let browser, preview, logs = '';
const json = (res, value, status = 200) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(value)); };
const api = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://fixture');
  if (req.method === 'GET') {
    if (url.pathname === '/v1/categories') return json(res, { items: categories });
    if (url.pathname === '/v1/catalogue') return json(res, catalogue);
    if (url.pathname === '/v1/listings') return json(res, { items: [listing, related], total: 2 });
    if (url.pathname === `/v1/listings/${listing.id}`) return json(res, listing);
    // About's manual checklist links to this seeded example; Next may prefetch it.
    if (url.pathname === '/v1/listings/7b1f3a52-0c1e-4a57-9a6e-1d1c0b2a0001') return json(res, { ...listing, id: url.pathname.split('/').at(-1) });
  }
  violations.push(`server ${req.method} ${url.pathname}`);
  json(res, { error: { code: 'qa_blocked', message: 'Unmocked server request blocked' } }, 501);
});
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
async function listen() {
  await new Promise((resolve, reject) => { api.once('error', reject); api.listen(Number(process.env.QA_API_PORT || 4507), '127.0.0.1', resolve); });
  preview = spawn(process.execPath, [path.join(root, 'node_modules/next/dist/bin/next'), 'start', '--hostname', '127.0.0.1', '--port', new URL(base).port], {
    cwd: path.join(root, 'apps/web'), env: { ...process.env, API_BASE_URL: `http://127.0.0.1:${api.address().port}`, NEXT_TELEMETRY_DISABLED: '1' }, stdio: ['ignore', 'pipe', 'pipe'],
  });
  const capture = chunk => { logs = (logs + chunk).slice(-12000); };
  preview.stdout.on('data', capture); preview.stderr.on('data', capture);
  preview.on('error', capture);
  const deadline = Date.now() + 20000;
  while (Date.now() < deadline) {
    if (preview.exitCode !== null) throw new Error(`Preview exited ${preview.exitCode}: ${logs}`);
    try { if (/Ready in/.test(logs) && (await fetch(base + '/healthz', { signal: AbortSignal.timeout(1000) })).ok) return; } catch {}
    await delay(100);
  }
  throw new Error('Preview did not become healthy within 20 seconds');
}
async function fixture(width) {
  const context = await browser.newContext({ viewport: { width, height: 1000 }, reducedMotion: 'reduce', serviceWorkers: 'block' });
  let identity = renter;
  const errors = [], queries = [], mutations = [], impressions = [];
  await context.route('**/*', async route => {
    const req = route.request(), url = new URL(req.url());
    // Fonts are decorative: serve an empty local response, never contact Google.
    if (url.hostname === 'fonts.googleapis.com' || url.hostname === 'fonts.gstatic.com') return route.fulfill({ contentType: 'text/css', body: '' });
    if (url.origin !== base) { violations.push(`external browser request ${url.origin}${url.pathname}`); return route.abort('blockedbyclient'); }
    if (!url.pathname.startsWith('/api/')) return route.continue();
    const reply = (value, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(value) });
    if (!['GET', 'HEAD'].includes(req.method())) {
      mutations.push(`${req.method()} ${url.pathname}`);
      violations.push(mutations.at(-1));
      return reply({ error: { code: 'qa_blocked', message: 'All mutations blocked' } }, 501);
    }
    const endpoint = url.pathname.replace('/api/market', '');
    if (endpoint === '/auth/session') return reply({ user: identity });
    if (endpoint === '/catalogue') { queries.push(url.toString()); return reply(catalogue); }
    if (endpoint === '/search/config') return reply({ aiAvailable: false });
    if (endpoint === '/profile-location') return reply({ manualCity: null, deviceCity: null, city: null, source: 'none', confidence: 'none', evidenceCount: 0, mismatch: false, cities: ['Stockholm'] });
    if (endpoint === '/recommendation-stats') return reply({ error: { code: 'unavailable', message: 'Private outcomes unavailable in this fixture' } }, 503);
    if (endpoint === '/my-listings') return reply({ ...catalogue, items: [] , total: 0 });
    if (endpoint === `/listings/${listing.id}/availability`) return reply({ listingId: listing.id, owner, today: '2026-12-01', maxDate: '2027-03-01', blocked: [{ startDate: '2026-12-03', endDate: '2026-12-03' }], checkoutAvailable: true, checkoutMaxTotalSek: 1000 });
    if (endpoint === '/wallet') return reply({ balanceOre: 0, entries: [], payouts: [], payoutAvailable: false, maxPayoutOre: 100000 });
    if (['/favorites', '/bookings', '/notifications'].includes(endpoint)) return reply({ items: [] });
    violations.push(`browser ${req.method()} ${url.pathname}`);
    return reply({ error: { code: 'qa_blocked', message: 'Unmocked request blocked' } }, 501);
  });
  const page = await context.newPage(); page.setDefaultTimeout(7000);
  page.on('pageerror', error => errors.push(error.message));
  const go = route => page.goto(base + route, { waitUntil: 'networkidle' });
  const panel = page.getByRole('complementary', { name: 'Booking', exact: true });
  const dialog = page.getByRole('dialog');
  const day = number => panel.getByRole('button', { name: new RegExp(`^.* ${number} Dec 2026,`) });
  const detail = async () => { await go('/listings/' + listing.id); await panel.getByRole('table').waitFor(); };
  return { context, page, panel, dialog, day, go, detail, errors, queries, mutations, owner: () => { identity = owner; }, identity: user => { identity = user; } };
}
async function run(width) {
  const f = await fixture(width), { page, panel, dialog, day } = f;
  const check = async (name, fn) => {
    try { await fn(); results.push({ width, name, status: 'PASS' }); }
    catch (error) { results.push({ width, name, status: 'FAIL', error: error.message }); }
    console.log(JSON.stringify(results.at(-1)));
  };
  try {
    await check('no scores or save hearts: catalogue, detail, related cards, profile and tooltips signed out and in', async () => {
      const assertClean = async label => {
        // Inspect all DOM text/accessible attributes, not just visible text: a hidden tooltip must not leak a score either.
        const dom = await page.locator('main').evaluate(el => [el.textContent, ...Array.from(el.querySelectorAll('*')).flatMap(n => ['aria-label', 'title', 'data-tooltip'].map(a => n.getAttribute(a) || ''))].join(' '));
        assert.doesNotMatch(dom, /(?:rental[- ]history|history|trust|ranking)\s+score|New\s*·\s*neutral history|\b(?:50|92)\s*\/\s*100\b|\b7 completed rentals\b/i, label);
        assert.equal(await page.locator('main .rental-history, main [class*="heart"], main [data-lucide="heart"]').count(), 0, label);
        // Profile has a legitimate Save city form, unrelated to saving listings.
        const saveButtons = page.locator('main').getByRole('button', { name: /save|saved items|favo[u]?rite/i });
        const names = await saveButtons.allTextContents();
        assert.deepEqual(names.filter(name => !/^Save city$/.test(name.trim())), [], label);
        assert.equal(await page.locator('main [aria-label="About rental history"]').count(), 0, label);
      };
      for (const [name, identity] of [['signed-out', null], ['signed-in', renter]]) {
        f.identity(identity);
        await f.go('/'); await page.locator('.hd-grid .hd-card').first().waitFor();
        await assertClean(`${name} catalogue`);
        await f.detail();
        await page.getByRole('link', { name: related.title, exact: true }).waitFor();
        await assertClean(`${name} detail and related cards`);
        if (process.env.QA_SCREENSHOT_DIR) {
          fs.mkdirSync(process.env.QA_SCREENSHOT_DIR, { recursive: true });
          await page.screenshot({ path: path.join(process.env.QA_SCREENSHOT_DIR, `no-scores-${name}-${width}.png`), fullPage: true });
        }
        await f.go('/account'); await assertClean(`${name} profile`);
      }
      f.identity(renter);
      await f.go('/about');
      assert.doesNotMatch(await page.locator('#recommendations').innerText(), /\b\d+\s*\/\s*100\b|50\s*\+\s*50|60%|40%|85%|15%/);
      await page.evaluate(() => {
        const key = 'demo-tour:v1';
        localStorage.setItem(key, JSON.stringify({ v: 1, status: 'active', step: 13, inviteDismissed: true }));
        dispatchEvent(new StorageEvent('storage', { key }));
      });
      const tour = page.locator('section[aria-labelledby="demo-tour-title"]');
      assert.equal(await tour.count(), 0, 'stored active progress remains hidden until explicitly opened');
      if (width >= 1024) {
        await page.locator('[data-tour-menu-trigger]:visible').first().click();
        await page.locator('details[open] [data-tour-menu-item]').click();
      } else {
        await page.getByRole('button', { name: /^Menu/ }).click();
        await page.locator('dialog[open] [data-tour-menu-item]').click();
      }
      await tour.waitFor();
      assert.match(await tour.innerText(), /no ranking scores are shown/i);
      await tour.getByRole('button', { name: 'Finish', exact: true }).click();
    });
    await check('catalogue: Any dates, one disclaimer, result-header Sort, no duplicate currency/demo labels', async () => {
      await f.go('/'); await page.locator('.hd-grid .hd-card').first().waitFor();
      if (width < 768) await page.getByRole('button', { name: 'Open search', exact: true }).click();
      await page.getByRole('button', { name: 'When: Any dates', exact: true }).filter({ visible: true }).waitFor();
      assert.equal(await page.locator('.demo-catalogue-notice').count(), 1);
      assert.equal(await page.locator('.results-summary #catalogue-sort').count(), 1);
      assert.equal(await page.locator('#catalogue-sort').inputValue(), 'recommended');
      assert.doesNotMatch(await page.locator('main').innerText(), /Prices in SEK/);
      assert.doesNotMatch(await page.locator('.hd-grid').innerText(), /\bDemo\b/);
      for (const url of [page.url(), ...f.queries]) {
        assert.equal(new URL(url).searchParams.has('startDate'), false);
        assert.equal(new URL(url).searchParams.has('endDate'), false);
      }
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    });
    await check('listing: removed standalone Swish link and explanatory payment paragraph stay absent', async () => {
      await f.detail();
      const main = page.locator('main');
      assert.equal(await main.locator('a[href="/swish"]').count(), 0);
      assert.doesNotMatch(await main.innerText(), /Standalone Swish test lab|Pay with demo balance or the Swish test simulator|Try separate payment and payout success\/error scenarios/);
      assert.equal(await page.getByRole('heading', { name: listing.title, exact: true }).count(), 1);
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    });
    await check('dates: no preset, keyboard first click gives one day, later click gives two days, blocked stays disabled', async () => {
      await f.detail();
      assert.equal(await panel.getByRole('button', { name: 'Request to rent', exact: true }).count(), 0);
      assert.equal(await panel.getByText(/^(Date|Start|End)$/).count(), 0);
      assert(await day(3).isDisabled());
      await day(1).focus(); await page.keyboard.press('Enter');
      assert(await panel.getByRole('button', { name: 'Request to rent', exact: true }).isEnabled());
      assert.match(await panel.innerText(), /×\s*1 day/);
      assert.equal(await panel.getByText('Date', { exact: true }).count(), 1);
      assert.equal(await panel.getByText(/^(Start|End)$/).count(), 0);
      await day(2).click(); assert.match(await panel.innerText(), /×\s*2 days/);
      assert.equal(await panel.getByText(/^(Start|End)$/).count(), 2);
      assert.equal(await panel.getByText('Date', { exact: true }).count(), 0);
      assert.doesNotMatch(await panel.innerText(), /Renter booking fee|Use my balance|Total to pay/);
      assert.equal(f.mutations.length, 0);
    });
    await check('checkout: Escape restores focus, reduced motion and closing never sends payment', async () => {
      await f.detail(); await day(1).click();
      const trigger = panel.getByRole('button', { name: 'Request to rent', exact: true });
      await trigger.click(); await dialog.getByRole('heading', { name: 'Choose payment', exact: true }).waitFor();
      const swish = dialog.getByRole('button', { name: 'Swish', exact: true });
      assert(await swish.isVisible()); assert.equal(await swish.getAttribute('aria-pressed'), 'false');
      const pay = dialog.locator('[data-payment-submit]');
      assert.equal(await pay.getAttribute('aria-label'), 'Pay'); assert(await pay.isDisabled());
      assert.equal(await pay.locator('[data-brand-logo], [data-wallet-icon]').count(), 0);
      assert.equal(await dialog.evaluate(el => getComputedStyle(el).animationName), 'none');
      await page.keyboard.press('Tab'); assert(await dialog.evaluate(el => el.contains(document.activeElement)));
      await page.keyboard.press('Escape');
      // An unfinished payment asks for confirmation first; an unsubmitted draft has no backend payment to cancel.
      const confirm = page.getByRole('alertdialog');
      await confirm.getByRole('heading', { name: 'Cancel payment and close?', exact: true }).waitFor();
      assert.match(await confirm.innerText(), /No payment has been started/);
      assert(await dialog.isVisible());
      await confirm.getByRole('button', { name: 'Cancel and close', exact: true }).click(); await dialog.waitFor({ state: 'hidden' });
      // Responsive checkout returns focus to the sticky CTA on small screens.
      const returnTarget = width < 1024 ? page.locator('.hd-mbar').getByRole('button', { name: 'Request to rent', exact: true }) : trigger;
      await page.waitForFunction(el => el === document.activeElement, await returnTarget.elementHandle(), { timeout: 3000 });
      assert.equal(f.mutations.length, 0);
    });
    await check('no chats: owner has no contact actions and old chat routes lead to account requests', async () => {
      await f.detail();
      const ownerSection = page.getByRole('region', { name: 'Listing owner', exact: true });
      assert.equal(await ownerSection.getByRole('button', { name: /Message|Contact/ }).count(), 0);
      assert.equal(await page.locator('a[href="/messages"], a[href="/requests/inbox"]').count(), 0);
      for (const route of ['/messages', '/messages/' + listing.id, '/requests/inbox']) {
        await f.go(route); assert.equal(new URL(page.url()).pathname, '/account/requests');
      }
    });
    await check('listing owner: no Save heart beside owner and no own-listing favorite control', async () => {
      f.owner(); await f.detail();
      await page.getByRole('link', { name: 'Edit listing', exact: true }).waitFor();
      const ownerSection = page.getByRole('region', { name: 'Listing owner', exact: true });
      assert.equal(await ownerSection.getByRole('button', { name: /Save|saved items/i }).count(), 0);
      assert.equal(await page.getByRole('button', { name: `Save ${listing.title}`, exact: true }).count(), 0);
      assert.equal(await page.getByRole('button', { name: `Remove ${listing.title} from saved items`, exact: true }).count(), 0);
      assert.equal(f.mutations.length, 0);
    });
    await check('fixture isolation: no unexpected APIs, external requests or browser exceptions', async () => {
      assert.deepEqual(f.errors, []); assert.deepEqual(violations, []); assert.deepEqual(f.mutations, []);
    });
  } finally { await f.context.close(); }
}
// Machine-readable outcome for qa/record-regression.cjs. Written on success AND failure; cases never reached stay not_run.
function writeReport() {
  if (!process.env.QA_REPORT_OUT) return;
  try {
    const widths = (process.env.QA_WIDTHS || '390,1280').split(',').map(Number);
    const cases = results.map(r => ({ name: r.name, viewport: r.width, status: r.status === 'PASS' ? 'passed' : 'failed', error: r.error ? r.error.replace(/https?:\/\/\S+/g, '[url]').replace(/(?:\/[\w.@~+-]+){2,}/g, '[path]').slice(0, 240) : null }));
    // Widths that never ran or stopped early: record planned-but-missing cases as not_run using the first complete width's names.
    const names = [...new Set(results.map(r => r.name))];
    for (const width of widths) for (const name of names) if (!results.some(r => r.width === width && r.name === name)) cases.push({ name, viewport: width, status: 'not_run', error: null });
    for (const violation of violations) cases.push({ name: 'fail-closed guard: ' + violation.replace(/https?:\/\/\S+/g, '[url]'), viewport: null, status: 'failed', error: 'Unmocked request attempted' });
    fs.writeFileSync(process.env.QA_REPORT_OUT, JSON.stringify({ fatal, cases }, null, 2));
  } catch (error) { console.error('report write failed', error.message); }
}
(async () => {
  try {
    await listen();
    const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright-core');
    browser = await chromium.launch({ executablePath: process.env.CHROME_PATH, headless: true });
    for (const width of (process.env.QA_WIDTHS || '390,1280').split(',').map(Number)) await run(width);
    console.log(`User regressions: ${results.filter(r => r.status === 'PASS').length}/${results.length} passed (isolated mocked responses, not live services).`);
    if (results.some(r => r.status === 'FAIL')) process.exitCode = 1;
  } catch (error) { console.error(error); console.error(logs); process.exitCode = 1; fatal = String(error && error.message || error).replace(/https?:\/\/\S+/g, '[url]').replace(/(?:\/[\w.@~+-]+){2,}/g, '[path]').slice(0, 200); }
  finally {
    writeReport();
    await browser?.close();
    if (preview && preview.exitCode === null) {
      const exited = once(preview, 'exit'); preview.kill('SIGTERM');
      await Promise.race([exited, delay(3000)]);
      if (preview.exitCode === null) { preview.kill('SIGKILL'); await exited; }
    }
    if (api.listening) await new Promise(resolve => api.close(resolve));
  }
})();
