/* Scoped progressive-form motion QA. All mutations and private reads are browser
 * fixtures; Next's public reads use a fail-closed loopback API. No real uploads,
 * AI, bookings or payments. Runs dev --webpack (supports symlinked node_modules).
 * Set QA_PRODUCTION=1 to use an existing production build via next start.
 * PLAYWRIGHT_MODULE=/path/to/playwright-core CHROME_PATH=/path/to/chrome node this-file
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { spawn } = require('node:child_process');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright-core');
const root = path.resolve(__dirname, '../../..');
// Read-only alternate built application; artifacts always stay in this checkout.
const serverRoot = process.env.QA_ROOT ? path.resolve(process.env.QA_ROOT) : root;
if (process.env.QA_ROOT && process.env.QA_PRODUCTION !== '1') throw Error('QA_ROOT requires QA_PRODUCTION=1: never rebuild another checkout');
const out = process.env.QA_OUTPUT || path.join(root, '.local/progressive-form-motion');
const port = Number(process.env.QA_PORT || 4930), apiPort = Number(process.env.QA_API_PORT || 4931);
const base = `http://127.0.0.1:${port}`;
const user = { id: '10000000-0000-4000-8000-000000000001', name: 'Motion Fixture', email: 'motion@example.test' };
const owner = { id: '10000000-0000-4000-8000-000000000002', name: 'Fixture Owner', email: 'owner@example.test' };
const listingId = '20000000-0000-4000-8000-000000000001', bookingId = '30000000-0000-4000-8000-000000000001';
const listing = { id: listingId, title: 'Fictional drill', description: 'A fictional drill used only for motion QA.', category: 'tools', city: 'Stockholm', dailyPriceSek: 100, owner: user, revision: 1, hasPhoto: false, photoCount: 0, availableFrom: null, availableUntil: null };
const categories = { items: [{ slug: 'tools', name: 'Tools' }] };
const date = days => new Date(Date.now() + days * 86400000).toISOString().slice(0, 10);
const booking = { id: bookingId, listingId, listingTitle: listing.title, renter: user, owner, startDate: date(1), endDate: date(2), note: 'Fictional original note', days: 2, dailyPriceSek: 100, totalPriceSek: 200, status: 'pending_approval', paymentStatus: 'paid', environment: 'mss', payment: null, financialPolicyVersion: 'original-source-v1', refundPreference: 'original', totalOre: 20000, walletAppliedOre: 0, swishAmountOre: 20000, walletReturnedOre: 0, fundingSource: 'swish', ownerCredited: false, approvedAt: null, holdExpiresAt: new Date(Date.now() + 86400000).toISOString(), createdAt: new Date().toISOString(), replacesBookingId: null, replacementBookingId: null };
const errors = [], records = [];
let web, browser, logs = '';
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const api = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://fixture');
  res.setHeader('Content-Type', 'application/json');
  if (req.method !== 'GET') { errors.push(`server mutation ${req.method} ${req.url}`); res.statusCode = 501; return res.end('{}'); }
  if (url.pathname === '/v1/categories') return res.end(JSON.stringify(categories));
  if (url.pathname === `/v1/listings/${listingId}`) return res.end(JSON.stringify(listing));
  if (url.pathname === '/v1/catalogue') return res.end(JSON.stringify({ items: [], total: 0, cities: [], nextOffset: null }));
  res.statusCode = 404; res.end('{"error":{"code":"fixture","message":"Offline fixture"}}');
});
async function start() {
  fs.mkdirSync(out, { recursive: true });
  await new Promise(resolve => api.listen(apiPort, '127.0.0.1', resolve));
  web = spawn(process.execPath, [path.join(serverRoot, 'node_modules/next/dist/bin/next'), ...(process.env.QA_PRODUCTION === '1' ? ['start'] : ['dev', '--webpack']), '--hostname', '127.0.0.1', '--port', String(port)], { cwd: path.join(serverRoot, 'apps/web'), env: { ...process.env, API_BASE_URL: `http://127.0.0.1:${apiPort}`, NEXT_TELEMETRY_DISABLED: '1' }, stdio: ['ignore', 'pipe', 'pipe'] });
  web.stdout.on('data', c => { logs += c; }); web.stderr.on('data', c => { logs += c; });
  for (let i = 0; i < 150; i++) {
    if (web.exitCode !== null) throw Error(logs);
    try { if ((await fetch(base + '/healthz')).ok) return; } catch {}
    await sleep(200);
  }
  throw Error('Next did not start: ' + logs);
}
async function fixture(width, reducedMotion) {
  const context = await browser.newContext({ viewport: { width, height: 1000 }, reducedMotion, serviceWorkers: 'block' });
  const mutations = [];
  await context.route('**/*', async route => {
    const request = route.request(), url = new URL(request.url());
    const reply = (json, status = 200) => route.fulfill({ json, status });
    if (/^fonts\.(googleapis|gstatic)\.com$/.test(url.hostname)) return route.fulfill({ contentType: 'text/css', body: '' });
    if (url.origin !== base) { errors.push(`external ${url.href}`); return route.abort(); }
    if (!url.pathname.startsWith('/api/')) return route.continue();
    const ep = url.pathname.replace('/api/market', '');
    if (request.method() === 'POST' && ep === '/listings/suggestions') { mutations.push(ep); return reply({ description: listing.description, category: 'tools', dailyPriceSek: 100, source: 'title' }); }
    if (request.method() !== 'GET') { errors.push(`unexpected mutation ${request.method()} ${ep}`); return reply({ error: { code: 'blocked', message: 'QA blocks mutations' } }, 501); }
    if (ep === '/auth/session') return reply({ user });
    if (ep === `/listings/${listingId}/edit`) return reply(listing);
    if (ep === `/bookings/${bookingId}`) return reply(booking);
    if (ep === `/listings/${listingId}/availability`) return reply({ listingId, owner, blocked: [], today: date(0), maxDate: date(365), dailyPriceSek: 100, checkoutAvailable: true, checkoutMaxTotalSek: 1000 });
    if (ep === '/wallet') return reply({ balanceOre: 50000, entries: [], payouts: [], payoutAvailable: false, maxPayoutOre: 100000 });
    if (ep === '/profile-location') return reply({ manualCity: null, deviceCity: null, city: null, source: 'none', confidence: 'none', evidenceCount: 0, mismatch: false, cities: [] });
    if (ep === '/notifications' || ep === '/bookings' || ep === '/conversations') return reply({ items: [] });
    return reply({ error: { code: 'fixture', message: 'Offline fixture' } }, 404);
  });
  const page = await context.newPage(); page.setDefaultTimeout(20000);
  page.on('pageerror', e => errors.push(e.message));
  return { context, page, mutations, width, reducedMotion };
}
// Sample actual mounted geometry each frame, including the following content's
// document coordinate. This rejects opacity-only reveals over a layout jump.
async function recordMotion(f, name, target, following, trigger) {
  await f.page.evaluate(({ target, following }) => {
    window.__motion = [];
    window.__motionRunning = true;
    const start = performance.now();
    function sample() {
      const e = document.querySelector(target), after = document.querySelector(following);
      window.__motion.push({ t: performance.now() - start, height: e?.getBoundingClientRect().height ?? 0, after: after ? after.getBoundingClientRect().top + scrollY : null, opacity: e ? getComputedStyle(e).opacity : '0', keepHeight: document.querySelector('[class*=photoField] > [data-open]')?.getBoundingClientRect().height ?? 0 });
      if (window.__motionRunning) requestAnimationFrame(sample);
    }
    sample();
  }, { target, following });
  await trigger();
  await f.page.waitForTimeout(450);
  const samples = await f.page.evaluate(() => { window.__motionRunning = false; return window.__motion; });
  const start = samples[0].height, end = samples.at(-1).height;
  assert(Math.abs(start - end) > 10, `${name}: actual layout must change`);
  const intermediate = samples.filter(s => s.height > Math.min(start, end) + 1 && s.height < Math.max(start, end) - 1);
  const before = samples[0].after, after = samples.at(-1).after;
  if (f.reducedMotion === 'no-preference') {
    assert(intermediate.length >= 2, `${name}: no mid-animation height frames: ${JSON.stringify(samples)}`);
    assert(samples.some(s => s.after > Math.min(before, after) + 1 && s.after < Math.max(before, after) - 1), `${name}: following layout must move progressively`);
  } else {
    assert.equal(intermediate.length, 0, `${name}: reduced motion should be immediate`);
  }
  if (name.startsWith('replacement gallery')) {
    const first = samples[0].keepHeight, last = samples.at(-1).keepHeight;
    assert(Math.abs(first - last) > 10, 'Keep current photos must change layout');
    const middle = samples.filter(s => s.keepHeight > Math.min(first, last) + 1 && s.keepHeight < Math.max(first, last) - 1);
    assert(f.reducedMotion === 'reduce' ? middle.length === 0 : middle.length >= 2, 'Keep current photos respects motion settings');
  }
  records.push({ width: f.width, motion: f.reducedMotion, name, frames: samples.length, intermediate: intermediate.length, start, end, followingStart: before, followingEnd: after, samples });
  console.log('PASS', f.width, f.reducedMotion, name, `intermediate=${intermediate.length}`);
}
async function clickDom(page, selector) { await page.evaluate(selector => document.querySelector(selector).click(), selector); }
async function hiddenDateSafety(page, selector) {
  assert.deepEqual(await page.locator(selector).evaluateAll(inputs => inputs.map(input => ({ disabled: input.disabled, invalid: input.willValidate && !input.validity.valid, inert: !!input.closest('[inert]') }))), [{ disabled: true, invalid: false, inert: true }, { disabled: true, invalid: false, inert: true }]);
  await page.locator(selector).first().evaluate(input => input.focus());
  assert(!await page.locator(selector).first().evaluate(input => input === document.activeElement), 'hidden required date must not focus');
}
async function shot(f, name) {
  const invite = f.page.getByRole('button', { name: 'Dismiss tour invitation', exact: true });
  if (await invite.count()) await invite.click();
  const geometry = await f.page.evaluate(() => ({ viewport: innerWidth, scrollWidth: document.documentElement.scrollWidth, hiddenFiles: [...document.querySelectorAll('input[type=file]')].map(e => ({ width: e.getBoundingClientRect().width, padding: getComputedStyle(e).padding })), overflowing: [...document.querySelectorAll('body *')].filter(e => { const r = e.getBoundingClientRect(); return r.width && (r.right > innerWidth + 1 || r.left < -1); }).map(e => { const r = e.getBoundingClientRect(), s = getComputedStyle(e); return { tag: e.tagName, className: e.className, text: e.textContent?.slice(0, 80), x: r.x, right: r.right, width: r.width, display: s.display, widthStyle: s.width, minWidth: s.minWidth, grid: s.gridTemplateColumns, padding: s.padding, overflow: s.overflow, boxSizing: s.boxSizing }; }) }));
  const filename = path.join(out, `${f.width}-${f.reducedMotion}-${name}.png`);
  fs.writeFileSync(filename.replace('.png', '-geometry.json'), JSON.stringify(geometry, null, 2));
  await f.page.screenshot({ path: filename, fullPage: true });
  assert(geometry.scrollWidth <= geometry.viewport, 'no horizontal overflow');
  assert(geometry.hiddenFiles.every(input => input.width <= 1 && input.padding === '0px'), 'hidden photo inputs retain their 1px/zero-padding geometry regardless of stylesheet order');
  records.push({ width: f.width, motion: f.reducedMotion, screenshot: filename });
}
(async () => {
  try {
    await start(); browser = await chromium.launch({ executablePath: process.env.CHROME_PATH, headless: true });
    for (const width of [390, 1280]) for (const motion of ['no-preference', 'reduce']) {
      const f = await fixture(width, motion), p = f.page;
      try {
        await p.goto(base + '/create', { waitUntil: 'networkidle' });
        await p.locator('#listing-title').fill(listing.title);
        await p.locator('#listing-photos').setInputFiles(path.join(root, 'apps/web/public/demo-images/drill.jpg'));
        await p.getByRole('button', { name: 'Next step →', exact: true }).click();
        await p.locator('#listing-description').waitFor();
        await p.locator('#listing-city').fill('Stockholm');
        await hiddenDateSafety(p, 'input[type=date]');
        const dates = '[class*=dateReveal][data-open]';
        await recordMotion(f, 'create range opens', dates, 'form > [class*=actions]', () => clickDom(p, 'input[name=availability]:not(:checked)'));
        assert(!await p.locator('form').evaluate(form => form.checkValidity()), 'range keeps native required validation');
        await p.locator('#listing-available-from').fill(date(1)); await p.locator('#listing-available-until').fill(date(2));
        const identity = await p.locator('#listing-available-from').evaluate(input => { window.__dateNode = input; return true; }); assert(identity);
        await shot(f, 'create-range');
        await recordMotion(f, 'create range closes', dates, 'form > [class*=actions]', () => clickDom(p, 'input[name=availability]:not(:checked)'));
        await hiddenDateSafety(p, 'input[type=date]');
        assert(await p.locator('form').evaluate(form => form.checkValidity()), 'all dates form remains valid');
        await recordMotion(f, 'create range reopens with values', dates, 'form > [class*=actions]', () => clickDom(p, 'input[name=availability]:not(:checked)'));
        assert.equal(await p.locator('#listing-available-from').inputValue(), date(1));
        assert(await p.locator('#listing-available-from').evaluate(input => input === window.__dateNode), 'same input node survives toggles');
        await clickDom(p, 'input[name=availability]:not(:checked)');
        await p.getByRole('button', { name: 'Next step →', exact: true }).click();
        await p.getByText('Available: All dates', { exact: true }).waitFor();
        assert.deepEqual(f.mutations, ['/listings/suggestions']);
        await p.goto(`${base}/listings/${listingId}/edit`, { waitUntil: 'networkidle' });
        await p.locator('#edit-title').waitFor(); await hiddenDateSafety(p, 'input[type=date]');
        await p.getByRole('button', { name: 'Choose dates', exact: true }).evaluate(e => { e.dataset.qaChoose = 'true'; });
        await p.getByRole('button', { name: 'All dates', exact: true }).evaluate(e => { e.dataset.qaAll = 'true'; });
        const editDates = '[class*=availability] > [data-open]';
        await recordMotion(f, 'edit range opens', editDates, '[class*=photoField]', () => clickDom(p, '[data-qa-choose]'));
        await recordMotion(f, 'edit range closes', editDates, '[class*=photoField]', () => clickDom(p, '[data-qa-all]'));
        await hiddenDateSafety(p, 'input[type=date]'); assert(await p.locator('form').evaluate(form => form.checkValidity()));
        await recordMotion(f, 'replacement gallery grows', '[class*=galleryFrame]', 'form > [class*=actions]', () => p.getByLabel('Choose replacement photos', { exact: true }).setInputFiles([path.join(root, 'apps/web/public/demo-images/drill.jpg'), path.join(root, 'apps/web/public/demo-images/camera.jpg'), path.join(root, 'apps/web/public/demo-images/drill.jpg')]));
        await shot(f, 'edit-replacements');
        await p.getByRole('button', { name: 'Keep current photos', exact: true }).evaluate(e => { e.dataset.qaKeep = 'true'; });
        await recordMotion(f, 'replacement gallery closes', '[class*=galleryFrame]', 'form > [class*=actions]', () => clickDom(p, '[data-qa-keep]'));
        assert(await p.locator('[data-qa-keep]').isDisabled());
        await p.goto(`${base}/account/requests/${bookingId}`, { waitUntil: 'networkidle' });
        await p.getByRole('button', { name: 'Cancel request', exact: true }).evaluate(e => { e.dataset.qaCancel = 'true'; });
        await recordMotion(f, 'cancellation group enters', '[aria-label="Confirm cancellation"]', '[class*=demo]', () => clickDom(p, '[data-qa-cancel]'));
        await p.getByRole('button', { name: 'Keep request', exact: true }).click();
        assert.equal(await p.getByRole('group', { name: 'Confirm cancellation' }).count(), 0);
        await p.getByRole('button', { name: 'Edit request', exact: true }).evaluate(e => { e.dataset.qaEdit = 'true'; });
        await recordMotion(f, 'request editor enters', 'main > [class*=reveal]', '[class*=demo]', () => clickDom(p, '[data-qa-edit]'));
        await p.getByLabel('Request note (optional)').fill('Fictional caret test');
        await p.getByRole('button', { name: 'Review new quote', exact: true }).evaluate(e => { e.dataset.qaReview = 'true'; });
        await recordMotion(f, 'request review enters', '[class*=reveal]:has(> div > [aria-label="Review replacement"])', '[class*=demo]', () => clickDom(p, '[data-qa-review]'));
        await shot(f, 'request-review');
        await p.getByLabel('Request note (optional)').evaluate(input => { input.focus(); input.setSelectionRange(4, 4); window.__noteNode = input; });
        await p.getByLabel('Request note (optional)').press('X');
        assert(await p.getByLabel('Request note (optional)').evaluate(input => input === window.__noteNode && input === document.activeElement && input.selectionStart === 5), 'same textarea, caret and focus while review removes');
        assert.equal(await p.locator('[aria-label="Review replacement"]').count(), 0, 'stale quote removes immediately');
        assert.deepEqual(f.mutations, ['/listings/suggestions']);
      } finally { await f.context.close(); }
    }
    assert.deepEqual(errors, []);
    console.log('PASS', records.filter(r => r.name).length, 'motion geometry scenarios; screenshots', records.filter(r => r.screenshot).length);
  } catch (error) { console.error(error); process.exitCode = 1; }
  finally {
    fs.mkdirSync(out, { recursive: true }); fs.writeFileSync(path.join(out, 'results.json'), JSON.stringify({ errors, records }, null, 2)); fs.writeFileSync(path.join(out, 'server.log'), logs);
    await browser?.close(); web?.kill('SIGTERM'); await new Promise(resolve => api.close(resolve));
  }
})();
