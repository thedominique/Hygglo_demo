/* Local browser fixtures only. Every browser /api request is intercepted; no live writes.
 * QA_BASE=http://127.0.0.1:4493 PLAYWRIGHT_MODULE=/path/to/playwright-core CHROME_PATH=/path/to/chrome node apps/web/qa/progressive-dates.cjs
 * The Next server only reads the public catalogue.
 */
const assert = require('node:assert/strict');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright-core');
const { bookingSchema, calculateBookingPricing } = require('@demo/contracts');
const base = process.env.QA_BASE || 'http://127.0.0.1:4493';
assert(['127.0.0.1', 'localhost'].includes(new URL(base).hostname));
const renter = { id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', name: 'Fixture Renter', email: 'renter@demo.example' };
const owner = { id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd', name: 'Fixture Owner' };
(async () => {
  const { items } = await (await fetch((process.env.QA_CATALOGUE_API || 'https://dominique-hygglo-demo-api.fly.dev') + '/v1/listings')).json();
  const listing = items.find(item => item.dailyPriceSek <= 1000);
  assert(listing);
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH, headless: true });
  try {
    for (const [width, reduced, signedIn] of [[1280, true, false], [1280, true, true], [390, true, false], [390, true, true], [1280, false, true]]) {
      const context = await browser.newContext({ viewport: { width, height: 1000 }, serviceWorkers: 'block', reducedMotion: reduced ? 'reduce' : 'no-preference' });
      const page = await context.newPage(); page.setDefaultTimeout(12000);
      let unknown = false, posts = 0;
      const reply = (route, data, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(data) });
      await context.route('**/api/**', async route => {
        const request = route.request(), endpoint = new URL(request.url()).pathname.replace('/api/market', '');
        if (endpoint === '/auth/session') return reply(route, { user: signedIn ? renter : null });
        if (endpoint.endsWith('/availability')) return reply(route, { listingId: listing.id, owner, today: '2026-11-28', maxDate: '2027-02-28', checkoutAvailable: true, checkoutMaxTotalSek: 100000, blocked: [{ startDate: '2026-11-29', endDate: '2026-11-29' }] });
        if (endpoint === '/wallet') return reply(route, { balanceOre: 0 });
        if (endpoint === '/bookings' && request.method() === 'POST') { posts++; return reply(route, { error: { code: 'unavailable', message: 'Fixture ambiguous outcome' } }, 503); }
        return reply(route, request.method() === 'GET' ? { items: [] } : { error: { code: 'qa_blocked', message: 'blocked' } }, request.method() === 'GET' ? 200 : 501);
      });
      await page.goto(base + '/listings/' + listing.id, { waitUntil: 'networkidle' });
      const panel = page.getByRole('complementary', { name: 'Booking', exact: true });
      const day = n => panel.getByRole('button', { name: new RegExp(`^.* ${n} (Nov|Dec) 2026,`) });
      await panel.getByRole('table').waitFor();
      const has = async (text) => panel.getByText(text, { exact: true }).count();
      const cta = () => signedIn ? panel.getByRole('button', { name: 'Request to rent', exact: true }) : panel.getByRole('link', { name: 'Log in to request', exact: true });
      const barBox = async () => width < 1024 ? page.locator('.hd-mbar').boundingBox() : null;
      // Initial: calendar only, nothing inert.
      for (const t of ['Start', 'End', 'Date']) assert.equal(await has(t), 0, `no ${t} field initially`);
      assert.equal(await panel.getByRole('button', { name: 'Request to rent' }).count() + await panel.getByRole('link', { name: 'Log in to request' }).count(), 0, 'no CTA initially');
      const bar0 = await barBox();
      if (width < 1024) {
        const choose = page.locator('.hd-mbar').getByRole('button', { name: 'Choose dates', exact: true });
        await choose.click(); const dlg = page.getByRole('dialog'); await dlg.waitFor();
        await dlg.getByRole('button', { name: /Close/ }).first().click().catch(() => page.keyboard.press('Escape'));
        await dlg.waitFor({ state: 'hidden' });
      }
      // Single selectable click: Date, total, CTA; keyboard keeps focus.
      await day(30).focus(); await page.keyboard.press('Enter');
      assert.equal(await has('Date'), 1); assert.equal(await has('Start'), 0); assert.equal(await has('End'), 0);
      assert(await day(30).evaluate(el => el === document.activeElement), 'focus stays on day');
      assert.match(await panel.innerText(), /× 1 day/);
      await cta().waitFor(); if (signedIn) assert(await cta().isEnabled());
      const motion = await panel.locator('[class*="reveal"]').first().evaluate(el => getComputedStyle(el).animationName);
      assert.equal(motion === 'none', reduced, `animation ${motion} reduced=${reduced}`);
      const bar1 = await barBox();
      // Same date again: still one day, single field.
      await day(30).click(); assert.equal(await has('Date'), 1); assert.equal(await has('Start'), 0); assert.match(await panel.innerText(), /× 1 day/);
      // Later date: two fields and updated total.
      await day(30).click();
      await panel.getByRole('button', { name: /^Next month|Next month/ }).click();
      await day(2).click();
      for (const t of ['Start', 'End']) assert.equal(await has(t), 1, t);
      assert.equal(await has('Date'), 0);
      assert.match(await panel.innerText(), /× 3 days/);
      assert.equal(await panel.getByRole('button', { name: 'Request to rent', exact: true }).count() + await panel.getByRole('link', { name: 'Log in to request', exact: true }).count(), 1);
      // Earlier date restarts to single.
      await panel.getByRole('button', { name: 'Previous month' }).click();
      await day(30).click(); assert.equal(await has('Date'), 1); assert.equal(await has('End'), 0);
      // Booked day blocked; range across it errors and disables CTA.
      assert(await day(29).isDisabled());
      await day(28).click(); await day(30).click();
      await panel.getByRole('alert').waitFor();
      if (signedIn) assert(await cta().isDisabled());
      // Unknown outcome recovery (signed in only).
      if (signedIn) {
        await day(28).click(); await cta().click();
        const dlg = page.getByRole('dialog'); await dlg.waitFor();
        await dlg.getByRole('button', { name: 'Pay with Swish', exact: true }).click();
        await dlg.getByRole('button', { name: 'Retry the same request' }).waitFor();
        assert.equal(posts, 1); await page.keyboard.press('Escape'); await dlg.waitFor({ state: 'hidden' });
        await panel.getByRole('button', { name: 'Recover saved request' }).waitFor();
        await panel.getByRole('table').waitFor(); // Wait for the calendar to remount after closing checkout.
        assert.equal(await has('Start') + await has('Date'), 0, 'no date fields while recovering');
        assert(await day(30).isDisabled(), 'unknown request keeps calendar frozen');
        assert.equal(await cta().count(), 0, 'cannot start another payment during recovery');
      }
      if (bar0 && bar1) assert(Math.abs(bar0.y + bar0.height - bar1.y - bar1.height) < 1 && Math.abs(bar0.height - bar1.height) < 1, 'sticky bar stays put ' + JSON.stringify([bar0, bar1]));
      console.log(`PASS ${width} reduced=${reduced} signedIn=${signedIn}`);
      await context.close();
    }
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
