/* Local browser fixtures only. Every browser API request is intercepted; no live writes.
 * QA_BASE=http://127.0.0.1:4470 PLAYWRIGHT_MODULE=/path/to/playwright-core CHROME_PATH=/path/to/chrome node apps/web/qa/listing-repeat-requests.cjs
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright-core');
const { bookingSchema, calculateBookingPricing } = require('@demo/contracts');
const base = process.env.QA_BASE || 'http://127.0.0.1:4470';
assert(['127.0.0.1', 'localhost'].includes(new URL(base).hostname));
const renter = { id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', name: 'Fixture Renter', email: 'renter@demo.example' };
const other = { id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', name: 'Other Fixture', email: 'other@demo.example' };
const owner = { id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd', name: 'Fixture Owner' };
(async () => {
  const { items } = await (await fetch((process.env.QA_CATALOGUE_API || 'https://dominique-hygglo-demo-api.fly.dev') + '/v1/listings')).json();
  const listing = items.find(item => item.dailyPriceSek <= 1000);
  assert(listing);
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH, headless: true });
  fs.mkdirSync('test-results/repeat-requests', { recursive: true });
  try {
    for (const width of (process.env.QA_WIDTHS || '390,1280').split(',').map(Number)) {
      const context = await browser.newContext({ viewport: { width, height: 1000 }, serviceWorkers: 'block', reducedMotion: 'reduce' });
      const page = await context.newPage();
      page.setDefaultTimeout(12000);
      let user = renter, records = [], seededRecords = [], payloads = [], mode = 'paid', releaseLogout, listMode = 'ok';
      const reply = (route, data, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(data) });
      const makeBooking = body => bookingSchema.parse({
        id: payloads.length === 1 ? 'cccccccc-cccc-4ccc-8ccc-cccccccccccc' : payloads.length === 2 ? 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee' : '55555555-5555-4555-8555-555555555555',
        listingId: listing.id, listingTitle: listing.title, renter, owner, startDate: body.startDate, endDate: body.endDate,
        days: 1, dailyPriceSek: listing.dailyPriceSek, totalPriceSek: listing.dailyPriceSek,
        status: mode === 'pending' ? 'pending_payment' : 'pending_approval', paymentStatus: mode === 'pending' ? 'unknown' : 'paid',
        environment: 'mss', payment: null, pricing: calculateBookingPricing(listing.dailyPriceSek * 100),
        totalOre: listing.dailyPriceSek * 100, walletAppliedOre: 0, swishAmountOre: listing.dailyPriceSek * 100,
        walletReturnedOre: 0, fundingSource: 'swish', ownerCredited: false, approvedAt: null,
        holdExpiresAt: '2026-12-01T12:00:00.000Z', createdAt: '2026-11-28T12:00:00.000Z',
      });
      await context.route('**/api/**', async route => {
        const request = route.request(), endpoint = new URL(request.url()).pathname.replace('/api/market', '');
        if (endpoint === '/auth/session') return reply(route, { user });
        if (endpoint === '/auth/logout') { await new Promise(resolve => { releaseLogout = resolve; }); user = null; return reply(route, { user: null }); }
        if (endpoint.endsWith('/availability')) return reply(route, {
          listingId: listing.id, owner, today: '2026-11-28', maxDate: '2027-02-28', checkoutAvailable: true, checkoutMaxTotalSek: 1000,
          blocked: [{ startDate: '2026-11-29', endDate: '2026-11-29' }, ...[...records, ...seededRecords].filter(item => item.status === 'confirmed').map(({ startDate, endDate }) => ({ startDate, endDate }))],
        });
        if (endpoint === '/wallet') return reply(route, { balanceOre: 0 });
        if (endpoint === '/bookings' && request.method() === 'POST') {
          payloads.push(request.postDataJSON());
          if (mode === 'unknown') return reply(route, { error: { code: 'unavailable', message: 'Fixture ambiguous outcome' } }, 503);
          const result = makeBooking(payloads.at(-1)); records.push(result); return reply(route, result, 201);
        }
        // Intentionally include unrelated records: the listing UI must filter both renter and listing.
        if (endpoint === '/bookings' && listMode === 'error') return reply(route, { error: { code: 'unavailable', message: 'Fixture GET failure' } }, 503);
        if (endpoint === '/bookings') return reply(route, { items: [...seededRecords, ...records, ...records.slice(0, 1).map(item => ({ ...item, id: 'ffffffff-ffff-4fff-8fff-ffffffffffff', renter: { ...other, id: '99999999-9999-4999-8999-999999999999' }, startDate: '2026-12-03', endDate: '2026-12-03', note: 'PRIVATE OTHER NOTE' }))] });
        if (endpoint.startsWith('/bookings/')) return reply(route, records.find(item => endpoint.endsWith(item.id)));
        return reply(route, request.method() === 'GET' ? { items: [] } : { error: { code: 'qa_blocked', message: 'Unmocked mutation blocked' } }, request.method() === 'GET' ? 200 : 501);
      });
      const go = () => page.goto(base + '/listings/' + listing.id, { waitUntil: 'networkidle' });
      const panel = page.getByRole('complementary', { name: 'Booking', exact: true });
      const calendar = () => panel.getByRole('table');
      const day = number => panel.getByRole('button', { name: new RegExp(`^.* ${number} Nov 2026,`) });
      const dialog = page.getByRole('dialog');
      const pay = async number => {
        await day(number).click(); // A single click is a complete one-day request.
        await panel.getByRole('button', { name: 'Request to rent', exact: true }).click();
        await dialog.getByRole('heading', { name: 'Choose payment', exact: true }).waitFor();
        await dialog.getByRole('button', { name: 'Pay with Swish', exact: true }).click();
      };
      const close = async () => { await dialog.getByRole('button', { name: 'Close', exact: true }).click(); await dialog.waitFor({ state: 'hidden' }); };
      const fixture = makeBooking({ startDate: '2026-12-05', endDate: '2026-12-05' });
      const confirmedId = '11111111-1111-4111-8111-111111111111';
      const history = [
        ...['declined', 'cancelled', 'expired', 'payment_failed'].map((status, index) => bookingSchema.parse({ ...fixture, id: `22222222-2222-4222-8222-22222222222${index}`, status, paymentStatus: 'refunded', originalRefundOre: fixture.totalOre })),
        bookingSchema.parse({ ...fixture, id: '33333333-3333-4333-8333-333333333333', status: 'confirmed', financialPolicyVersion: 'original-source-v1', ownerEarningsStatus: 'available' }),
        bookingSchema.parse({ ...fixture, id: '44444444-4444-4444-8444-444444444444', status: 'confirmed', startDate: '2026-11-01', endDate: '2026-11-01' }),
      ];
      seededRecords = [...history, bookingSchema.parse({ ...fixture, id: confirmedId, status: 'confirmed' })];
      const assertCompact = async () => {
        const region = panel.getByRole('region', { name: 'Your requests for this listing' });
        assert.equal(await region.locator('details').count(), 0, 'No persistent receipt/history disclosure');
        for (const item of history) assert.equal(await region.locator(`[data-listing-request="${item.id}"]`).count(), 0, 'History hidden on listing');
        assert.doesNotMatch(await region.innerText(), /Paid ·|Swish test payment|Rental total|refund|simulated|Declined|Cancelled|expired/i);
        assert.equal(await region.getByRole('button', { name: /cancel|edit/i }).count(), 0, 'Manage in account, no fake inline actions');
        const link = region.locator(`[data-listing-request="${confirmedId}"]`).getByRole('link', { name: 'View booking', exact: true });
        assert.equal(await link.getAttribute('href'), `/account/requests/${confirmedId}`);
      };
      await go();
      await calendar().waitFor();
      await panel.getByRole('link', { name: 'View booking', exact: true }).waitFor();
      await assertCompact();
      assert(await day(29).isDisabled());
      await pay(28);
      await dialog.getByRole('heading', { name: 'Payment received', exact: true }).waitFor();
      await close();
      await panel.getByText('Awaiting owner response', { exact: true }).waitFor();
      await assertCompact();
      const requestLink = panel.locator(`[data-listing-request="${records[0].id}"]`).getByRole('link', { name: 'View request', exact: true });
      assert.equal(await requestLink.getAttribute('href'), `/account/requests/${records[0].id}`);
      await panel.getByRole('button', { name: 'Choose other dates' }).waitFor({ state: 'hidden' }); // Native close event must commit its React transition.
      assert.equal(await panel.getByRole('button', { name: 'Request to rent', exact: true }).count(), 0, 'Closed success returns to blank progressive selection');
      assert(await day(30).isEnabled(), 'Manual close immediately unlocks different dates');
      assert.equal(await page.evaluate(key => sessionStorage.getItem(key), `demo-checkout:${listing.id}:${renter.id}`), null, 'Settled checkout payload is released, not reused');
      await page.getByRole('button', { name: /28 Nov 2026, your pending request/ }).waitFor();
      assert(await calendar().isVisible());
      const statusBox = await panel.getByRole('region', { name: 'Your requests for this listing' }).boundingBox();
      const calendarBox = await calendar().boundingBox();
      assert(statusBox.y < calendarBox.y);
      assert(!await panel.getByText('PRIVATE OTHER NOTE').count());
      await page.screenshot({ path: `test-results/repeat-requests/${width}-active-request-calendar.png`, fullPage: true });
      await day(30).click();
      assert.equal(await panel.getByText('Date', { exact: true }).count(), 1);
      await panel.getByRole('button', { name: 'Request to rent', exact: true }).waitFor();
      assert.equal(payloads.length, 1, 'Immediate new date after manual close does not auto-submit');
      await page.screenshot({ path: `test-results/repeat-requests/${width}-manual-close-new-date.png`, fullPage: true });
      // Private marks disappear as soon as sign-out starts, before its response.
      if (width < 1024) await page.getByRole('button', { name: /^Menu/ }).click();
      else await page.getByLabel(`Account menu for ${renter.name}`, { exact: true }).click();
      await page.getByRole('button', { name: 'Log out', exact: true }).click();
      await page.getByRole('button', { name: 'Logging out…', exact: true }).waitFor();
      assert.equal(await page.getByRole('button', { name: /your pending request/ }).count(), 0, 'Clear private marks during pending sign-out check');
      assert.equal(await panel.getByText('Awaiting owner response', { exact: true }).count(), 0);
      releaseLogout(); await page.getByRole('button', { name: 'Logging out…', exact: true }).waitFor({ state: 'hidden' });
      user = renter; await go(); await panel.getByText('Awaiting owner response', { exact: true }).waitFor();
      assert.equal(payloads.length, 1, 'Signing back in restores by GET without reposting');
      const a = payloads[0];
      assert.equal(await panel.getByRole('button', { name: 'Choose other dates' }).count(), 0);
      assert(await day(30).isEnabled());
      await assertCompact();
      assert(await day(28).isDisabled());
      await day(30).click();
      assert(await panel.getByText('Selected', { exact: true }).isVisible());
      assert.equal(await panel.getByText('Date', { exact: true }).count(), 1);
      assert.match(await panel.innerText(), /× 1 day/);
      await panel.getByRole('button', { name: 'Request to rent', exact: true }).waitFor();
      assert.equal(payloads.length, 1, 'Manual close and date selection do not submit');
      await page.screenshot({ path: `test-results/repeat-requests/${width}-manual-close-new-date.png`, fullPage: true });
      const pendingClass = await day(28).getAttribute('class'), selectedClass = await day(30).getAttribute('class'), bookedClass = await day(29).getAttribute('class');
      assert.notEqual(pendingClass, selectedClass); assert.notEqual(pendingClass, bookedClass);
      await panel.getByRole('button', { name: 'Request to rent', exact: true }).click();
      await dialog.getByRole('button', { name: 'Pay with Swish', exact: true }).click();
      await dialog.getByRole('heading', { name: 'Payment received', exact: true }).waitFor();
      await dialog.getByText('This window closes in 30 seconds.', { exact: false }).waitFor();
      await dialog.waitFor({ state: 'hidden', timeout: 35000 }); // Real production timer, not accelerated.
      assert.equal(payloads.length, 2); assert.notEqual(a.requestId, payloads[1].requestId);
      assert.equal(payloads[1].startDate, '2026-11-30');
      assert.equal(await panel.getByRole('button', { name: 'Choose other dates' }).count(), 0);
      assert.equal(await panel.getByRole('button', { name: 'Request to rent', exact: true }).count(), 0);
      assert.equal(await panel.getByText('Awaiting owner response', { exact: true }).count(), 2, 'Auto-close preserves both compact requests');
      await panel.getByRole('button', { name: 'Next month', exact: true }).click();
      const december6 = panel.getByRole('button', { name: / 6 Dec 2026, available/ });
      assert(await december6.isEnabled(), 'Auto-close immediately unlocks other dates');
      await december6.click();
      assert.equal(await panel.getByText('Date', { exact: true }).count(), 1, 'One click after auto-close is one day');
      assert.match(await panel.innerText(), /× 1 day/);
      await panel.getByRole('button', { name: 'Request to rent', exact: true }).waitFor();
      assert.equal(payloads.length, 2, 'Auto-close and new selection never submit a payment');
      await page.screenshot({ path: `test-results/repeat-requests/${width}-auto-close-new-date.png`, fullPage: true });
      await panel.getByRole('button', { name: 'Request to rent', exact: true }).click();
      await dialog.getByRole('button', { name: 'Pay with Swish', exact: true }).click();
      await dialog.getByRole('heading', { name: 'Payment received', exact: true }).waitFor(); await close();
      assert.equal(payloads.length, 3); assert.equal(new Set(payloads.map(item => item.requestId)).size, 3);
      assert.equal(payloads[2].startDate, '2026-12-06'); assert.equal(payloads[2].endDate, '2026-12-06');
      await panel.getByRole('button', { name: 'Previous month', exact: true }).click();
      // Approval refreshes public availability; expired/declined own marks disappear on GET.
      records[0] = { ...records[0], status: 'confirmed' };
      records[1] = { ...records[1], status: 'expired', paymentStatus: 'refunded' };
      records[2] = { ...records[2], status: 'expired', paymentStatus: 'refunded' };
      await page.getByRole('button', { name: /28 Nov 2026, booked/ }).waitFor();
      await page.getByRole('button', { name: /30 Nov 2026, your pending request/ }).waitFor({ state: 'hidden' });
      assert.equal(await panel.getByText('Your pending request', { exact: true }).count(), 0);
      user = other; await go(); await calendar().waitFor();
      assert.equal(await panel.getByRole('region', { name: 'Your requests for this listing' }).count(), 0, 'No private request summaries are visible to another account');
      assert.equal(await panel.getByText('Your pending request', { exact: true }).count(), 0);
      user = null; await go(); await calendar().waitFor();
      assert.equal(await panel.getByText('Your pending request', { exact: true }).count(), 0);
      assert(await page.getByRole('button', { name: /28 Nov 2026, booked/ }).isDisabled());
      // An uncertain send cannot become a new request. Reload and retry keep every payload byte.
      user = renter; records = []; seededRecords = []; payloads = []; mode = 'unknown';
      await page.evaluate(() => sessionStorage.clear()); await go(); await calendar().waitFor();
      await pay(28); await dialog.getByRole('button', { name: 'Retry the same request' }).waitFor(); await close();
      const frozen = payloads[0];
      await calendar().waitFor();
      assert.equal(await panel.getByText('Date', { exact: true }).count() + await panel.getByText('Start', { exact: true }).count(), 0, 'unknown recovery hides selection fields without discarding the request');
      assert.equal(await panel.getByRole('button', { name: 'Choose other dates' }).count(), 0);
      assert(await day(30).isDisabled());
      listMode = 'error'; await go(); await panel.getByRole('button', { name: 'Recover saved request' }).click();
      await dialog.getByRole('button', { name: 'Retry the same request' }).click();
      assert.deepEqual(payloads[1], frozen); await close(); listMode = 'ok';
      // A different account sees no frozen payload and cannot overwrite the original key.
      user = other; await go(); await calendar().waitFor(); assert(await day(30).isEnabled());
      user = renter; await go(); await panel.getByRole('button', { name: 'Recover saved request' }).waitFor(); assert(await day(30).isDisabled());
      // A PENDING response also blocks starting B until an authoritative paid GET.
      await page.evaluate(() => sessionStorage.clear()); records = []; payloads = []; mode = 'pending'; await go();
      await pay(28); await dialog.getByText('Payment status not confirmed yet.', { exact: false }).waitFor(); await close();
      assert.equal(await panel.getByRole('button', { name: 'Choose other dates' }).count(), 0); assert(await day(30).isDisabled());
      records[0] = { ...records[0], status: 'pending_approval', paymentStatus: 'paid' };
      await panel.getByRole('button', { name: 'Choose other dates' }).waitFor(); assert.equal(payloads.length, 1);
      // A fresh tab/storage has no original retry payload, but the private GET
      // still prevents B while A is unresolved. Never reconstruct a payment.
      for (const status of ['pending_payment', 'pending_approval']) {
        records[0] = { ...records[0], status, paymentStatus: 'unknown' };
        await page.evaluate(() => sessionStorage.clear()); await go(); await calendar().waitFor();
        const check = panel.getByRole('link', { name: 'Check payment status', exact: true });
        await check.waitFor();
        assert.equal(await check.getAttribute('href'), `/account/requests/${records[0].id}`);
        await panel.getByText('Payment outcome unknown', { exact: true }).waitFor();
        assert.equal(await panel.getByText('Awaiting owner response', { exact: true }).count(), 0);
        assert(await day(30).isDisabled()); assert.equal(payloads.length, 1);
      }
      records[0] = { ...records[0], status: 'pending_approval', paymentStatus: 'paid' };
      await panel.getByRole('link', { name: 'Check payment status', exact: true }).waitFor({ state: 'hidden' });
      assert(await day(30).isEnabled()); assert.equal(payloads.length, 1);
      // An unavailable initial private GET is explained and recoverable, not
      // silently bypassed (which could hide another unresolved payment).
      records = []; listMode = 'error'; await page.evaluate(() => sessionStorage.clear()); await go();
      await panel.getByRole('button', { name: 'Retry loading your requests', exact: true }).waitFor();
      assert(await day(30).isDisabled()); assert.equal(payloads.length, 1);
      listMode = 'ok'; await panel.getByRole('button', { name: 'Retry loading your requests', exact: true }).click();
      await panel.getByRole('button', { name: 'Retry loading your requests', exact: true }).waitFor({ state: 'hidden' });
        for (let i = 0; i < 50 && await day(30).isDisabled(); i++) await page.waitForTimeout(100); // no CTA shows the checking state before a date is chosen
      assert(await day(30).isEnabled()); assert.equal(payloads.length, 1);
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      console.log(`PASS ${width}: status + calendar, distinct B, private marks, approval/expiry GET, UNKNOWN recovery, PENDING freeze, one-day selection`);
      await context.close();
    }
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
