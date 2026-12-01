/* Isolated browser integration fixtures, NOT live payment verification or application fake outcomes.
 * Covers the deferred QR checkout: choose Swish/wallet -> demo mobile digits -> Pay -> scannable QR -> separate anonymous phone page.
 * Real cross-device and isolated-Postgres full-stack flows are tested separately (qr-checkout.cjs, API suite); here the API is a mock.
 * First npm ci --ignore-scripts && npm run build -w @demo/contracts && npm run build -w @demo/web.
 * This script starts a loopback catalogue fixture (QA_API_PORT, default 4991). Start Next against it:
 *   API_BASE_URL=http://127.0.0.1:4991 node ../../node_modules/next/dist/bin/next start --hostname 127.0.0.1 --port 4990   (cwd apps/web)
 * QA_BASE=http://127.0.0.1:4990 PLAYWRIGHT_MODULE=/path/to/playwright-core CHROME_PATH=/path/to/chrome node apps/web/qa/checkout-modal.cjs
 * Every browser /api/market request is intercepted; every other browser API mutation is blocked. No real API, data or provider is used.
 * Optional: QA_WIDTHS, QA_THEME (light|dark), QA_TEST (substring of a test name), QA_OUTPUT.
 */
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright-core');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { listingImages } = require('../lib/listing-images.ts');
const { bookingSchema, availabilitySchema, calculateBookingPricing, BOOKING_MAX_TOTAL_SEK } = require('@demo/contracts');
const base = process.env.QA_BASE || 'http://127.0.0.1:4990';
assert(['127.0.0.1', 'localhost'].includes(new URL(base).hostname), 'Fixtures must run against a local app');
const out = path.resolve(process.env.QA_OUTPUT || 'apps/web/qa/output');
fs.mkdirSync(out, { recursive: true });
const anna = { id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', name: 'Anna Lind', email: 'anna@demo.example' };
const owner = { id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', name: 'Fictional Owner', email: 'owner@demo.example' };
const bid = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const now = '2026-11-27T12:00:00.000Z';
const DEMO_DIGITS = '0701234567';
const fixtureListing = { id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd', title: 'Fixture camera', description: 'Fictional item for isolated checkout tests.', category: 'tools', city: 'Stockholm', dailyPriceSek: 270, owner };
const results = [];
// Loopback catalogue fixture for the server-rendered listing page. Everything else fails closed.
const catalogueApi = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://fixture'); const reply = value => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(value)); };
  if (req.method === 'GET') {
    if (url.pathname === '/v1/categories') return reply({ items: [{ slug: 'tools', name: 'Tools' }] });
    if (url.pathname === '/v1/listings') return reply({ items: [fixtureListing], total: 1 });
    if (url.pathname === `/v1/listings/${fixtureListing.id}`) return reply(fixtureListing);
    if (url.pathname === '/v1/catalogue') return reply({ items: [fixtureListing], total: 1, nextOffset: null, cities: ['Stockholm'], nextAvailable: {}, ranking: { source: 'none', completedRentals: 0 } });
  }
  res.writeHead(503, { 'Content-Type': 'application/json' }); res.end('{"error":{"code":"fixture","message":"No live API"}}');
});
(async () => {
  await new Promise(resolve => catalogueApi.listen(Number(process.env.QA_API_PORT || 4991), '127.0.0.1', resolve));
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH, headless: true });
  try {
    for (const width of (process.env.QA_WIDTHS || '390,768,1280').split(',').map(Number)) {
      for (const dark of (process.env.QA_THEME ? [process.env.QA_THEME === 'dark'] : [false, true])) {
      const mobile = width < 1024;
      const mode = `${width}-${dark ? "dark" : "light"}`;
      const context = await browser.newContext({ viewport: { width, height: 1000 }, screen: { width, height: 1000 }, isMobile: mobile, hasTouch: mobile, reducedMotion: 'reduce', serviceWorkers: 'block' });
      const page = await context.newPage();
      page.setDefaultTimeout(6000);
      page.setDefaultNavigationTimeout(20000); // Local Next streaming/cold routes may exceed the element assertion budget.
      let simulatorAvailable = true, checkoutCap = BOOKING_MAX_TOTAL_SEK;
      // `booking` is the explicit server-side booking state the mock API serves; challenge/resolve mutate it like the real server does.
      let balance = 0, responseMode = 'ok', booking, payloads = [], actionPayloads = [], accountItems = [], gets = 0, mints = 0, resolves = [], inspects = 0;
      let legacySeeded = false, listing, messagePayloads = [], sessionUser = anna, slowMs = 0, challengeToken = 'a'.repeat(64);
      const fixtureBooking = (body, state = 'waiting') => {
        const totalOre = listing.dailyPriceSek * 100;
        const walletAppliedOre = body.expectedWalletAppliedOre || 0;
        const swishAmountOre = totalOre - walletAppliedOre;
        // 'waiting' = new deferred QR booking. 'legacy' = pre-QR direct booking whose outcome was never learned (seeded only).
        const legacy = state === 'legacy' || state === 'legacy-paid';
        const flow = swishAmountOre === 0 || legacy ? 'direct' : 'qr';
        const funded = swishAmountOre === 0 || state === 'paid' || state === 'legacy-paid';
        const failed = state === 'failed';
        const status = funded ? 'pending_approval' : failed ? 'payment_failed' : 'pending_payment';
        const paymentStatus = funded ? 'paid' : failed ? 'failed' : legacy ? 'unknown' : 'pending';
        const payment = swishAmountOre && (legacy || state !== 'waiting') ? { id: bid, environment: 'mss', kind: 'payment', amountOre: swishAmountOre, currency: 'SEK', scenario: failed ? 'error' : body.paymentScenario || 'success', status: funded ? 'PAID' : failed ? 'ERROR' : 'UNKNOWN', upstreamId: 'A'.repeat(32), paymentReference: null, errorCode: null, errorMessage: null, callbackReceived: false, createdAt: now, updatedAt: now } : null;
        return bookingSchema.parse({ id: bid, listingId: listing.id, listingTitle: listing.title,
          renter: anna, owner, startDate: body.startDate, endDate: body.endDate, days: 1, dailyPriceSek: listing.dailyPriceSek, totalPriceSek: listing.dailyPriceSek,
          status, paymentStatus, paymentFlow: flow, paymentChoice: flow === 'qr' ? (state === 'paid' ? 'success' : failed ? 'error' : null) : undefined,
          environment: 'mss', payment,
          pricing: calculateBookingPricing(totalOre), financialPolicyVersion: 'original-source-v1', refundPreference: body.refundPreference || 'original', originalRefundOre: 0, refundStatus: 'not_needed', ownerEarningsStatus: 'not_started',
          totalOre, walletAppliedOre, swishAmountOre, walletReturnedOre: failed ? walletAppliedOre : 0,
          fundingSource: walletAppliedOre ? swishAmountOre ? 'mixed' : 'wallet' : 'swish', note: body.note ?? null, ownerCredited: false, approvedAt: null, holdExpiresAt: now, createdAt: now });
      };
      const challenge = () => { if (!booking) return { amountOre: 1, expiresAt: new Date(Date.now() + 600000).toISOString(), status: 'waiting', scenario: null }; const total = booking.swishAmountOre; const status = booking.paymentStatus === 'paid' ? 'paid' : booking.paymentStatus === 'failed' ? 'failed' : 'waiting'; return { amountOre: total, expiresAt: new Date(Date.now() + 600000).toISOString(), status, scenario: booking.paymentChoice ?? null }; };
      const fulfill = (route, data, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(data) });
      const marketRoute = async route => {
        const req = route.request(), url = new URL(req.url()), method = req.method();
        if (!url.pathname.startsWith('/api/market/')) {
          if (!['GET', 'HEAD'].includes(method)) return fulfill(route, { error: { code: 'qa_blocked', message: 'Unmocked mutation blocked' } }, 501);
          return route.continue();
        }
        const endpoint = url.pathname.slice('/api/market'.length);
        assert(!url.search.includes(challengeToken) && !url.pathname.includes(challengeToken), 'capability token never in path/query');
        if (endpoint === '/auth/session') return fulfill(route, { user: req.frame().page().context() === context ? sessionUser : null });
        if (endpoint.endsWith('/availability')) return fulfill(route, availabilitySchema.parse({ listingId: listing.id, owner, blocked: [{ startDate: '2026-11-29', endDate: '2026-11-29' }], today: '2026-11-27', maxDate: '2027-02-27', checkoutAvailable: simulatorAvailable, checkoutMaxTotalSek: checkoutCap }));
        if (endpoint === '/wallet') return fulfill(route, { balanceOre: balance, entries: [], payouts: [], payoutAvailable: false, maxPayoutOre: 100000 });
        if (endpoint.startsWith('/conversations') || endpoint.includes('/replies') || endpoint === '/my-rental-requests') { messagePayloads.push({ method, endpoint }); return fulfill(route, { error: { code: 'forbidden', message: 'Messaging is paused' } }, 403); }
        if (endpoint === '/bookings' && method === 'POST') {
          const body = req.postDataJSON(); payloads.push(body);
          assert.equal(req.headers()['x-demo-expected-user'], sessionUser.id);
          assert(!JSON.stringify(body).includes(DEMO_DIGITS) && !/phone|mobile|msisdn/i.test(JSON.stringify(body)), 'The demo number is never transmitted');
          if (!legacySeeded) assert(!('paymentScenario' in body), 'Desktop never chooses the QR outcome');
          if (responseMode === 'login') return fulfill(route, { error: { code: 'unauthenticated', message: 'Session expired' } }, 401);
          if (responseMode === 'unknown') return fulfill(route, { error: { code: 'unavailable', message: 'Fixture uncertain outcome' } }, 503);
          if (responseMode === 'wallet_changed') { balance = 5000; return fulfill(route, { error: { code: 'wallet_quote_changed', message: 'Wallet balance changed. Review the updated amount.' } }, 409); }
          if (responseMode === 'dates_unavailable') return fulfill(route, { error: { code: 'dates_unavailable', message: 'These dates are no longer available.' } }, 409);
          if (responseMode === 'reject') return fulfill(route, { error: { code: 'rejected', message: 'Fixture definitive rejection' } }, 422);
          if (slowMs) await new Promise(resolve => setTimeout(resolve, slowMs));
          booking = fixtureBooking(body);
          return fulfill(route, booking, 201);
        }
        if (endpoint === '/bookings') return fulfill(route, { items: accountItems });
        if (endpoint === `/bookings/${bid}`) { gets++; return fulfill(route, booking); }
        if (endpoint === `/bookings/${bid}/payment-challenge`) {
          assert.equal(method, 'POST'); assert.equal(req.headers()['x-demo-expected-user'], sessionUser.id); assert.deepEqual(req.postDataJSON(), {});
          mints++; if (mints > 1) challengeToken = String(mints % 10).repeat(64);
          return fulfill(route, { ...challenge(), token: challengeToken });
        }
        if (endpoint === '/booking-payment-challenges/inspect') { inspects++; assert.deepEqual(req.postDataJSON(), { token: challengeToken }); return fulfill(route, challenge()); }
        if (endpoint === '/booking-payment-challenges/resolve') {
          const body = req.postDataJSON(); resolves.push(body); assert.equal(body.token, challengeToken);
          booking = body.scenario === 'success'
            ? { ...booking, status: 'pending_approval', paymentStatus: 'paid', paymentChoice: 'success', payment: { id: bid, environment: 'mss', kind: 'payment', amountOre: booking.swishAmountOre, currency: 'SEK', scenario: 'success', status: 'PAID', upstreamId: 'A'.repeat(32), paymentReference: null, errorCode: null, errorMessage: null, callbackReceived: false, createdAt: now, updatedAt: now } }
            : { ...booking, status: 'payment_failed', paymentStatus: 'failed', paymentChoice: 'error', walletReturnedOre: booking.walletAppliedOre };
          return fulfill(route, challenge());
        }
        if (endpoint.endsWith('/complete') && method === 'POST') { actionPayloads.push(req.postDataJSON()); const updated = { ...accountItems[0], ownerEarningsStatus: 'available', ownerCredited: true }; accountItems[0] = updated; balance += updated.pricing.ownerNetOre; return fulfill(route, updated); }
        if (!['GET', 'HEAD'].includes(method)) return fulfill(route, { error: { code: 'qa_blocked', message: 'Unmocked market mutation blocked' } }, 501);
        return fulfill(route, { items: [] });
      };
      await context.route('**/api/**', marketRoute);
      const test = async (name, fn) => { if (process.env.QA_TEST && !name.includes(process.env.QA_TEST)) return; try { await fn(); results.push({ mode, name, status: 'PASS' }); } catch (e) { results.push({ mode, name, status: 'FAIL', error: e.message }); } console.log(JSON.stringify(results.at(-1))); fs.writeFileSync(path.join(out, 'checkout-results.json'), JSON.stringify(results, null, 2)); };
      const go = async route => { await page.goto(base + route, { waitUntil: 'networkidle' }); if (dark) await page.evaluate(() => document.documentElement.dataset.theme = 'dark'); };
      const dialog = page.getByRole('dialog');
      const day = () => page.getByRole('button', { name: /^Fri, 27 Nov 2026,/ }).filter({ visible: true });
      const next = () => dialog.getByRole('button', { name: 'Request to rent', exact: true });
      const method = name => dialog.getByRole('group', { name: 'Payment method' }).getByRole('button', { name: name === 'Pay with Swish' ? 'Swish' : 'Wallet', exact: true });
      const payButton = () => dialog.locator('button[data-payment-submit]');
      const options = async () => { await toPay(); const details = dialog.locator('details').filter({ has: page.locator('summary', { hasText: /^Payment details$/ }) }).first(); if (!await details.evaluate(el => el.open)) await details.locator('summary').first().click(); };
      const paid = () => dialog.getByRole('heading', { name: 'Payment received', exact: true });
      const qrPanel = () => dialog.getByRole('region', { name: 'Scan with your phone camera' });
      const assertFinishedFocus = async (scrollY, posts) => {
        await dialog.waitFor({ state: 'hidden' });
        const panel = page.getByRole('complementary', { name: 'Booking' });
        const target = mobile ? page.locator('.hd-mbar').getByRole('button', { name: 'Choose dates', exact: true }) : panel.getByRole('table', { name: /^Availability for/ });
        await target.waitFor({ state: 'visible' });
        assert(await target.evaluate(el => document.activeElement === el), 'Focus reaches the committed Choose dates/calendar target, not body or a detached receipt trigger');
        assert.equal(await page.evaluate(() => window.scrollY), scrollY, 'Restoring focus must not jump the page');
        assert.equal(await panel.getByRole('button', { pressed: true }).count(), 0, 'Success close immediately clears the date selection');
        assert.equal(await panel.getByRole('button', { name: 'Request to rent', exact: true }).count(), 0, 'Desktop has no CTA until new dates are chosen');
        assert.equal(payloads.length, posts, 'Closing never creates a payment');
        if (mobile) await target.click();
        const otherDay = page.getByRole('button', { name: /^Sat, 28 Nov 2026,/ }).filter({ visible: true });
        assert(await otherDay.isEnabled(), 'Another date is immediately selectable'); await otherDay.click();
        if (mobile) assert(await next().isEnabled());
        else assert(await panel.getByRole('button', { name: 'Request to rent', exact: true }).isEnabled());
        assert.equal(payloads.length, posts, 'Selecting new dates does not submit');
      };
      const open = async () => { if (mobile) await page.locator('.hd-mbar').getByRole('button').click(); else await page.getByRole('button', { name: /^(Request to rent|Recover saved request|View request|Review failed payment|Check payment status)$/ }).filter({ visible: true }).click(); await dialog.waitFor(); };
      const fresh = async (wallet = 0) => { payloads = []; messagePayloads = []; legacySeeded = false; slowMs = 0; balance = wallet; simulatorAvailable = true; checkoutCap = BOOKING_MAX_TOTAL_SEK; sessionUser = anna; responseMode = 'ok'; booking = undefined; gets = 0; mints = 0; resolves = []; inspects = 0; challengeToken = 'a'.repeat(64); await page.evaluate(() => sessionStorage.clear()); await go('/listings/' + listing.id); if (mobile) await open(); await day().waitFor(); await day().click(); await day().click(); if (!mobile) await open(); };
      const toPay = async () => { if (await next().isVisible()) await next().click(); await method('Pay with Swish').waitFor(); };
      // Swish -> demo digits (kept only in the field). Pay stays disabled until a valid fictional number is present.
      // Phone rule (coarse + hover:none + min(screen)<=500) requires the validated number; desktop/tablet never shows it and Pay enables on selection.
      const phoneRule = () => page.evaluate(() => matchMedia('(pointer: coarse)').matches && matchMedia('(hover: none)').matches && Math.min(screen.width, screen.height) <= 500);
      const fillDemo = async (digits = DEMO_DIGITS) => { const input = dialog.getByLabel('Demo mobile number', { exact: true }); if (await phoneRule()) await input.fill(digits); else { assert(await input.isHidden() || await input.count() === 0, 'non-phone hides Demo mobile number'); assert(await payButton().isEnabled(), 'non-phone Swish Pay enables on selection'); } };
      const chooseSwish = async (digits = DEMO_DIGITS) => { await toPay(); await method('Pay with Swish').click(); await fillDemo(digits); };
      const chooseWallet = async () => { await toPay(); await method('Pay with wallet').click(); };
      // Create a QR booking: Swish, digits, Pay, wait for the scannable QR (no receipt yet).
      const payQr = async () => { await chooseSwish(); await payButton().click(); await qrPanel().locator('img[data-payment-qr]').waitFor(); };
      // Separate anonymous phone context: no renter cookies/storage, only the scanned capability and shared mock server state.
      const phone = async scenario => {
        const href = await dialog.getByRole('link', { name: 'Open simulator on this device' }).getAttribute('href'); assert.match(href, /\/pay#token=[a-f0-9]{64}$/);
        const phoneContext = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, serviceWorkers: 'block' });
        try {
          await phoneContext.route('**/api/**', marketRoute);
          assert.deepEqual(await phoneContext.cookies(), [], 'phone starts without renter cookies');
          const p = await phoneContext.newPage(); p.setDefaultTimeout(6000); p.setDefaultNavigationTimeout(20000); await p.goto(href, { waitUntil: 'domcontentloaded' });
          assert.equal(await p.evaluate(() => sessionStorage.length), 0, 'phone has no saved renter operation');
          const resolved = p.waitForResponse(r => r.url().includes('/booking-payment-challenges/resolve'));
          await p.getByRole('button', { name: scenario === 'success' ? 'Successful payment' : 'Failed payment', exact: true }).click(); await p.getByRole("button", { name: "Simulate verification", exact: true }).click(); await resolved;
          await p.getByText(scenario === 'success' ? 'Test payment verified' : 'Payment failed').first().waitFor();
        } finally { await phoneContext.close(); await page.bringToFront(); }
      };
      const payAndSettle = async () => { await payQr(); await phone('success'); await paid().waitFor({ timeout: 12000 }); };
      // Old persisted operations (pre-QR UI) are seeded directly: the retired creation controls no longer exist.
      const seed = async (request, bookingId = null) => { legacySeeded = true; return page.evaluate(({ key, value }) => sessionStorage.setItem(key, JSON.stringify(value)), { key: `demo-checkout:${listing.id}:${anna.id}`, value: { selection: { startDate: request.startDate, endDate: request.endDate }, userId: anna.id, request, bookingId } }); };
      const legacyRequest = (extra = {}) => ({ listingId: listing.id, startDate: '2026-11-27', endDate: '2026-11-27', requestId: '12345678-1234-4234-8234-123456789abc', useBalance: false, paymentScenario: 'success', refundPreference: 'original', ...extra });
      const mixedLegacy = (extra = {}) => legacyRequest({ useBalance: true, expectedWalletAppliedOre: 10000, paymentScenario: 'error', refundPreference: 'wallet', ...extra });
      const reloadAt = async () => { await page.reload({ waitUntil: 'networkidle' }); if (dark) await page.evaluate(() => document.documentElement.dataset.theme = 'dark'); };
      listing = fixtureListing;
      await go('/');
      await test('detail photos above content; facts; status/calendar panel and mobile bar; dates accessible before payment choice', async () => {
        await go('/listings/' + listing.id);
        const gallery = page.getByRole('group', { name: listing.title + ' photos', exact: true }); await gallery.waitFor();
        const expected = listingImages(listing).images;
        if (expected.length) {
          const image = gallery.getByRole('img').first(); await image.waitFor(); assert.equal(await image.getAttribute('alt'), expected[0].alt); assert((await image.getAttribute('src')).endsWith(expected[0].src)); assert(await image.evaluate(img => img.complete && img.naturalWidth > 0));
        } else {
          await gallery.getByText('No photos added yet', { exact: true }).waitFor(); assert.equal(await gallery.getByRole('img').count(), 0, 'No-photo listing must show the placeholder, not an image'); assert.equal(await gallery.getByText('Photo unavailable').count(), 0);
        }
        const media = await gallery.boundingBox(), title = await page.getByRole('heading', { name: listing.title, exact: true }).boundingBox(); assert(media.y < title.y);
        assert.equal(await page.locator('dl.hd-facts > .hd-fact').count(), 3);
        assert.equal(await page.getByRole('complementary', { name: 'Booking' }).isVisible(), true, 'Calendar stays visible at every viewport');
        assert.equal(await page.locator('.hd-mbar').isVisible(), mobile);
        assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
        await page.screenshot({ path: path.join(out, mode + '-listing.png'), fullPage: true });
        await fresh(); if (!mobile) await dialog.getByRole('button', { name: 'Change dates', exact: true }).click(); assert(await next().isEnabled());
        assert(await dialog.getByRole('button', { name: /^Sun, 29 Nov 2026,/ }).isDisabled());
      });
      await test('payment choice step: no POST/message before Pay; Swish then demo digits gate Pay; no desktop scenario selector; compact dialog; close/Escape no POST; focus and no overflow', async () => {
        await fresh(); const before = payloads.length, messagesBefore = messagePayloads.length;
        await toPay(); assert.equal(payloads.length, before); assert.equal(messagePayloads.length, messagesBefore);
        assert.equal(await dialog.getByRole('heading', { name: 'Choose payment', exact: true }).count(), 1); assert.doesNotMatch(await dialog.innerText(), /How would you like to pay|Rental amount/); assert.doesNotMatch(await dialog.innerText(), /01\/04|02\/04|03\/04|Next step/);
        assert.equal(await method('Pay with wallet').count(), 0, 'zero wallet hides the wallet choice'); assert.equal(await dialog.getByLabel('Use my balance', { exact: false }).count(), 0, 'the retired mixed balance checkbox is gone');
        assert.equal(await dialog.getByRole('radio').count(), 0, 'no desktop scenario selector'); assert.equal(await dialog.locator('input[name="payment-scenario"]').count(), 0); assert.doesNotMatch(await dialog.innerText(), /Successful|Unsuccessful|Demo QR illustration/);
        assert(await payButton().isDisabled(), 'Pay needs a payment method first'); assert.equal((await payButton().innerText()).trim(), 'Pay'); assert.equal(await payButton().locator('img, svg').count(), 0, 'unselected Pay has no provider icon'); assert(await dialog.getByLabel('Demo mobile number', { exact: true }).isHidden(), 'digits field only revealed after Swish is chosen');
        assert(await dialog.evaluate(el => { const note = el.querySelector('textarea[name="note"]'), methods = el.querySelector('[role="group"][aria-label="Payment method"]'), refund = el.querySelector('input[type="checkbox"]'); return !!(note && methods && refund && (note.compareDocumentPosition(methods) & Node.DOCUMENT_POSITION_FOLLOWING) && (methods.compareDocumentPosition(refund) & Node.DOCUMENT_POSITION_FOLLOWING)); }), 'message precedes payment choices, which precede the refund choice');
        { const pay = method('Pay with Swish'), logo = pay.locator('img[data-brand-logo]'); assert.equal(await logo.count(), 1); await logo.evaluate(img => img.decode()); const info = await logo.evaluate(img => ({ ok: img.complete && img.naturalWidth > 0, alt: img.getAttribute('alt'), w: img.width, h: img.height, provider: img.parentElement.dataset.providerLogo, bg: getComputedStyle(img.parentElement).backgroundColor, over: document.documentElement.scrollWidth - innerWidth })); assert(info.ok && info.alt === '' && info.w > 0 && info.h > 0 && info.provider === 'swish' && info.bg === 'rgb(255, 255, 255)' && info.over <= 0, JSON.stringify(info)); const box = await pay.boundingBox(), lb = await logo.boundingBox(); assert(lb.x >= box.x && lb.x + lb.width <= box.x + box.width, 'logo inside button'); }
        await method('Pay with Swish').click(); assert.equal(await method('Pay with Swish').getAttribute('aria-pressed'), 'true'); assert.equal((await payButton().innerText()).trim(), 'Pay with Swish'); assert.equal(await payButton().locator('img[data-brand-logo]').count(), 0, 'main Pay with Swish CTA has no logo');
        const digits = dialog.getByLabel('Demo mobile number', { exact: true }); if (await phoneRule()) { assert(await payButton().isDisabled(), 'Swish alone is not enough on a phone'); await digits.fill('12345'); assert(await payButton().isDisabled(), 'invalid number keeps Pay disabled'); await digits.fill('0701-234 567'); assert.equal(await digits.inputValue(), DEMO_DIGITS, 'only digits are kept'); } else { assert(await digits.isHidden() || await digits.count() === 0); } assert(await payButton().isEnabled());
        assert(!await dialog.getByLabel('Keep any Swish refund', { exact: false }).isChecked());
        for (let i = 0; i < 12; i++) { await page.keyboard.press('Tab'); assert(await dialog.evaluate(el => el.contains(document.activeElement) || document.activeElement === document.body)); }
        assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)); assert(await dialog.evaluate(el => getComputedStyle(el).animationName === 'none'));
        const box = await dialog.boundingBox(); assert(box.width < width); assert(box.height < 1000); assert(box.x >= 0 && box.y >= 0);
        await page.screenshot({ path: path.join(out, mode + '-checkout.png'), fullPage: true });
        await page.keyboard.press('Escape'); if (await dialog.isVisible()) await page.keyboard.press('Escape'); /* a focused info tip consumes the first Escape */ await dialog.waitFor({ state: 'hidden' });
        assert(await page.evaluate(() => document.activeElement?.tagName === 'BUTTON'));
        await open(); await dialog.getByRole('button', { name: 'Close', exact: true }).click(); assert.equal(payloads.length, before); assert.equal(messagePayloads.length, messagesBefore);
      });
      await test('deferred QR: Pay creates one qr request (paymentFlow qr, no scenario/phone), shows a scannable QR, no receipt or owner message until verified; reopen never pays again', async () => {
        await fresh(); await chooseSwish(); const before = messagePayloads.length;
        await page.evaluate(({ id, userId }) => sessionStorage.setItem(`demo-checkout:${id}:message:${userId}`, JSON.stringify({ body: 'Old optional draft must not send', requestId: crypto.randomUUID(), requestFor: null, sent: false })), { id: listing.id, userId: anna.id });
        await payButton().click(); const qr = qrPanel().locator('img[data-payment-qr]'); await qr.waitFor();
        assert.equal(payloads.length, 1); const sent = payloads[0]; assert.equal(sent.paymentFlow, 'qr'); assert.equal(sent.refundPreference, 'original'); assert.equal(sent.useBalance, false); assert.equal(sent.expectedWalletAppliedOre, 0); assert(!('paymentScenario' in sent)); assert(!JSON.stringify(sent).includes(DEMO_DIGITS));
        assert.equal(booking.paymentFlow, 'qr'); assert.equal(booking.paymentChoice, null); assert.equal(booking.paymentStatus, 'pending'); assert.equal(mints, 1);
        assert(await qr.evaluate(img => img.complete && img.naturalWidth > 0), 'generated QR image decodes'); assert.match(await qr.getAttribute('alt'), /phone camera/);
        const href = await dialog.getByRole('link', { name: 'Open simulator on this device' }).getAttribute('href'); assert.equal(new URL(href).pathname, '/pay'); assert.match(new URL(href).hash, /^#token=[a-f0-9]{64}$/); assert.equal(new URL(href).search, '');
        assert.equal(await dialog.locator('.hd-pay__status--success').count(), 0, 'no success before verified payment'); assert.equal(await paid().count(), 0); assert.equal(await dialog.getByRole('radio').count(), 0, 'no desktop scenario selector after Pay either'); assert.doesNotMatch(await dialog.innerText(), /Payment received|Awaiting owner approval/);
        assert.equal(messagePayloads.length, before); assert.equal(await dialog.getByRole('link', { name: /requests|account/i }).count(), 0, 'Unconfirmed payment must not prompt opening requests');
        await page.screenshot({ path: path.join(out, mode + '-qr.png'), fullPage: true });
        await page.keyboard.press('Escape'); await dialog.waitFor({ state: 'hidden' }); await open(); await qrPanel().locator('img[data-payment-qr]').waitFor(); assert.equal(payloads.length, 1, 'Closing and reopening never pays again'); assert.equal(messagePayloads.length, before);
      });
      await test('verified PAID by the phone turns the receipt green; default original refund; no automatic message on payment or reload', async () => {
        await fresh(); await payQr(); const before = messagePayloads.length;
        await phone('success'); await paid().waitFor({ timeout: 12000 });
        assert.equal(payloads.length, 1); assert.equal(payloads.at(-1).refundPreference, 'original'); assert.equal(resolves.length, 1); assert.deepEqual(Object.keys(resolves[0]).sort(), ['scenario', 'token']); assert.equal(booking.payment.status, 'PAID'); assert.equal(messagePayloads.length, before); assert(gets > 0, 'the dialog learned the outcome by GET, not by a local flag');
        assert.equal(await dialog.locator('.hd-pay__status--success').count(), 1); assert.equal(await dialog.locator('.hd-badge').getByText('Awaiting owner approval').count(), 1); assert.equal(await qrPanel().count(), 0, 'QR is gone after payment');
        assert.equal(await dialog.getByRole('link', { name: 'View my requests' }).getAttribute('href'), '/account#requests');
        try {
          for (const closeBeforeReload of [false, true]) {
            if (closeBeforeReload) { accountItems = []; await fresh(); await payAndSettle(); }
            const posts = payloads.length; accountItems = [booking];
            if (closeBeforeReload) { await dialog.getByRole('button', { name: 'Close', exact: true }).click(); await dialog.waitFor({ state: 'hidden' }); }
            await reloadAt();
            const panel = page.getByRole('complementary', { name: 'Booking' });
            assert.equal(await panel.getByRole('link', { name: 'View request', exact: true }).getAttribute('href'), `/account/requests/${bid}`);
            assert.equal(await panel.getByRole('button', { pressed: true }).count(), 0, 'Verified funded checkout reloads with a blank calendar, closed or not');
            assert(await page.getByRole('button', { name: /^Fri, 27 Nov 2026,/ }).isDisabled(), 'Private pending dates survive reload');
            assert.equal(await dialog.isVisible(), false); assert.equal(await panel.getByRole('button', { name: 'Request to rent', exact: true }).count(), 0, 'No obsolete receipt CTA');
            if (mobile) { assert(await page.locator('.hd-mbar').getByRole('button', { name: 'Choose dates', exact: true }).isVisible()); await open(); }
            const other = page.getByRole('button', { name: /^Sat, 28 Nov 2026,/ }).filter({ visible: true });
            assert(await other.isEnabled(), 'Other dates remain available after either reload path'); await other.click();
            if (mobile) assert(await next().isEnabled()); else assert(await panel.getByRole('button', { name: 'Request to rent', exact: true }).isEnabled());
            assert.equal(payloads.length, posts); assert.equal(messagePayloads.length, before);
          }
        } finally { accountItems = []; }
      });
      await test('phone failure is red and not sent; no owner message; definitive retry uses a new request id and a new QR', async () => {
        await fresh(); await payQr(); const before = messagePayloads.length;
        await phone('error'); await dialog.getByRole('alert').waitFor({ timeout: 12000 });
        assert.match(await dialog.innerText(), /Your request was not sent to the owner/); assert.equal(await dialog.locator('.hd-pay__status--success').count(), 0); assert.equal(messagePayloads.length, before);
        assert.equal(booking.paymentChoice, 'error'); assert.equal(await dialog.getByRole('link', { name: /requests|account/i }).count(), 0);
        await page.keyboard.press('Escape'); await dialog.waitFor({ state: 'hidden' });
        assert.equal(await page.getByRole('link', { name: 'View request in my account', exact: true }).count(), 0, 'Failed payment must not prompt opening requests after closing');
        if (mobile) assert.equal(await page.locator('.hd-mbar').getByRole('button', { name: 'View request', exact: true }).count(), 0, 'Failed mobile bar must not prompt viewing a request');
        const prior = payloads.at(-1).requestId, posts = payloads.length;
        const reset = (mobile ? page.locator('.hd-mbar') : page.getByRole('complementary', { name: 'Booking' })).getByRole('button', { name: /^(Choose other dates|Review failed payment)$/ }).first();
        await reset.click(); assert.equal(payloads.length, posts, 'Opening or resetting after definitive failure never submits');
        if (await dialog.isVisible()) { await dialog.getByRole('button', { name: 'Start a new attempt', exact: true }).click(); await dialog.getByRole('button', { name: 'Close', exact: true }).click(); await dialog.waitFor({ state: 'hidden' }); }
        if (mobile) await open(); await day().waitFor(); await day().click();
        if (!mobile) await open(); await payQr(); assert.equal(payloads.length, posts + 1); assert.notEqual(payloads.at(-1).requestId, prior); assert.equal(messagePayloads.length, before);
        await phone('success'); await paid().waitFor({ timeout: 12000 });
      });
      await test('definitive API rejection stays editable; retry gets a new request id', async () => {
        await fresh(); responseMode = 'reject'; await chooseSwish(); await payButton().click(); await dialog.getByRole('alert').waitFor(); const prior = payloads.at(-1).requestId; responseMode = 'ok'; assert(await payButton().isEnabled()); if (await phoneRule()) assert.equal(await dialog.getByLabel('Demo mobile number', { exact: true }).inputValue(), DEMO_DIGITS); await payButton().click(); await qrPanel().locator('img[data-payment-qr]').waitFor(); assert.notEqual(payloads.at(-1).requestId, prior);
      });
      await test('legacy mixed-wallet UNKNOWN (seeded persisted operation) freezes id/dates/scenario/refund/wallet over close and reload, no message, no retired controls', async () => {
        await fresh(10000); const request = mixedLegacy(); await seed(request); responseMode = 'unknown'; await reloadAt(); const before = messagePayloads.length;
        const recovery = mobile ? page.locator('.hd-mbar').getByRole('button', { name: 'Check payment status', exact: true }) : page.getByRole('button', { name: 'Recover saved request', exact: true }); await recovery.waitFor(); await recovery.click(); await dialog.getByRole('button', { name: 'Retry the same request' }).waitFor();
        assert.equal(await dialog.getByRole('radio').count(), 0); assert.equal(await dialog.getByRole('group', { name: 'Payment method' }).count(), 0, 'frozen operations hide the method choice'); assert.equal(await dialog.getByLabel('Demo mobile number', { exact: true }).count(), 0); assert.equal(await dialog.getByLabel('Use my balance', { exact: false }).count(), 0); assert.equal(await dialog.locator('.hd-pay__status--success').count(), 0); assert.equal(messagePayloads.length, before);
        await dialog.getByRole('button', { name: 'Retry the same request' }).click(); await dialog.getByRole('button', { name: 'Retry the same request' }).waitFor(); const frozen = payloads.at(-1); assert.deepEqual(frozen, request, 'Exact persisted payload, including its legacy scenario/refund/wallet, is retried unchanged');
        const posts = payloads.length, scrollY = await page.evaluate(() => window.scrollY);
        await page.keyboard.press('Escape'); await dialog.waitFor({ state: 'hidden' });
        assert(await recovery.evaluate(el => document.activeElement === el), 'UNKNOWN close restores the recovery trigger');
        assert.equal(await page.evaluate(() => window.scrollY), scrollY); assert.equal(payloads.length, posts);
        await open(); await dialog.getByRole('button', { name: 'Retry the same request' }).click(); await dialog.getByRole('button', { name: 'Retry the same request' }).waitFor(); assert.deepEqual(payloads.at(-1), frozen);
        await reloadAt(); await open(); await dialog.getByRole('button', { name: 'Retry the same request' }).click(); await dialog.getByRole('button', { name: 'Retry the same request' }).waitFor(); assert.deepEqual(payloads.at(-1), frozen);
        assert.equal(messagePayloads.length, before);
      });
      await test('new QR UNKNOWN (lost create response) retries the identical qr payload over close and reload; recovery then yields the QR', async () => {
        await fresh(); responseMode = 'unknown'; await chooseSwish(); await payButton().click(); await dialog.getByRole('button', { name: 'Retry the same request' }).waitFor();
        const frozen = payloads.at(-1); assert.equal(frozen.paymentFlow, 'qr'); assert(!('paymentScenario' in frozen)); assert(!JSON.stringify(frozen).includes(DEMO_DIGITS)); assert.equal(await dialog.getByRole('radio').count(), 0); assert.equal(await dialog.locator('.hd-pay__status--success').count(), 0); assert.equal(await qrPanel().count(), 0, 'No QR before a booking exists');
        assert.equal(await dialog.getByLabel('Demo mobile number', { exact: true }).count(), 0, 'frozen retry carries no digits field');
        await page.keyboard.press('Escape'); await dialog.waitFor({ state: 'hidden' }); await reloadAt(); await open();
        await dialog.getByRole('button', { name: 'Retry the same request' }).click(); await dialog.getByRole('button', { name: 'Retry the same request' }).waitFor(); assert.deepEqual(payloads.at(-1), frozen);
        responseMode = 'ok'; await dialog.getByRole('button', { name: 'Retry the same request' }).click(); await qrPanel().locator('img[data-payment-qr]').waitFor(); assert.deepEqual(payloads.at(-1), frozen); assert.equal(booking.id, bid);
      });
      await test('account-keyed recovery hides another renter payload; expired session preserves same request', async () => {
        await fresh(); responseMode = 'unknown'; await chooseSwish(); await payButton().click(); await dialog.getByRole('button', { name: 'Retry the same request' }).waitFor(); const before = payloads.length, frozen = payloads.at(-1);
        sessionUser = owner; await reloadAt();
        assert.equal(await page.getByRole('button', { name: 'Recover saved request', exact: true }).count(), 0, 'Another account must not see the original recovery payload');
        assert.equal(await page.getByRole('button', { name: 'Retry the same request', exact: true }).count(), 0);
        assert(await page.getByRole('button', { name: 'You can’t rent your own listing', exact: true }).isDisabled());
        assert.equal(payloads.length, before);
        assert.deepEqual(await page.evaluate(({ id, uid }) => JSON.parse(sessionStorage.getItem(`demo-checkout:${id}:${uid}`)).request, { id: listing.id, uid: anna.id }), frozen, 'Account switch leaves the original recovery record intact');
        sessionUser = anna; responseMode = 'login'; await reloadAt(); await open(); await dialog.getByRole('button', { name: 'Retry the same request' }).click(); await dialog.getByRole('link', { name: 'Sign in to the original renter account', exact: true }).waitFor(); assert(await dialog.getByRole('button', { name: 'Retry the same request' }).isDisabled()); assert.deepEqual(payloads.at(-1), frozen);
      });
      await test('legacy direct UNKNOWN booking (seeded) recovers by GET: no extra POST, no message, becomes verified paid', async () => {
        await fresh(); const request = legacyRequest(); await seed(request, bid); booking = fixtureBooking(request, 'legacy'); await reloadAt(); const messagesBefore = messagePayloads.length;
        await open(); await dialog.getByText(/Payment status not confirmed yet/).waitFor(); const before = payloads.length;
        assert.equal(messagePayloads.length, messagesBefore); assert.equal(await dialog.getByRole('link', { name: /requests|account/i }).count(), 0, 'Unconfirmed payment must not prompt opening requests'); assert.equal(await qrPanel().count(), 0, 'Legacy direct bookings never get a QR');
        booking = fixtureBooking(request, 'legacy-paid'); await paid().waitFor({ timeout: 12000 }); assert(gets > 0); assert.equal(payloads.length, before); assert.equal(messagePayloads.length, messagesBefore);
      });
      const state = name => dialog.locator(`[data-payment-state="${name}"]`);
      const noOverflow = async () => { assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)); assert(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth + 1)); const box = await dialog.boundingBox(); assert(box.x >= 0 && box.x + box.width <= width); };
      const anim = locator => locator.first().evaluate(el => getComputedStyle(el).animationName);
      await test('visual: submitting shows immediate decorative waiting; reduced motion static; QR then paid hero, yellow pending approval, focus return', async () => {
        await fresh(); await chooseSwish(); slowMs = 1500; await page.emulateMedia({ reducedMotion: 'no-preference' });
        await payButton().click(); await state('submitting').waitFor({ timeout: 1000 });
        assert.equal((await state('submitting').innerText()).trim(), 'Waiting for payment confirmation.');
        assert.notEqual(await anim(dialog.locator('[data-animate="true"] > span')), 'none', 'orbs move with motion allowed');
        assert.equal(await dialog.locator('[data-animate]').getAttribute('aria-hidden'), 'true'); assert.equal(await dialog.locator('.hd-pay__status--success').count(), 0); assert.doesNotMatch(await dialog.innerText(), /Payment received|\d+ ?%\s*$/m);
        await page.screenshot({ path: path.join(out, mode + '-visual-submitting.png') });
        await page.emulateMedia({ reducedMotion: 'reduce' }); assert.equal(await anim(dialog.locator('[data-animate="true"] > span')), 'none', 'reduced motion: static circles');
        await qrPanel().locator('img[data-payment-qr]').waitFor(); slowMs = 0; assert.equal(await paid().count(), 0, 'a QR is not a payment');
        await phone('success'); await paid().waitFor({ timeout: 12000 });
        const hero = dialog.locator('.hd-pay__status--success'); assert.equal(await hero.count(), 1); assert.match(await hero.evaluate(el => getComputedStyle(el).backgroundImage), /linear-gradient/);
        assert.equal(await anim(hero.locator('span[aria-hidden="true"] > span')), 'none', 'reduced motion: static sparkles'); assert.equal(await anim(hero.locator('svg path')), 'none', 'reduced motion: static check');
        assert.match(await hero.evaluate(el => getComputedStyle(el).borderBottomLeftRadius), /%|px/);
        const badge = dialog.locator('.hd-badge').filter({ hasText: 'Awaiting owner approval' }); assert.equal(await badge.count(), 1);
        const [r, g, b] = (await badge.evaluate(el => getComputedStyle(el).backgroundColor)).match(/\d+/g).map(Number); assert(r > b + 40 && g > b + 20, 'approval badge is yellow: ' + [r, g, b]);
        const text = await dialog.innerText(); assert.match(text, /Swish test simulator — no real money/); assert.match(text, /not booked or confirmed until the owner approves/); assert.doesNotMatch(text, /Booked · owner approved|BankID/);
        assert.match(text, new RegExp('Total\\s+SEK\\s+' + listing.dailyPriceSek)); await dialog.locator('details > summary', { hasText: 'Payment details' }).click(); assert.match(await dialog.innerText(), new RegExp('Swish test payment\\s+SEK\\s+' + listing.dailyPriceSek)); assert.match(text, /Requested 27 Nov 2026, 13:00/, 'persisted createdAt in Stockholm time');
        await noOverflow(); await page.screenshot({ path: path.join(out, mode + '-visual-paid.png') }); await dialog.screenshot({ path: path.join(out, mode + '-visual-paid-dialog.png') });
        let posts = payloads.length, scrollY = await page.evaluate(() => window.scrollY);
        await page.keyboard.press('Escape'); await assertFinishedFocus(scrollY, posts);
        for (const close of ['button', '30-second auto-close']) {
          await fresh(); await payAndSettle();
          posts = payloads.length; scrollY = await page.evaluate(() => window.scrollY);
          if (close === 'button') await dialog.getByRole('button', { name: 'Close', exact: true }).click();
          else {
            await dialog.getByText('This window closes in 30 seconds.', { exact: false }).waitFor();
            await page.waitForTimeout(1000); assert(await dialog.isVisible(), 'Receipt does not dismiss immediately');
            await dialog.waitFor({ state: 'hidden', timeout: 35000 }); // Actual production 30-second timer.
          }
          await assertFinishedFocus(scrollY, posts);
        }
      });
      await test('visual: waiting QR stays distinct from success; legacy UNKNOWN waits visibly without success; UNKNOWN retry payload unchanged', async () => {
        await fresh(); await payQr();
        assert.equal(await dialog.locator('.hd-pay__status--success, svg path').count(), 0); assert.equal(await dialog.locator('.hd-badge').count(), 0); assert.doesNotMatch(await dialog.innerText(), /Requested |Payment received/);
        await noOverflow(); await page.screenshot({ path: path.join(out, mode + '-visual-pending.png') }); await page.keyboard.press('Escape');
        await fresh(); const request = legacyRequest(); await seed(request, bid); booking = fixtureBooking(request, 'legacy'); await reloadAt(); await open(); await state('checking').waitFor();
        assert.match(await state('checking').innerText(), /Waiting for payment confirmation|Payment outcome unknown/); assert.equal(await dialog.locator('.hd-pay__status--success, svg path').count(), 0);
        assert.equal(await dialog.locator('[data-animate="true"]').count(), 1); assert.equal(await dialog.locator('.hd-badge').count(), 0); assert.doesNotMatch(await dialog.innerText(), /Requested |\d{1,2}:\d{2}|Payment received/);
        await noOverflow(); await page.screenshot({ path: path.join(out, mode + '-visual-legacy-pending.png') }); await page.keyboard.press('Escape');
        await fresh(); responseMode = 'unknown'; await chooseSwish(); await payButton().click(); await state('unknown').waitFor(); const frozen = payloads.at(-1);
        assert.equal(await dialog.locator('[data-animate="false"]').count(), 1, 'nothing animates while no one is checking'); assert.match(await state('unknown').innerText(), /Payment outcome unknown[\s\S]*not confirmed yet/);
        await page.screenshot({ path: path.join(out, mode + '-visual-unknown.png') });
        await dialog.getByRole('button', { name: 'Retry the same request' }).click(); await state('unknown').waitFor(); assert.deepEqual(payloads.at(-1), frozen); assert.equal(await dialog.locator('.hd-pay__status--success').count(), 0);
      });
      await test('visual: confirmed distinct from pending approval; failed and refunded distinct', async () => {
        await fresh(); await payAndSettle(); booking = { ...booking, status: 'confirmed', approvedAt: now };
        await dialog.getByRole('heading', { name: 'Booking confirmed', exact: true }).waitFor({ timeout: 12000 }); assert.equal(await dialog.getByText('Booked · owner approved', { exact: true }).count(), 1); assert.equal(await dialog.getByText('Awaiting owner approval').count(), 0);
        await noOverflow(); await page.screenshot({ path: path.join(out, mode + '-visual-confirmed.png') }); await page.keyboard.press('Escape');
        await fresh(); await payQr(); await phone('error'); await dialog.getByRole('alert').waitFor({ timeout: 12000 });
        assert.notEqual(await dialog.locator('.hd-pay__status--error').evaluate(el => getComputedStyle(el).boxShadow), 'none'); assert.equal(await dialog.locator('[data-payment-state], .hd-pay__status--success').count(), 0);
        await page.screenshot({ path: path.join(out, mode + '-visual-failed.png') }); await page.keyboard.press('Escape');
        await fresh(); await payQr(); booking = { ...booking, status: 'declined', paymentStatus: 'refunded', originalRefundOre: booking.swishAmountOre };
        await dialog.getByText(/Your request was declined\./).waitFor({ timeout: 12000 }); assert.equal(await dialog.locator('[data-payment-state], .hd-pay__status--success, .hd-badge').count(), 0); assert.match(await dialog.innerText(), /refunded to your original payment source/); assert.doesNotMatch(await dialog.innerText(), /Total|Listing|Dates/);
        await page.waitForTimeout(1200); assert.equal(await dialog.getByText(/Your request was declined/).count(), 1, 'refund shown, not dismissed early'); await dialog.waitFor({ state: 'hidden', timeout: 11500 }); // auto-closes 10 s after the final refund appears
        await page.screenshot({ path: path.join(out, mode + '-visual-refunded.png') }); await page.keyboard.press('Escape');
      });
      await test('full wallet chooses Pay with wallet then Pay: no QR/digits/scenario/refund choice, direct funded request', async () => {
        await fresh(100000); await chooseWallet(); assert.equal(await method('Pay with wallet').getAttribute('aria-pressed'), 'true'); assert.equal((await payButton().innerText()).trim(), 'Pay with wallet'); assert(await dialog.getByLabel('Demo mobile number', { exact: true }).isHidden(), 'wallet needs no phone number'); assert.equal(await payButton().locator('svg[data-wallet-icon]').count(), 1, 'wallet CTA shows its decorative wallet icon'); assert.equal(await dialog.getByRole('img').count(), 0); assert.equal(await payButton().locator('img[data-brand-logo]').count(), 0, 'wallet-only Pay carries no Swish logo'); assert.equal(await dialog.locator('input[name="payment-scenario"]').count(), 0); assert.equal(await dialog.getByRole('radio').count(), 0); assert(await dialog.getByLabel('Keep any Swish refund', { exact: false }).isHidden()); assert.match(await dialog.innerText(), /Your wallet pays the full amount\. No Swish payment is needed\./);
        assert(await payButton().isEnabled()); await payButton().click(); await paid().waitFor(); const sent = payloads.at(-1);
        assert.equal(sent.useBalance, true); assert.equal(sent.expectedWalletAppliedOre, listing.dailyPriceSek * 100); assert(!('paymentScenario' in sent)); assert(!('paymentFlow' in sent), 'no QR flow without a Swish part'); assert(!('refundPreference' in sent)); assert.equal(mints, 0, 'no QR challenge for wallet-only'); assert.equal(await qrPanel().count(), 0);
        await dialog.locator('details > summary', { hasText: 'Payment details' }).click(); assert.match(await dialog.innerText(), /Balance reserved/); assert.doesNotMatch(await dialog.innerText(), /Wallet used/, 'awaiting approval: wallet contribution is funded/reserved, not spent');
      });
      await test('insufficient wallet: wallet button disabled with exact shortfall (no mixed payment); Swish pays the full amount; legacy mixed funds remain recoverable', async () => {
        await fresh(10000); await toPay(); const wallet = method('Pay with wallet'); assert(await wallet.isDisabled(), 'wallet that cannot cover the total is disabled, not mixed'); assert.match(await dialog.innerText(), new RegExp('SEK\\s+100 available; SEK\\s+' + listing.dailyPriceSek + ' needed\\. Choose Swish to pay the full amount\\.'));
        assert.equal(await wallet.getAttribute('aria-describedby'), 'wallet-insufficient'); assert.doesNotMatch(await dialog.innerText(), /Swish pays the remaining/);
        await payQr(); const sent = payloads.at(-1); assert.equal(sent.useBalance, false); assert.equal(sent.expectedWalletAppliedOre, 0); assert.equal(sent.paymentFlow, 'qr'); assert.equal(booking.walletAppliedOre, 0); assert.equal(booking.swishAmountOre, listing.dailyPriceSek * 100);
        // A pre-QR mixed request that already reserved wallet funds is still recoverable and resolves by GET.
        await fresh(0); const request = mixedLegacy(); await seed(request, bid); booking = fixtureBooking(request, 'legacy'); await reloadAt(); await open();
        assert.equal(await dialog.getByRole('group', { name: 'Payment method' }).count(), 0); await dialog.getByText(/Payment status not confirmed yet/).waitFor(); await dialog.locator('details > summary', { hasText: 'Payment details' }).click(); assert.match(await dialog.innerText(), /Balance reserved\s+SEK\s+100/); assert.equal(await qrPanel().count(), 0); const posts = payloads.length;
        booking = fixtureBooking(request, 'legacy-paid'); await paid().waitFor({ timeout: 12000 }); assert.equal(payloads.length, posts, 'recovery never posts again'); { const d = dialog.locator('details').filter({ has: page.locator('summary', { hasText: 'Payment details' }) }).first(); if (!await d.evaluate(el => el.open)) await d.locator('summary').first().click(); } assert.match(await dialog.innerText(), /Balance reserved\s+SEK\s+100/); assert.match(await dialog.innerText(), /Swish test payment\s+SEK\s+170/); assert.equal(booking.walletAppliedOre, 10000); assert.equal(booking.swishAmountOre, 17000); assert.equal(booking.totalOre, 27000);
      });
      await test('wallet quote changed requires a reviewed fresh choice and a new request id (wallet no longer covers: Swish pays all)', async () => {
        await fresh(100000); await chooseWallet(); responseMode = 'wallet_changed'; await payButton().click(); await dialog.getByRole('alert').waitFor(); const frozen = payloads.at(-1);
        assert.equal(frozen.useBalance, true); assert.equal(frozen.expectedWalletAppliedOre, listing.dailyPriceSek * 100); await dialog.getByText(/SEK\s+50 available/).waitFor(); assert(await method('Pay with wallet').isDisabled(), 'the changed wallet can no longer cover the total'); responseMode = 'ok';
        await method('Pay with Swish').click(); await fillDemo(); await payButton().click(); await qrPanel().locator('img[data-payment-qr]').waitFor();
        assert.equal(payloads.at(-1).useBalance, false); assert.equal(payloads.at(-1).expectedWalletAppliedOre, 0); assert.equal(payloads.at(-1).paymentFlow, 'qr'); assert.notEqual(payloads.at(-1).requestId, frozen.requestId);
      });
      await test('date conflict cannot charge again until new dates are chosen', async () => {
        await fresh(); await chooseSwish(); responseMode = 'dates_unavailable'; await payButton().click(); await dialog.getByRole('alert').waitFor(); const before = payloads.length;
        assert(await payButton().isDisabled()); assert.equal(payloads.length, before); await dialog.getByRole('button', { name: 'Change dates', exact: true }).click(); assert(await next().isDisabled());
      });
      await test('mobile chosen dates reopen directly at payment; amount cap blocks mutation', async () => {
        await fresh(); await toPay(); const before = payloads.length; await page.keyboard.press('Escape'); await open(); assert(await method('Pay with Swish').isVisible()); assert.equal(await next().count(), 0);
        await page.keyboard.press('Escape'); checkoutCap = 1; await page.reload({ waitUntil: 'networkidle' });
        if (mobile) { await open(); await day().click(); await day().click(); assert(await next().isDisabled()); } else { await day().click(); await day().click(); assert(await page.getByRole('button', { name: 'Request to rent', exact: true }).isDisabled()); assert.match(await page.getByRole('complementary', {name:'Booking'}).innerText(), /supported numeric storage range/); }
        assert.equal(payloads.length, before);
      });
      await test('owner cannot rent own listing; no payment mutation', async () => {
        await fresh(); await page.keyboard.press('Escape'); sessionUser = owner; await page.reload({ waitUntil: 'networkidle' }); const before = payloads.length;
        if (mobile) { await open(); await day().click(); await day().click(); assert(await next().isDisabled()); assert.match(await dialog.innerText(), /You can’t rent your own listing/); }
        else assert(await page.getByRole('button', { name: 'You can’t rent your own listing', exact: true }).isDisabled());
        assert.equal(payloads.length, before);
      });
      await test('note field: placeholder centred when empty, auto-grows 48..144px, then scrolls; shrinks on delete', async () => {
        await fresh(); await toPay();
        const box = dialog.locator('textarea[name="note"]'); assert.equal(await dialog.getByLabel('Message to the owner (optional)', { exact: true }).count(), 1);
        const m = () => box.evaluate(el => { const c = getComputedStyle(el); return { h: el.getBoundingClientRect().height, pt: parseFloat(c.paddingTop), pb: parseFloat(c.paddingBottom), lh: parseFloat(c.lineHeight), oy: c.overflowY, capped: el.dataset.capped, sh: el.scrollHeight, ch: el.clientHeight, top: el.scrollTop, sw: c.scrollbarWidth, ta: c.textAlign }; });
        const shot = async n => { await box.scrollIntoViewIfNeeded(); await dialog.screenshot({ path: path.join(out, mode + '-note-' + n + '.png') }); };
        let r = await m(); assert.equal(r.h, 48); assert.equal(r.pt, r.pb); assert.equal(r.pt + r.lh + r.pb + 2, 48, 'one 24px line (placeholder) is vertically centred'); assert.equal(r.oy, 'hidden'); assert.equal(r.sw, 'thin');
        const fit = await box.evaluate(el => { const c = getComputedStyle(el), s = document.createElement('span'); s.textContent = el.placeholder; s.style.cssText = 'position:absolute;visibility:hidden;white-space:nowrap;font:' + c.font; document.body.append(s); const w = s.getBoundingClientRect().width; s.remove(); return { w, avail: el.clientWidth - parseFloat(c.paddingLeft) - parseFloat(c.paddingRight), sh: el.scrollHeight, ch: el.clientHeight, placeholder: el.placeholder }; });
        assert.equal(fit.placeholder, 'Pickup time or a question'); assert(fit.w <= fit.avail, 'placeholder fits one line inside padding: ' + fit.w + ' <= ' + fit.avail); assert(fit.sh <= fit.ch, 'empty placeholder does not wrap or scroll'); console.log(JSON.stringify({ mode, placeholderWidth: fit.w, availableWidth: fit.avail }));
        await shot('empty');
        await box.fill('One line'); r = await m(); assert.equal(r.h, 48); assert.equal(r.ta, 'start'); await shot('1line');
        await box.fill('a\nb\nc'); r = await m(); assert.equal(r.h, 96); assert.equal(r.oy, 'hidden'); await shot('3line');
        const long = Array.from({ length: 40 }, (_, i) => 'Line ' + (i + 1) + ' of a long message').join('\n');
        await box.fill(long); r = await m(); assert.equal(r.h, 144); assert.equal(r.capped, 'true'); assert.equal(r.oy, 'auto'); assert(r.sh > r.ch); assert(r.top > 0, 'caret at end scrolls to the end'); await box.evaluate(el => { el.scrollTop = 0; }); r = await m(); assert.equal(r.top, 0, 'filled content is top aligned'); await shot('capped');
        await box.evaluate(el => { el.scrollTop = el.scrollHeight; }); r = await m(); assert(r.top > 0, 'remaining content scrolls'); assert.equal(r.h, 144); await shot('scrolled');
        assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
        await box.fill('a\nb\nc'); r = await m(); assert.equal(r.h, 96); await box.fill(''); r = await m(); assert.equal(r.h, 48); assert.equal(r.oy, 'hidden');
        await box.fill('x'.repeat(1200)); assert.equal((await box.inputValue()).length, 1000); r = await m(); assert.equal(r.h, 144);
      });
      await test('note: trimmed, frozen with UNKNOWN retry over reload, saved only via POST /bookings; empty note omitted', async () => {
        await fresh(); await chooseSwish(); const chats = messagePayloads.length;
        const box = dialog.getByLabel('Message to the owner (optional)', { exact: true });
        assert.equal(await box.getAttribute('maxlength'), '1000'); await box.fill('  Pick-up after 9am  '); responseMode = 'unknown';
        await payButton().click(); await dialog.getByRole('button', { name: 'Retry the same request' }).waitFor();
        const frozen = payloads.at(-1); assert.equal(frozen.note, 'Pick-up after 9am'); assert.equal(await dialog.getByLabel('Message to the owner (optional)').count(), 0, 'frozen note is not editable');
        assert.match(await dialog.innerText(), /retry resends the same note unchanged/); assert.doesNotMatch(await dialog.innerText(), /note was saved/);
        await reloadAt(); await open(); await dialog.getByRole('button', { name: 'Retry the same request' }).click(); await dialog.getByRole('button', { name: 'Retry the same request' }).waitFor(); assert.deepEqual(payloads.at(-1), frozen);
        responseMode = 'ok'; await dialog.getByRole('button', { name: 'Retry the same request' }).click(); await qrPanel().locator('img[data-payment-qr]').waitFor(); assert.deepEqual(payloads.at(-1), frozen); assert.equal(booking.note, 'Pick-up after 9am');
        await phone('success'); await paid().waitFor({ timeout: 12000 });
        assert.match(await dialog.innerText(), /note was saved with the request/); assert.equal(messagePayloads.length, chats, 'no conversation/message request');
        await page.screenshot({ path: path.join(out, mode + '-note-paid.png') });
        await fresh(); await payAndSettle(); assert(!('note' in payloads.at(-1))); assert.doesNotMatch(await dialog.innerText(), /note was saved/);
      });
      await test('one click requests a one-day rental (start=end); second later click extends to 2 days', async () => {
        balance = 0; sessionUser = anna; responseMode = 'ok'; await page.evaluate(() => sessionStorage.clear()); await go('/listings/' + listing.id);
        if (mobile) await open(); await day().waitFor(); await day().click();
        if (mobile) { assert(await next().isEnabled()); await next().click(); } else { const btn = page.getByRole('button', { name: 'Request to rent', exact: true }); assert(await btn.isEnabled()); assert.match(await page.getByRole('complementary', { name: 'Booking' }).innerText(), /× 1 day/); await btn.click(); }
        await chooseSwish(); await payButton().click(); await qrPanel().locator('img[data-payment-qr]').waitFor();
        assert.equal(payloads.at(-1).startDate, '2026-11-27'); assert.equal(payloads.at(-1).endDate, '2026-11-27');
        await page.evaluate(() => sessionStorage.clear()); await go('/listings/' + listing.id); if (mobile) await open(); await day().click();
        await page.getByRole('button', { name: /^Sat, 28 Nov 2026,/ }).filter({ visible: true }).click();
        const panel = mobile ? dialog : page.getByRole('complementary', { name: 'Booking' }); assert.match(await panel.innerText(), mobile ? /End\s+Sat, 28 Nov 2026/ : /× 2 days/);
        if (!mobile) { assert.doesNotMatch(await panel.innerText(), /Renter booking fee|Use my balance|Total to pay/, 'initial panel shows only dates + subtotal'); }
      });
      await test('no chat entry points: owner section, nav, old routes redirect; no conversation requests', async () => {
        await fresh(); await page.keyboard.press('Escape'); await dialog.waitFor({ state: 'hidden' });
        assert.equal(await page.getByRole('button', { name: /Message|Contact owner/i }).count(), 0); assert.equal(await page.getByRole('link', { name: /Message|Contact owner/i }).count(), 0);
        if (mobile) await page.getByRole('button', { name: /^Menu/ }).click(); else await page.locator('details summary').filter({ visible: true }).last().click();
        assert.equal(await page.locator('a[href="/messages"], a[href="/requests/inbox"]').filter({ visible: true }).count(), 0);
        for (const route of ['/messages', '/messages/' + bid, '/requests/inbox']) { await page.goto(base + route, { waitUntil: 'networkidle' }); assert.equal(new URL(page.url()).pathname, '/account/requests', route); }
        await page.goto(base + '/requests', { waitUntil: 'networkidle' }); assert.equal(await page.getByRole('link', { name: /replies/i }).count(), 0);
        assert.equal(messagePayloads.length, 0, JSON.stringify(messagePayloads));
      });
      await test('avatar red dot = funded unexpired requests awaiting my approval; gone after approval', async () => {
        const pend = (extra = {}) => ({ ...fixtureBooking({ startDate: '2026-12-01', endDate: '2026-12-01' }, 'paid'), holdExpiresAt: '2099-01-01T00:00:00.000Z', ...extra });
        const dot = () => page.locator('[aria-label*="your approval"]').filter({ visible: true });
        const home = async () => { await page.goto(base + '/requests', { waitUntil: 'networkidle' }); await page.waitForTimeout(300); };
        sessionUser = owner; accountItems = [pend()]; await home(); await dot().first().waitFor(); assert.match(await dot().first().getAttribute('aria-label'), /1 request needs your approval/);
        await page.screenshot({ path: path.join(out, mode + '-approval-dot.png') });
        sessionUser = anna; await home(); assert.equal(await dot().count(), 0, 'renter of the same request sees no dot');
        sessionUser = owner; accountItems = [pend({ holdExpiresAt: '2026-11-01T00:00:00.000Z' }), pend({ status: 'declined' }), pend({ paymentStatus: 'pending', status: 'pending_payment' })]; await home(); assert.equal(await dot().count(), 0, 'expired/closed/unfunded (including a QR request still waiting for the phone)');
        accountItems = [pend()]; await home(); await dot().first().waitFor(); accountItems = [pend({ status: 'confirmed' })];
        await page.evaluate(() => window.dispatchEvent(new Event('booking-approvals-changed'))); await page.waitForTimeout(500); assert.equal(await dot().count(), 0, 'cleared after approval event');
        await home(); assert.equal(await dot().count(), 0, 'cleared after reload'); sessionUser = anna; accountItems = [];
      });
      await context.close();
      }
    }
  } finally { await browser.close(); catalogueApi.close(); }
  if (results.some(r => r.status === 'FAIL')) process.exitCode = 1;
})().catch(e => { console.error(e); process.exitCode = 1; });
