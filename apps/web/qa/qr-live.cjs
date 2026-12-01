/* Live smoke of the deployed QR checkout. Public SSR/JS is real; every /api/* browser call is mocked
 * with one shared fixture (laptop 1280 + separate phone 390 context); writes outside the fixture fail closed.
 * /about/tests is real and unmocked (GET only). No bookings, payments or AI are created.
 * Env: PLAYWRIGHT_MODULE CHROME_PATH JSQR_MODULE PNGJS_MODULE [LIVE_WEB LIVE_API QA_OUT QA_THEMES]
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright-core');
const jsQR = require(process.env.JSQR_MODULE || 'jsqr');
const { PNG } = require(process.env.PNGJS_MODULE || 'pngjs');
const base = process.env.LIVE_WEB || 'https://dominique-hygglo-demo.fly.dev';
const apiBase = process.env.LIVE_API || 'https://dominique-hygglo-demo-api.fly.dev';
const out = process.env.QA_OUT || '/tmp/dominique-qr-web-live';
const renter = { id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', name: 'Fixture Renter', email: 'renter@demo.example' };
const bid = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd', PHONE = '0701234567', NOTE = 'Private live fixture note';
const violations = [], results = [];
const D = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'], M = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const iso = d => d.toISOString().slice(0, 10);
const label = d => `${D[d.getUTCDay()]}, ${d.getUTCDate()} ${M[d.getUTCMonth()]} ${d.getUTCFullYear()},`;
let listing, browser;
const ok = (name, detail = '') => { results.push(name); console.log('PASS', name, detail); };

async function fixture(theme) {
  const now = new Date(); const day = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 2));
  const token = 'c'.repeat(32) + 'd'.repeat(32), total = listing.dailyPriceSek;
  let current = null, status = 'waiting', scenario = null, mints = 0, inspects = 0; const posts = [], resolves = [], phoneReads = [], errors = [], contexts = [];
  const expiresAt = new Date(Date.now() + 600000).toISOString();
  const challenge = () => ({ token, amountOre: total * 100, expiresAt, status, scenario });
  const owner = { id: listing.owner.id, name: listing.owner.name, email: 'owner@demo.example' };
  const booking = body => ({ id: bid, listingId: listing.id, listingTitle: listing.title, renter, owner, startDate: body.startDate, endDate: body.endDate, days: 1, dailyPriceSek: total, totalPriceSek: total, totalOre: total * 100, walletAppliedOre: 0, swishAmountOre: total * 100, walletReturnedOre: 0, fundingSource: 'swish', status: 'pending_payment', paymentStatus: 'pending', paymentFlow: 'qr', paymentChoice: null, environment: 'mss', payment: null, ownerCredited: false, note: body.note || null, approvedAt: null, holdExpiresAt: new Date(Date.now() + 86400000).toISOString(), createdAt: now.toISOString(), financialPolicyVersion: 'original-source-v1', refundPreference: body.refundPreference || 'original' });
  const install = async (ctx, isPhone) => {
    await ctx.addInitScript(t => document.addEventListener('DOMContentLoaded', () => { document.documentElement.dataset.theme = t; }), theme);
    await ctx.route('**/*', async route => {
      const req = route.request(), url = new URL(req.url()), method = req.method();
      const reply = (v, s = 200) => route.fulfill({ status: s, contentType: 'application/json', body: JSON.stringify(v) });
      if (/(^|\.)(fonts\.googleapis|fonts\.gstatic)\.com$/.test(url.hostname)) return route.fulfill({ body: '', contentType: 'text/css' });
      if (url.origin !== base) { violations.push('external ' + method + ' ' + url.origin); return route.abort(); }
      assert(!url.search.includes(token) && !url.pathname.includes(token), 'capability token never in path/query');
      if (!url.pathname.startsWith('/api/')) return route.continue();
      const ep = url.pathname.replace('/api/market', '');
      if (isPhone) phoneReads.push(method + ' ' + ep);
      if (ep === '/auth/session') return reply({ user: renter });
      if (ep === '/catalogue') return reply({ items: [listing], total: 1, nextOffset: null, cities: [listing.city], nextAvailable: {}, ranking: { source: 'none', completedRentals: 0 } });
      if (ep === '/wallet') return reply({ balanceOre: 0, entries: [], payouts: [], payoutAvailable: false, maxPayoutOre: 100000 });
      if (ep.endsWith('/availability')) return reply({ listingId: listing.id, owner, blocked: [], today: iso(now), maxDate: iso(new Date(now.getTime() + 365 * 86400000)), checkoutAvailable: true, checkoutMaxTotalSek: Math.max(1000, total * 3), dailyPriceSek: total });
      if (ep === '/bookings' && method === 'POST') { const b = req.postDataJSON(); posts.push(b); assert(!JSON.stringify(b).includes(PHONE)); assert(!('paymentScenario' in b)); current = booking(b); return reply(current, 201); }
      if (ep === '/bookings') return reply({ items: current ? [current] : [] });
      if (ep === `/bookings/${bid}`) return current ? reply(current) : reply({ error: { code: 'not_found', message: 'x' } }, 404);
      if (ep === `/bookings/${bid}/payment-challenge`) { mints++; assert.equal(method, 'POST'); return reply(challenge()); }
      if (ep === '/booking-payment-challenges/inspect') { inspects++; assert.deepEqual(req.postDataJSON(), { token }); const { token: _, ...r } = challenge(); return reply(r); }
      if (ep === '/booking-payment-challenges/resolve') {
        const b = req.postDataJSON(); resolves.push(b); assert.equal(b.token, token); scenario = b.scenario; current.paymentChoice = scenario;
        status = scenario === 'success' ? 'paid' : 'failed'; current.paymentStatus = scenario === 'success' ? 'paid' : 'failed'; current.status = scenario === 'success' ? 'pending_approval' : 'payment_failed';
        const { token: _, ...r } = challenge(); return reply(r);
      }
      if (url.pathname === '/api/currency') return reply({ error: { code: 'fixture', message: 'SEK fallback' } }, 503);
      if (ep === '/profile-location') return reply({ manualCity: null, deviceCity: null, city: null, source: 'none', confidence: 'none', evidenceCount: 0, mismatch: false, cities: [listing.city] });
      if (method === 'GET') return reply({ items: [] });
      violations.push(`browser ${method} ${url.pathname}`); return reply({ error: { code: 'fixture_blocked', message: 'No unmocked writes' } }, 501);
    });
  };
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 1000 }, reducedMotion: 'reduce', colorScheme: theme, serviceWorkers: 'block' }); contexts.push(ctx); await install(ctx, false);
  const page = await ctx.newPage(); page.setDefaultTimeout(15000); page.on('pageerror', e => errors.push(e.message));
  const dialog = page.getByRole('dialog');
  return {
    page, dialog, errors, day, token, total, counts: () => ({ mints, posts, resolves, inspects, phoneReads }), state: () => current,
    async phone() { const c = await browser.newContext({ viewport: { width: 390, height: 844 }, colorScheme: theme, reducedMotion: 'reduce', serviceWorkers: 'block' }); contexts.push(c); await install(c, true); const p = await c.newPage(); p.setDefaultTimeout(15000); p.on('pageerror', e => errors.push(e.message)); return p; },
    async cleanup() { for (const c of contexts) await c.close(); assert.deepEqual(errors, [], 'pageerrors'); },
  };
}

async function qrFlow(theme, outcome) {
  const f = await fixture(theme), { page, dialog } = f; const tag = `${theme}-${outcome}`;
  try {
    await page.goto(`${base}/listings/${listing.id}`, { waitUntil: 'networkidle' });
    assert((await page.locator('main').innerText()).includes(listing.title), 'SSR shows actual listing title');
    const dayBtn = page.getByRole('button', { name: `${label(f.day)} available` }).filter({ visible: true });
    for (let i = 0; i < 3 && !(await dayBtn.count()); i++) await page.getByRole('button', { name: 'Next month', exact: true }).filter({ visible: true }).first().click();
    await dayBtn.first().click();
    await page.getByRole('button', { name: 'Request to rent', exact: true }).filter({ visible: true }).click();
    assert(await dialog.getByLabel('Demo mobile number', { exact: true }).isHidden());
    await dialog.getByRole('button', { name: 'Swish', exact: true }).click();
    const input = dialog.getByLabel('Demo mobile number', { exact: true }), pay = dialog.locator('[data-payment-submit]');
    // Laptop context (fine pointer, hover, 1280 screen): no Demo mobile number; Swish Pay enables on selection.
    assert(await input.isHidden() || await input.count() === 0, 'laptop never shows Demo mobile number');
    assert(await pay.isEnabled(), 'laptop Swish Pay enables without a number');
    assert.equal(f.counts().posts.length, 0);
    await dialog.getByLabel('Message to the owner (optional)').fill(NOTE);
    assert.equal(await pay.count(), 1, 'one primary payment action');
    assert.equal((await pay.innerText()).trim(), 'Pay with Swish');
    assert.equal(await pay.locator('img, svg').count(), 0, 'main Swish Pay button is text only');
    assert.equal(await input.count(), 0, 'laptop has no Demo mobile number input at all');
    assert.equal(await dialog.locator('#demo-mobile-help').count(), 0);
    assert.equal(await dialog.getByText(/Use a fictional Swedish number|Kept only on this screen/).count(), 0, 'phone helper removed');
    assert(await dialog.evaluate(el => {
      const note = el.querySelector('[name=note]'), pay = el.querySelector('[data-payment-submit]'), refund = el.querySelector('input[type=checkbox]');
      const n = note.getBoundingClientRect(), p = pay.getBoundingClientRect(), r = refund.getBoundingClientRect();
      return Boolean(note.compareDocumentPosition(refund) & Node.DOCUMENT_POSITION_FOLLOWING) && Boolean(refund.compareDocumentPosition(pay) & Node.DOCUMENT_POSITION_FOLLOWING) && r.top >= n.bottom && r.bottom <= p.top;
    }), 'refund follows message and immediately precedes primary Pay in DOM and geometry');
    fs.mkdirSync(out, { recursive: true }); await dialog.screenshot({ path: `${out}/${tag}-checkout-order.png` });
    await pay.click();
    const img = dialog.locator('[data-payment-qr="true"]'); await img.waitFor();
    await dialog.getByRole('heading', { name: 'Scan with your phone camera', exact: true }).waitFor();
    assert.equal(await dialog.locator('[data-camera-icon]').count(), 1);
    const total = dialog.locator('[data-payment-total] strong');
    assert.equal((await total.innerText()).replace(/\s+/g, ' '), `Total SEK ${listing.dailyPriceSek}`);
    const qrBox = await img.boundingBox(), totalBox = await total.boundingBox();
    assert(qrBox && totalBox && totalBox.y >= qrBox.y + qrBox.height, 'bold total is below the QR code');
    assert(Number(await total.evaluate(el => getComputedStyle(el).fontWeight)) >= 600, 'total is visually bold');
    fs.mkdirSync(out, { recursive: true }); await page.screenshot({ path: `${out}/${tag}-laptop-qr.png` });
    const png = PNG.sync.read(Buffer.from((await img.getAttribute('src')).split(',')[1], 'base64'));
    const decoded = jsQR(new Uint8ClampedArray(png.data), png.width, png.height); assert(decoded, 'QR decodes');
    const link = new URL(decoded.data); assert.equal(link.origin, new URL(base).origin); assert.equal(link.protocol, 'https:'); assert.equal(link.pathname, '/pay'); assert.match(link.hash, /^#token=[0-9a-f]{64}$/); assert.equal(link.search, '');
    assert.equal(link.hash, '#token=' + f.token);
    const c = f.counts(); assert.equal(c.mints, 1); assert.equal(c.posts.length, 1); assert.equal(c.posts[0].paymentFlow, 'qr'); assert.equal(c.resolves.length, 0);
    assert.equal(f.state().totalPriceSek, listing.dailyPriceSek);
    const p = await f.phone(); await p.goto(decoded.data, { waitUntil: 'networkidle' });
    const good = p.getByRole('button', { name: 'Successful payment', exact: true }), bad = p.getByRole('button', { name: 'Failed payment', exact: true });
    await good.waitFor(); await bad.waitFor();
    const goodBox = await good.boundingBox(), badBox = await bad.boundingBox();
    assert(goodBox && badBox && Math.abs(goodBox.y - badBox.y) <= 2 && badBox.x >= goodBox.x + goodBox.width, 'phone choices sit side by side');
    assert.equal(await p.getByText('Choose a test outcome.', { exact: true }).count(), 1);
    await p.screenshot({ path: `${out}/${tag}-phone-choice.png`, fullPage: true });
    const text = await p.locator('body').innerText();
    for (const s of [NOTE, PHONE, listing.title, renter.name, renter.email, 'Fixture']) assert(!text.includes(s), 'phone leaks ' + s);
    assert(f.counts().phoneReads.every(r => r.startsWith('POST /booking-payment-challenges/')), 'phone private reads: ' + f.counts().phoneReads);
    assert.equal(f.counts().resolves.length, 0);
    // laptop still pending before the choice
    assert.equal(await dialog.getByRole('heading', { name: 'Payment received', exact: true }).count(), 0);
    assert.equal(await dialog.getByRole('heading', { name: 'Payment failed', exact: true }).count(), 0);
    await page.waitForTimeout(3500);
    assert.equal(await dialog.getByRole('heading', { name: /Payment received|Payment failed/ }).count(), 0, 'laptop pending before choice');
    assert(await img.isVisible());
    // Close guard while the QR is pending: backdrop never closes; Close asks first; Keep waiting retains the same QR/request.
    const qrSrc = await img.getAttribute('src');
    await page.mouse.click(4, 4); await page.waitForTimeout(300);
    assert(await dialog.isVisible(), 'backdrop click keeps unfinished payment open'); assert.equal(await page.getByRole('alertdialog').count(), 0);
    await dialog.getByRole('button', { name: 'Close', exact: true }).click();
    const guard = page.getByRole('alertdialog'); await guard.getByRole('heading', { name: 'Cancel payment and close?', exact: true }).waitFor();
    await guard.getByRole('button', { name: 'Keep waiting', exact: true }).click(); await guard.waitFor({ state: 'detached' });
    assert(await dialog.isVisible()); assert(await img.isVisible()); assert.equal(await img.getAttribute('src'), qrSrc, 'same QR retained');
    const kept = f.counts(); assert.equal(kept.mints, 1); assert.equal(kept.posts.length, 1); assert.equal(kept.resolves.length, 0);
    // Choosing an outcome only opens the BankID simulator: zero resolve POSTs until 'Simulate verification'.
    const chosen = outcome === 'success' ? good : bad, other = outcome === 'success' ? bad : good;
    const sim = p.locator('[data-bankid-simulator]');
    await other.click(); await sim.waitFor();
    await sim.getByRole('heading', { name: 'BankID simulator', exact: true }).waitFor();
    assert.match(await sim.innerText(), /Demo only · No identity check/);
    assert.equal(f.counts().resolves.length, 0, 'outcome choice posts nothing');
    await p.getByRole('button', { name: 'Cancel and return', exact: true }).click(); await sim.waitFor({ state: 'detached' });
    await good.waitFor(); await bad.waitFor();
    assert.equal(f.counts().resolves.length, 0, 'cancel posts nothing');
    await chosen.click(); await sim.waitFor();
    assert.equal(f.counts().resolves.length, 0, 'reselected outcome still posts nothing');
    await p.screenshot({ path: `${out}/${tag}-phone-simulator.png`, fullPage: true });
    await p.getByRole('button', { name: 'Simulate verification', exact: true }).click();
    await p.getByRole('heading', { level: 2, name: outcome === 'success' ? 'Test payment verified' : 'Payment failed', exact: true }).waitFor();
    assert.equal(await p.locator('[data-phone-sparkles-hero]').count(), 0, 'no sparkle hero on phone');
    if (outcome === 'success') {
      const hero = p.locator('[data-phone-tap-hero]'); assert.equal(await hero.count(), 1, 'green tap hero');
      assert.equal(await hero.locator('[data-tap-layer] [data-tap-burst]').count(), 0, 'zero idle bursts');
      await hero.click({ position: { x: 40, y: 30 } });
      assert.equal(await hero.locator('[data-tap-burst]').count(), 0, 'reduced motion suppresses tap bursts');
      await p.emulateMedia({ reducedMotion: 'no-preference', colorScheme: theme });
      await hero.click({ position: { x: 40, y: 30 } });
      const burst = hero.locator('[data-tap-burst]'); await burst.first().waitFor({ state: 'attached' });
      const dots = burst.first().locator('i'); await dots.first().waitFor({ state: 'visible' });
      assert(await dots.first().evaluate(el => Number(getComputedStyle(el).opacity) > 0 && el.getAnimations().some(a => a.playState === 'running')), 'visible tap dot is animating');
      assert.equal(await burst.first().locator('span').count() >= 18 || await burst.first().locator('*').count() >= 18, true, '18 dots');
      assert.equal(await hero.evaluate(el => getComputedStyle(el).overflow), 'hidden', 'bursts clipped to hero');
      const st = await burst.first().getAttribute('style'); assert.match(st, /left/); assert.match(st, /top/);
    } else assert.equal(await p.locator('[data-phone-tap-hero]').count(), 0, 'failed payment has no tap hero');
    await p.screenshot({ path: `${out}/${tag}-phone-result.png`, fullPage: true });
    assert.equal(f.counts().resolves.length, 1); assert.equal(f.counts().resolves[0].scenario, outcome);
    if (outcome === 'success') { await dialog.getByRole('heading', { name: 'Payment received', exact: true }).waitFor({ timeout: 15000 }); assert.equal(await dialog.getByRole('heading', { name: 'Payment failed', exact: true }).count(), 0); }
    else { await dialog.getByRole('heading', { name: 'Payment failed', exact: true }).waitFor({ timeout: 15000 }); await dialog.getByRole('button', { name: 'Try again', exact: true }).waitFor(); await dialog.getByRole('button', { name: 'Payment options', exact: true }).waitFor(); assert.equal(await dialog.getByRole('heading', { name: 'Payment received', exact: true }).count(), 0); }
    await page.screenshot({ path: `${out}/${tag}-laptop-result.png` });
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth), 'no horizontal overflow');
    ok(`QR ${tag}`, `link=${link.origin}/pay#token=… qr=${png.width}x${png.height} amount=${listing.dailyPriceSek}SEK`);
  } finally { await f.cleanup(); }
}

(async () => {
  const res = await fetch(`${apiBase}/v1/listings`); assert(res.ok); const data = await res.json();
  listing = data.items.find(i => i.owner && i.dailyPriceSek > 0); assert(listing, 'public listing');
  console.log('listing', listing.id, listing.title, listing.dailyPriceSek);
  browser = await chromium.launch({ executablePath: process.env.CHROME_PATH, headless: true });
  try {
    // QA_PAGES_ONLY=1 reruns just the read-only pages after an independently recorded QR pass.
    fs.mkdirSync(out, { recursive: true });
    if (process.env.QA_PAGES_ONLY !== '1') for (const theme of (process.env.QA_THEMES || 'light,dark').split(',')) for (const outcome of ['success', 'error']) await qrFlow(theme, outcome);
    // Invalid /pay, real /about/tests and planned About copy, without mocks (GET only).
    for (const theme of ['light', 'dark']) {
      const ctx = await browser.newContext({ viewport: { width: 1280, height: 1000 }, colorScheme: theme, reducedMotion: 'reduce' }); const errors = [];
      await ctx.addInitScript(t => document.addEventListener('DOMContentLoaded', () => { document.documentElement.dataset.theme = t; }), theme);
      await ctx.route('**/*', r => { const q = r.request(); if (q.method() !== 'GET' && q.method() !== 'HEAD') { violations.push('write ' + q.method() + ' ' + q.url()); return r.abort(); } return r.continue(); });
      const p = await ctx.newPage(); p.on('pageerror', e => errors.push(e.message)); p.setDefaultTimeout(15000);
      const calls = []; p.on('request', r => { if (r.url().includes('/api/')) calls.push(r.method() + ' ' + new URL(r.url()).pathname); });
      await p.goto(base + '/pay#token=invalid', { waitUntil: 'domcontentloaded', timeout: 30000 }); await p.getByText(/Link missing or invalid/).waitFor();
      assert.equal(await p.getByRole('button', { name: /Simulate/ }).count(), 0); assert.deepEqual(calls, []); await p.screenshot({ path: `${out}/${theme}-pay-invalid.png` });
      const reportPromise = p.waitForResponse(r => new URL(r.url()).pathname === '/api/market/test-runs' && r.request().method() === 'GET');
      await p.goto(base + '/about/tests', { waitUntil: 'domcontentloaded', timeout: 30000 });
      const reportResponse = await reportPromise; assert(reportResponse.ok(), 'latest public test report readable');
      const report = await reportResponse.json(), expectedRows = report.latest?.cases?.length;
      assert(Number.isInteger(expectedRows) && expectedRows > 0, 'latest public report includes cases');
      // Feature sections are collapsed by default (header carries the count/status); rows render when opened.
      const heads = p.locator('[data-feature] h3 button'); const cn = await heads.count();
      const cards = p.locator('li[data-feature]'); const boxes = [];
      for (let i = 0; i < cn; i++) boxes.push(await cards.nth(i).boundingBox());
      const main = await p.locator('main').boundingBox();
      const listGeometry = await p.locator('[data-test-workspace] > div').first().evaluate(el => {
        const s = getComputedStyle(el);
        return { width: el.getBoundingClientRect().width, contentWidth: el.clientWidth - parseFloat(s.paddingLeft) - parseFloat(s.paddingRight) };
      });
      assert(Math.abs(listGeometry.width - main.width) <= 2, 'initial list uses the full width without an empty details panel');
      assert(cn > 1); assert.equal(await p.locator('[data-feature] h3 button[aria-expanded="false"]').count(), cn, 'all features collapsed by default');
      assert.equal(await p.locator('[data-feature] li[data-status]:visible').count(), 0, 'no case rows while collapsed');
      assert.match(await p.locator('[data-feature] h3').first().innerText(), /\d/, 'collapsed header shows counts');
      await heads.first().click(); assert.equal(await heads.first().getAttribute('aria-expanded'), 'true');
      const n = await p.locator('[data-feature] li[data-status]:visible').count(), vis = n;
      assert(n > 0 && n <= expectedRows, 'opening the first feature shows its dense case rows');
      const firstFeature = await p.locator('[data-feature]').first().getAttribute('data-feature');
      const firstCase = report.latest.cases.find(c => c.feature === firstFeature);
      assert(firstCase, 'first feature has a case in the report');
      await p.locator(`[data-test-case-button="${firstCase.id}"]`).click();
      const det = p.locator('[data-test-case-details]'); await det.waitFor();
      const detText = await det.innerText(); assert(detText.includes(firstCase.name), 'details heading matches the selected case name');
      assert(!/SECRET|\/Users\/|stdout|stack/i.test(detText), 'details expose only safe metadata');
      await p.screenshot({ path: `${out}/${theme}-about-tests-details.png` });
      await p.getByRole('button', { name: /Back to cases/ }).click();
      assert(await p.locator('[data-test-case-details]:visible').count() === 0, 'Back to cases closes the details pane');
      assert(boxes.every(b => b && Math.abs(b.width - listGeometry.contentWidth) <= 2), `features fill the list content width (${listGeometry.contentWidth}px, excluding padding and scrollbar)`);
      assert(boxes.every((b, i) => i === 0 || b.y >= boxes[i - 1].y + boxes[i - 1].height - 1), 'features stacked');
      assert(await p.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth));
      await p.screenshot({ path: `${out}/${theme}-about-tests.png` });
      await p.goto(base + '/about#recommendations', { waitUntil: 'domcontentloaded', timeout: 30000 });
      // Streaming can temporarily include hidden content before React moves it into place.
      await p.waitForLoadState('load');
      const planned = p.locator('#recommendations #future-message-analysis:visible'); await planned.waitFor();
      await p.waitForFunction(() => document.querySelectorAll('#future-message-analysis').length === 1);
      assert.equal(await p.locator('#future-message-analysis').count(), 1, 'one roadmap section after streaming settles');
      const copy = await planned.innerText();
      for (const re of [/Planned, not implemented/, /search matching/, /recommendation ranking/, /SEO/, /AEO/, /Today none of this exists/, /recommendations use completed rental history, not messages/]) assert.match(copy, re);
      await planned.screenshot({ path: `${out}/${theme}-about-planned-message-analysis.png` });
      await p.locator('summary').filter({ hasText: /^Payment dialog, step by step$/ }).click();
      const aboutText = await p.locator('main').innerText();
      for (const re of [/Simulate verification/, /An unfinished payment window asks before closing/, /Cancel and close/]) assert.match(aboutText, re);
      const genuineBankid = await p.locator('#integration-bankid [data-bankid-path="genuine"]').innerText();
      for (const re of [/Genuine BankID test/, /Off by default/, /Not verified end to end yet/]) assert.match(genuineBankid, re);
      assert.deepEqual(errors, []); await ctx.close();
      ok(`/pay invalid + /about/tests + planned About ${theme}`, `rows=${n} visible=${vis} features=${cn} apiCalls=${calls.join(',')}`);
    }
    assert.deepEqual(violations, []); console.log(`${results.length} live checks passed; ${violations.length} violations`);
  } finally { await browser.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; });
