/* Focused browser QA for checkout payment visuals: ordinary waiting copy, unknown/failure stay distinct,
 * and the one-shot success badge motion (start/mid/end frames, reduced motion, no layout shift, no replay on polls).
 * Isolated fixtures only: every browser /api/market request is intercepted and every other browser mutation is blocked.
 * No real payments, bookings or AI calls. The catalogue is read with GET only.
 * First npm run build -w @demo/contracts, then build and start the web app locally with API_BASE_URL set to a read-only catalogue API.
 * QA_BASE=http://127.0.0.1:4770 PLAYWRIGHT_MODULE=/path/to/playwright-core CHROME_PATH=/path/to/chrome node apps/web/qa/payment-visuals.cjs
 * Optional: QA_WIDTHS=390,1280 QA_THEME=light|dark QA_MOTION=motion|reduce QA_OUTPUT=dir QA_POLL=0 (skip the 9 s poll check).
 */
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright-core');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { bookingSchema, availabilitySchema, calculateBookingPricing } = require('@demo/contracts');
const base = process.env.QA_BASE || 'http://127.0.0.1:4770';
assert(['127.0.0.1', 'localhost'].includes(new URL(base).hostname), 'Fixtures must run against a local app');
const out = path.resolve(process.env.QA_OUTPUT || 'apps/web/qa/output/payment-visuals');
fs.mkdirSync(out, { recursive: true });
const anna = { id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', name: 'Anna Lind', email: 'anna@demo.example' };
const owner = { id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', name: 'Fictional Owner', email: 'owner@demo.example' };
const bid = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const now = '2026-11-27T12:00:00.000Z';
const WAITING = 'Waiting for payment confirmation.';
const results = [];
const list = (env, all) => (process.env[env] ? process.env[env].split(',') : all);

(async () => {
  const catalogue = await (await fetch((process.env.QA_CATALOGUE_API || 'https://dominique-hygglo-demo-api.fly.dev') + '/v1/listings')).json();
  const listing = catalogue.items.find(item => item.dailyPriceSek > 100 && item.dailyPriceSek <= 1000);
  assert(listing, 'A one-day listing fits simulator fixtures');
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH, headless: true });
  let pollChecked = process.env.QA_POLL === '0';
  try {
    for (const width of list('QA_WIDTHS', ['390', '1280']).map(Number)) for (const theme of list('QA_THEME', ['light', 'dark'])) for (const motion of list('QA_MOTION', ['motion', 'reduce'])) {
      const mobile = width < 1024, dark = theme === 'dark', reduce = motion === 'reduce';
      const mode = `${width}-${theme}-${motion}`;
      const context = await browser.newContext({ viewport: { width, height: 900 }, isMobile: mobile, hasTouch: mobile, reducedMotion: reduce ? 'reduce' : 'no-preference', serviceWorkers: 'block' });
      const page = await context.newPage(); page.setDefaultTimeout(8000);
      let responseMode = 'paid', slowMs = 0, gets = 0, booking;
      const fixtureBooking = (body, state) => {
        const totalOre = listing.dailyPriceSek * 100, walletAppliedOre = 0, swishAmountOre = totalOre;
        const swish = { paid: 'PAID', failed: 'ERROR', checking: 'CREATED', unknown: 'UNKNOWN' }[state];
        return bookingSchema.parse({ id: bid, listingId: listing.id, listingTitle: listing.title, renter: anna, owner, startDate: body.startDate, endDate: body.endDate, days: 1, dailyPriceSek: listing.dailyPriceSek, totalPriceSek: listing.dailyPriceSek,
          status: state === 'paid' ? 'pending_approval' : state === 'failed' ? 'payment_failed' : 'pending_payment',
          paymentStatus: state === 'paid' ? 'paid' : state === 'failed' ? 'failed' : state === 'checking' ? 'pending' : 'unknown',
          environment: 'mss', payment: { id: bid, environment: 'mss', kind: 'payment', amountOre: swishAmountOre, currency: 'SEK', scenario: 'success', status: swish, upstreamId: 'A'.repeat(32), paymentReference: null, errorCode: null, errorMessage: null, callbackReceived: false, createdAt: now, updatedAt: now },
          pricing: calculateBookingPricing(totalOre), financialPolicyVersion: 'original-source-v1', refundPreference: 'original', originalRefundOre: 0, refundStatus: 'not_needed', ownerEarningsStatus: 'not_started',
          totalOre, walletAppliedOre, swishAmountOre, walletReturnedOre: 0, fundingSource: 'swish', note: null, ownerCredited: false, approvedAt: null, holdExpiresAt: now, createdAt: now });
      };
      const fulfill = (route, data, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(data) });
      await context.route('**/api/**', async route => {
        const req = route.request(), url = new URL(req.url()), method = req.method();
        if (!url.pathname.startsWith('/api/market/')) return ['GET', 'HEAD'].includes(method) ? route.continue() : fulfill(route, { error: { code: 'qa_blocked', message: 'Unmocked mutation blocked' } }, 501);
        const endpoint = url.pathname.slice('/api/market'.length);
        if (endpoint === '/auth/session') return fulfill(route, { user: anna });
        if (endpoint.endsWith('/availability')) return fulfill(route, availabilitySchema.parse({ listingId: listing.id, owner, blocked: [], today: '2026-11-27', maxDate: '2027-02-27', checkoutAvailable: true, checkoutMaxTotalSek: 1000 }));
        if (endpoint === '/wallet') return fulfill(route, { balanceOre: 0, entries: [], payouts: [], payoutAvailable: false, maxPayoutOre: 100000 });
        if (endpoint === '/bookings' && method === 'POST') {
          if (slowMs) await new Promise(resolve => setTimeout(resolve, slowMs));
          if (responseMode === 'unknown') return fulfill(route, { error: { code: 'unavailable', message: 'Fixture uncertain outcome' } }, 503);
          booking = fixtureBooking(req.postDataJSON(), responseMode); return fulfill(route, booking, 201);
        }
        if (endpoint === `/bookings/${bid}`) { gets++; return fulfill(route, booking); }
        if (!['GET', 'HEAD'].includes(method)) return fulfill(route, { error: { code: 'qa_blocked', message: 'Unmocked market mutation blocked' } }, 501);
        return fulfill(route, { items: [] });
      });
      const test = async (name, fn) => { try { await fn(); results.push({ mode, name, status: 'PASS' }); } catch (e) { results.push({ mode, name, status: 'FAIL', error: e.message.replace(/\s+/g, ' ').slice(0, 400) }); } console.log(JSON.stringify(results.at(-1))); };
      const dialog = page.getByRole('dialog');
      const shot = name => dialog.screenshot({ path: path.join(out, `${mode}-${name}.png`), animations: 'allow' });
      const day = () => page.getByRole('button', { name: /^Fri, 27 Nov 2026,/ }).filter({ visible: true });
      const next = () => dialog.getByRole('button', { name: 'Continue to payment', exact: true });
      const open = async () => { if (mobile) await page.locator('.hd-mbar').getByRole('button').click(); else await page.getByRole('button', { name: /^(Request to rent|Recover saved request|View request|Review failed payment|Check payment status)$/ }).filter({ visible: true }).click(); await dialog.waitFor(); };
      const toPay = async () => {
        slowMs = 0; responseMode = 'paid'; booking = undefined;
        await page.goto(base + '/listings/' + listing.id, { waitUntil: 'networkidle' }); await page.evaluate(() => sessionStorage.clear());
        await page.goto(base + '/listings/' + listing.id, { waitUntil: 'networkidle' });
        if (dark) await page.evaluate(() => { document.documentElement.dataset.theme = 'dark'; });
        if (mobile) await open(); await day().waitFor(); await day().click(); await day().click(); if (!mobile) await open();
        if (await next().isVisible()) await next().click();
        await dialog.getByRole('button', { name: 'Pay with Swish', exact: true }).waitFor();
      };
      const pay = () => dialog.getByRole('button', { name: 'Pay with Swish', exact: true }).click();
      const state = name => dialog.locator(`[data-payment-state="${name}"]`);
      const text = async () => (await dialog.innerText()).replace(/\s+/g, ' ');

      await test('before paying: demo explanation and tooltip stay', async () => {
        await toPay();
        assert.match(await text(), /Demo payment\. No real money moves\./);
        assert.equal(await dialog.getByRole('button', { name: 'About demo payments' }).count(), 1);
      });

      await test('submitting: waiting panel says only the waiting line; orbs move unless reduced', async () => {
        slowMs = 1500; await pay(); await state('submitting').waitFor({ timeout: 1000 });
        assert.equal((await state('submitting').innerText()).trim(), WAITING);
        const orbs = await dialog.locator('[data-animate="true"] > span').first().evaluate(el => getComputedStyle(el).animationName);
        assert.equal(orbs === 'none', reduce, `orb animation ${orbs}`);
        assert.equal(await dialog.locator('.hd-pay__status--success, [data-receipt-badge]').count(), 0, 'no success before verification');
        await shot('submitting');
        await dialog.getByRole('heading', { name: 'Payment received', exact: true }).waitFor();
      });

      await test('ordinary checking: only the waiting line; no repeated simulator text', async () => {
        await toPay(); responseMode = 'checking'; await pay(); await state('checking').waitFor();
        assert.equal((await state('checking').innerText()).trim(), WAITING);
        assert.equal(await state('checking').getByRole('status').innerText(), WAITING);
        const all = await text();
        assert.doesNotMatch(all, /simulator|No real money|not confirmed yet|Payment outcome unknown|No new payment will be created/i);
        assert.equal(await dialog.locator('.hd-pay__status--success, [data-receipt-badge]').count(), 0, 'no success before verification');
        await shot('checking');
      });

      await test('unknown stays distinct: warning, simulator note and recovery button', async () => {
        await toPay(); responseMode = 'unknown'; await pay(); await state('unknown').waitFor();
        const t = await state('unknown').innerText();
        assert.match(t, /Payment outcome unknown[\s\S]*Payment status not confirmed yet\. Not sent to the owner until it is verified\.[\s\S]*Swish test simulator — no real money/);
        assert.doesNotMatch(await text(), /Waiting for payment confirmation/);
        assert.equal(await dialog.getByRole('button', { name: 'Retry the same request' }).count(), 1);
        assert.match(await text(), /No new payment will be created/);
        assert.equal(await dialog.locator('[data-animate="false"]').count(), 1);
        await shot('unknown');
      });

      await test('failure keeps warning and recovery', async () => {
        await toPay(); responseMode = 'failed'; await pay();
        await dialog.getByRole('heading', { name: 'Payment failed' }).waitFor();
        assert.equal(await dialog.getByRole('button', { name: 'Start a new attempt' }).count(), 1);
        assert.equal(await dialog.locator('[data-receipt-badge]').count(), 0);
      });

      await test('success: badge springs up over green; frames start/mid/end; no layout shift', async () => {
        await toPay(); responseMode = 'paid'; await pay();
        await dialog.getByRole('heading', { name: 'Payment received', exact: true }).waitFor();
        const badge = dialog.locator('[data-receipt-badge]'); assert.equal(await badge.count(), 1);
        const names = await badge.evaluate(el => getComputedStyle(el).animationName);
        if (reduce) {
          assert.equal(names, 'none');
          const settled = await badge.evaluate(el => { const s = getComputedStyle(el); return { o: s.opacity, t: s.transform }; });
          assert.deepEqual(settled, { o: '1', t: 'none' }, 'reduced motion shows the settled badge at once');
          for (const sel of ['circle', 'path']) assert.equal(await badge.locator(sel).evaluate(el => getComputedStyle(el).strokeDashoffset), '0px');
          await shot('success-settled');
          return;
        }
        assert.match(names, /badgeRise/);
        // Pause every receipt animation and scrub to fixed times for deterministic frames.
        const seek = ms => dialog.evaluate((el, t) => { for (const a of el.getAnimations({ subtree: true })) { a.pause(); a.currentTime = t; } }, ms);
        const layout = () => dialog.evaluate(el => { const q = s => el.querySelector(s); const box = n => [n.offsetTop, n.offsetHeight, n.offsetWidth].join(','); return [box(q('[data-receipt-badge]')), box(q('[data-receipt-badge]').parentElement), box(q('[data-receipt-badge]').parentElement.nextElementSibling), el.scrollHeight].join('|'); });
        const frames = {};
        for (const [name, ms] of [['start', 30], ['mid', 380], ['end', 1200]]) {
          await seek(ms);
          frames[name] = { layout: await layout(), ...(await badge.evaluate(el => { const s = getComputedStyle(el), r = el.getBoundingClientRect(); return { o: Number(s.opacity), y: r.top, t: s.transform }; })) };
          await shot('success-' + name);
        }
        assert(frames.start.o < 0.3, `start nearly hidden, ${frames.start.o}`);
        assert(frames.start.y > frames.end.y + 10, 'badge rises from below');
        assert(frames.mid.y < frames.end.y + 2, 'spring overshoot near settle');
        assert.equal(frames.end.o, 1); assert.match(frames.end.t, /^(none|matrix\(1, 0, 0, 1, 0, 0\))$/);
        assert.equal(frames.start.layout, frames.end.layout, 'no layout shift during the animation');
        await dialog.evaluate(el => { for (const a of el.getAnimations({ subtree: true })) a.play(); });
        if (!pollChecked) {
          pollChecked = true;
          const keep = dialog.getByRole('button', { name: 'Keep open' }); if (await keep.count()) await keep.click(); // stop auto-close so a poll can land
          await badge.evaluate(el => { el.dataset.qaMark = '1'; });
          await page.waitForTimeout(1500);
          const getsBefore = gets; await page.waitForTimeout(8500); assert(gets > getsBefore, 'a status poll happened');
          const after = await badge.evaluate(el => ({ mark: el.dataset.qaMark, running: el.getAnimations().filter(a => a.playState === 'running').length }));
          assert.deepEqual(after, { mark: '1', running: 0 }, 'poll kept the badge and did not replay its animation');
          results.push({ mode, name: 'poll does not replay badge', status: 'PASS' }); console.log(JSON.stringify(results.at(-1)));
        }
      });
      await context.close();
    }
  } finally { await browser.close(); }
  fs.writeFileSync(path.join(out, 'results.json'), JSON.stringify(results, null, 2));
  const failed = results.filter(r => r.status !== 'PASS');
  console.log(`${results.length - failed.length}/${results.length} passed`);
  if (failed.length) process.exitCode = 1;
})().catch(error => { console.error(error); process.exitCode = 1; });
