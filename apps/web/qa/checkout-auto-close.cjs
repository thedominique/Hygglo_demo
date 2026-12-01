/* Isolated browser fixtures (mock market API, fake browser clock): checkout auto-close delays. NOT live payment verification.
 * First npm ci --ignore-scripts && npm run build -w @demo/contracts.
 * Start local Next with API_BASE_URL pointing to a public read-only catalogue API.
 * QA_BASE=http://127.0.0.1:4323 PLAYWRIGHT_MODULE=/path/to/playwright-core CHROME_PATH=/path/to/chrome node apps/web/qa/checkout-modal.cjs
 * Every browser /api/market request is intercepted; every other browser API mutation is blocked.
 */
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright-core');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { listingImages } = require('../lib/listing-images.ts');
const { bookingSchema, availabilitySchema, calculateBookingPricing } = require('@demo/contracts');
const base = process.env.QA_BASE || 'http://127.0.0.1:4332';
assert(['127.0.0.1', 'localhost'].includes(new URL(base).hostname), 'Fixtures must run against a local app');
const out = path.resolve(process.env.QA_OUTPUT || 'apps/web/qa/output');
fs.mkdirSync(out, { recursive: true });
const anna = { id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', name: 'Anna Lind', email: 'anna@demo.example' };
const owner = { id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', name: 'Fictional Owner', email: 'owner@demo.example' };
const bid = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const now = '2026-11-27T12:00:00.000Z';
const results = [];
(async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH, headless: true });
  try {
    for (const width of (process.env.QA_WIDTHS || '390,768,1280').split(',').map(Number)) {
      for (const dark of (process.env.QA_THEME ? [process.env.QA_THEME === 'dark'] : [false, true])) {
      const mobile = width < 1024;
      const mode = `${width}-${dark ? "dark" : "light"}`;
      const context = await browser.newContext({ viewport: { width, height: 1000 }, isMobile: mobile, hasTouch: mobile, reducedMotion: 'reduce', serviceWorkers: 'block' });
      const page = await context.newPage();
      page.setDefaultTimeout(6000);
      let simulatorAvailable = true, checkoutCap = 1000;
      let balance = 0, responseMode = 'paid', booking, payloads = [], actionPayloads = [], accountItems = [], gets = 0;
      let listing, messagePayloads = [], messageResponse = "ok", sessionUser = anna, bookingLists = 0, slowMs = 0;
      const fixtureBooking = (body, state = 'paid') => {
        const totalOre = listing.dailyPriceSek * 100;
        const walletAppliedOre = body.expectedWalletAppliedOre || 0;
        const swishAmountOre = totalOre - walletAppliedOre;
        return bookingSchema.parse({ id: bid, listingId: listing.id, listingTitle: listing.title,
          renter: anna, owner, startDate: body.startDate, endDate: body.endDate, days: 1, dailyPriceSek: listing.dailyPriceSek, totalPriceSek: listing.dailyPriceSek,
          status: state === 'paid' ? 'pending_approval' : state === 'failed' ? 'payment_failed' : 'pending_payment', paymentStatus: state === 'paid' ? 'paid' : state === 'failed' ? 'failed' : 'unknown',
          environment: 'mss', payment: swishAmountOre ? { id: bid, environment: 'mss', kind: 'payment', amountOre: swishAmountOre, currency: 'SEK', scenario: body.paymentScenario || 'success', status: state === 'paid' ? 'PAID' : state === 'failed' ? 'ERROR' : 'UNKNOWN', upstreamId: 'A'.repeat(32), paymentReference: null, errorCode: null, errorMessage: null, callbackReceived: false, createdAt: now, updatedAt: now } : null,
          pricing: calculateBookingPricing(totalOre), financialPolicyVersion: 'original-source-v1', refundPreference: body.refundPreference || 'original', originalRefundOre: 0, refundStatus: 'not_needed', ownerEarningsStatus: 'not_started',
          totalOre, walletAppliedOre, swishAmountOre, walletReturnedOre: state === 'failed' ? walletAppliedOre : 0,
          fundingSource: walletAppliedOre ? swishAmountOre ? 'mixed' : 'wallet' : 'swish', note: body.note ?? null, ownerCredited: false, approvedAt: null, holdExpiresAt: now, createdAt: now });
      };
      const fulfill = (route, data, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(data) });
      await context.route('**/api/**', async route => {
        const req = route.request(), url = new URL(req.url()), method = req.method();
        if (!url.pathname.startsWith('/api/market/')) {
          if (!['GET', 'HEAD'].includes(method)) return fulfill(route, { error: { code: 'qa_blocked', message: 'Unmocked mutation blocked' } }, 501);
          return route.continue();
        }
        const endpoint = url.pathname.slice('/api/market'.length);
        if (endpoint === '/auth/session') return fulfill(route, { user: sessionUser });
        if (endpoint.endsWith('/availability')) return fulfill(route, availabilitySchema.parse({ listingId: listing.id, owner, blocked: [{ startDate: '2026-11-29', endDate: '2026-11-29' }], today: '2026-11-27', maxDate: '2027-02-27', checkoutAvailable: simulatorAvailable, checkoutMaxTotalSek: checkoutCap }));
        if (endpoint === '/wallet') return fulfill(route, { balanceOre: balance, entries: [], payouts: [], payoutAvailable: false, maxPayoutOre: 100000 });
        if (endpoint.startsWith('/conversations') || endpoint.includes('/replies') || endpoint === '/my-rental-requests') { messagePayloads.push({ method, endpoint }); return fulfill(route, { error: { code: 'forbidden', message: 'Messaging is paused' } }, 403); }
        if (endpoint === '/bookings' && method === 'POST') {
          const body = req.postDataJSON(); payloads.push(body);
          if (responseMode === 'login') return fulfill(route, { error: { code: 'unauthenticated', message: 'Session expired' } }, 401);
          if (responseMode === 'unknown') return fulfill(route, { error: { code: 'unavailable', message: 'Fixture uncertain outcome' } }, 503);
          if (responseMode === 'wallet_changed') { balance = 5000; return fulfill(route, { error: { code: 'wallet_quote_changed', message: 'Wallet balance changed. Review the updated amount.' } }, 409); }
          if (responseMode === 'dates_unavailable') return fulfill(route, { error: { code: 'dates_unavailable', message: 'These dates are no longer available.' } }, 409);
          if (responseMode === 'reject') return fulfill(route, { error: { code: 'rejected', message: 'Fixture definitive rejection' } }, 422);
          if (slowMs) await new Promise(resolve => setTimeout(resolve, slowMs));
          if (responseMode === 'confirmed') { booking = { ...fixtureBooking(body), status: 'confirmed', approvedAt: now }; return fulfill(route, booking, 201); }
          booking = fixtureBooking(body, responseMode === 'pending' ? 'pending' : responseMode === 'failed' ? 'failed' : 'paid');
          return fulfill(route, booking, 201);
        }
        if (endpoint === '/bookings') { bookingLists++; return fulfill(route, { items: accountItems }); }
        if (endpoint === `/bookings/${bid}`) { gets++; if (responseMode === 'paid') booking = fixtureBooking(payloads.at(-1)); if (responseMode === 'declined') booking = { ...booking, status: 'declined', paymentStatus: 'refunded', originalRefundOre: booking.swishAmountOre }; return fulfill(route, booking); }
        if (endpoint.endsWith('/complete') && method === 'POST') { actionPayloads.push(req.postDataJSON()); const updated = { ...accountItems[0], ownerEarningsStatus: 'available', ownerCredited: true }; accountItems[0] = updated; balance += updated.pricing.ownerNetOre; return fulfill(route, updated); }
        if (!['GET', 'HEAD'].includes(method)) return fulfill(route, { error: { code: 'qa_blocked', message: 'Unmocked market mutation blocked' } }, 501);
        return fulfill(route, { items: [] });
      });
      const test = async (name, fn) => { if (process.env.QA_TEST && !name.includes(process.env.QA_TEST)) return; try { await fn(); results.push({ mode, name, status: 'PASS' }); } catch (e) { results.push({ mode, name, status: 'FAIL', error: e.message }); } console.log(JSON.stringify(results.at(-1))); fs.writeFileSync(path.join(out, 'checkout-results.json'), JSON.stringify(results, null, 2)); };
      const go = async route => { await page.goto(base + route, { waitUntil: 'networkidle' }); if (dark) await page.evaluate(() => document.documentElement.dataset.theme = 'dark'); };
      const dialog = page.getByRole('dialog');
      const day = () => page.getByRole('button', { name: /^Fri, 27 Nov 2026,/ }).filter({ visible: true });
      const next = () => dialog.getByRole('button', { name: 'Continue to payment', exact: true });
      const options = async () => { await toPay(); const details = dialog.locator('details').filter({ has: page.locator('summary', { hasText: /^Payment details$/ }) }).first(); if (!await details.evaluate(el => el.open)) await details.locator('summary').first().click(); };
      const paid = () => dialog.getByRole('heading', { name: 'Payment received', exact: true });
      const open = async () => { if (mobile) await page.locator('.hd-mbar').getByRole('button').click(); else await page.getByRole('button', { name: /^(Request to rent|Recover saved request|View request|Review failed payment|Check payment status)$/ }).filter({ visible: true }).click(); await dialog.waitFor(); };
      const fresh = async (wallet = 0) => { slowMs = 0; balance = wallet; simulatorAvailable = true; checkoutCap = 1000; sessionUser = anna; responseMode = 'paid'; messageResponse = 'ok'; await page.evaluate(() => sessionStorage.clear()); await go('/listings/' + listing.id); if (mobile) await open(); await day().waitFor(); await day().click(); await day().click(); if (!mobile) await open(); };
      const toPay = async () => { if (await next().isVisible()) await next().click(); await dialog.getByRole('button', { name: 'Pay with Swish', exact: true }).or(dialog.getByRole('button', { name: 'Send request using balance', exact: true })).waitFor(); };
      const catalogue = await (await fetch((process.env.QA_CATALOGUE_API || 'https://dominique-hygglo-demo-api.fly.dev') + '/v1/listings')).json();
      listing = catalogue.items.find(item => item.dailyPriceSek > 100 && item.dailyPriceSek <= 1000 && (!process.env.QA_LISTING_ID || item.id === process.env.QA_LISTING_ID));
      assert(listing, 'A one-day listing fits simulator fixtures');
      await page.clock.install({ time: new Date('2026-11-28T10:00:00Z') });
      await go('/');
      const state = name => dialog.locator(`[data-payment-state="${name}"]`);
      const noOverflow = async () => { assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)); assert(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth + 1)); const box = await dialog.boundingBox(); assert(box.x >= 0 && box.x + box.width <= width); };
      // Pauses fake time, then steps 1 ms at a time until the success/final notice is visible; returns nothing, the countdown started within the last 1 ms.
      const freeze = async () => { const t = await page.evaluate(() => Date.now()); await page.clock.pauseAt(t + 10); };
      const stepUntil = async locator => { for (let i = 0; i < 20000; i++) { if (await locator.isVisible()) return; await page.clock.runFor(1); if (i % 20 === 19) await page.waitForTimeout(5); } throw new Error('state never shown'); };
      // Advances fake time in chunks of at most 1 s; one big jump makes the page see timers out of order.
      const advance = async ms => { while (ms > 0) { const c = Math.min(ms, 1000); await page.clock.runFor(c); ms -= c; if (c === 1000) await page.waitForTimeout(8); } await page.waitForTimeout(60); };
      const notice = () => dialog.getByRole('status').filter({ hasText: /This window/ });
      const pay = async () => { await toPay(); await dialog.getByRole('button', { name: 'Pay with Swish' }).click(); };
      for (const [name, mode_, heading] of [['pending approval', 'paid', 'Payment received'], ['confirmed', 'confirmed', 'Booking confirmed']]) {
        await test(`successful payment (${name}) closes at 30 s, not 29.999 s; notice says 30`, async () => {
          await fresh(); await freeze(); responseMode = mode_; await pay(); await stepUntil(dialog.getByRole('heading', { name: heading, exact: true }));
          await notice().waitFor(); assert.match(await notice().innerText(), /closes in 30 seconds/);
          await advance(9990); assert(await dialog.isVisible(), 'not closed at 10 s'); await advance(19998); assert(await dialog.isVisible(), 'open at 29.988 s');
          await advance(10); await page.waitForTimeout(100); assert(await dialog.isVisible(), 'open just before 30 s');
          await advance(3); await dialog.waitFor({ state: 'hidden' }); // 30.001 s
          await page.screenshot({ path: path.join(out, `${mode}-autoclose-${mode_}.png`) });
        });
      }
      await test('keep open cancels the 30 s close', async () => {
        await fresh(); await freeze(); responseMode = 'paid'; await pay(); await stepUntil(paid()); await advance(5000);
        await notice().getByRole('button', { name: 'Keep open' }).click(); assert.match(await notice().innerText(), /stay open/);
        await advance(120000); await page.waitForTimeout(100); assert(await dialog.isVisible()); assert(await paid().isVisible());
      });
      await test('unmounting before 30 s never closes a later dialog', async () => {
        await fresh(); await freeze(); responseMode = 'paid'; await pay(); await stepUntil(paid()); await advance(20000);
        await page.keyboard.press('Escape'); await dialog.waitFor({ state: 'hidden' }); await open(); await paid().waitFor();
        await advance(15000); await page.waitForTimeout(100); assert(await dialog.isVisible(), 'stale timer must not close the reopened dialog');
      });
      await test('declined/refunded final notice still closes at 10 s, not 9.999 s; notice says 10', async () => {
        await fresh(); await freeze(); responseMode = 'pending'; await pay(); await state('checking').waitFor(); responseMode = 'declined';
        await stepUntil(dialog.getByText(/Your request was declined\./)); await notice().waitFor(); assert.match(await notice().innerText(), /closes in 10 seconds/);
        await advance(9000); assert(await dialog.isVisible(), 'open at 9 s'); await advance(998); assert(await dialog.isVisible(), 'open at 9.998 s');
        await advance(3); await dialog.waitFor({ state: 'hidden' });
      });
      await context.close();
      }
    }
  } finally { await browser.close(); }
  if (results.some(r => r.status === 'FAIL')) process.exitCode = 1;
})().catch(e => { console.error(e); process.exitCode = 1; });
