/* Browser QA: wallet-only checkout success shows a large blue check (no green, sparkles or provider brand); Swish stays green;
 * unknown never shows success. Fixtures only: /api/market is intercepted, other mutations blocked. No real payments or AI.
 * QA_BASE=http://127.0.0.1:5170 PLAYWRIGHT_MODULE=... CHROME_PATH=... node apps/web/qa/wallet-success.cjs  (QA_WIDTHS, QA_THEME, QA_MOTION, QA_OUTPUT optional)
 */
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright-core');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { bookingSchema, availabilitySchema, calculateBookingPricing } = require('@demo/contracts');
const base = process.env.QA_BASE || 'http://127.0.0.1:5170';
assert(['127.0.0.1', 'localhost'].includes(new URL(base).hostname));
const out = path.resolve(process.env.QA_OUTPUT || 'apps/web/qa/output/wallet-success'); fs.mkdirSync(out, { recursive: true });
const anna = { id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', name: 'Anna Lind', email: 'anna@demo.example' };
const owner = { id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', name: 'Fictional Owner', email: 'owner@demo.example' };
const bid = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', now = '2026-11-27T12:00:00.000Z';
const list = (env, all) => (process.env[env] ? process.env[env].split(',') : all);
let failed = 0;
(async () => {
  const catalogue = await (await fetch((process.env.QA_CATALOGUE_API || 'https://dominique-hygglo-demo-api.fly.dev') + '/v1/listings')).json();
  const listing = catalogue.items.find(i => i.dailyPriceSek > 100 && i.dailyPriceSek <= 1000);
  const total = listing.dailyPriceSek * 100;
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH, headless: true });
  for (const width of list('QA_WIDTHS', ['390', '1280']).map(Number)) for (const theme of list('QA_THEME', ['light', 'dark'])) for (const motion of list('QA_MOTION', ['motion', 'reduce'])) {
    const mobile = width < 1024, dark = theme === 'dark', reduce = motion === 'reduce', mode = `${width}-${theme}-${motion}`;
    const context = await browser.newContext({ viewport: { width, height: 900 }, screen: { width, height: 900 }, isMobile: mobile, hasTouch: mobile, reducedMotion: reduce ? 'reduce' : 'no-preference', serviceWorkers: 'block' });
    const page = await context.newPage(); page.setDefaultTimeout(8000);
    let kind = 'wallet', booking;
    const make = body => {
      const wallet = { wallet: total, swish: 0, mixed: Math.floor(total / 2), unknown: total }[kind] ?? 0;
      const swishAmountOre = kind === 'wallet' || kind === 'unknown' ? 0 : total - wallet, walletAppliedOre = kind === 'swish' ? 0 : wallet;
      const unknown = kind === 'unknown';
      return bookingSchema.parse({ id: bid, listingId: listing.id, listingTitle: listing.title, renter: anna, owner, startDate: body.startDate, endDate: body.endDate, days: 1, dailyPriceSek: listing.dailyPriceSek, totalPriceSek: listing.dailyPriceSek,
        status: unknown ? 'pending_payment' : 'pending_approval', paymentStatus: unknown ? 'unknown' : 'paid', environment: 'mss',
        payment: swishAmountOre ? { id: bid, environment: 'mss', kind: 'payment', amountOre: swishAmountOre, currency: 'SEK', scenario: 'success', status: 'PAID', upstreamId: 'A'.repeat(32), paymentReference: null, errorCode: null, errorMessage: null, callbackReceived: false, createdAt: now, updatedAt: now } : null,
        pricing: calculateBookingPricing(total), financialPolicyVersion: 'original-source-v1', refundPreference: 'original', originalRefundOre: 0, refundStatus: 'not_needed', ownerEarningsStatus: 'not_started',
        totalOre: total, walletAppliedOre, swishAmountOre, walletReturnedOre: 0, fundingSource: kind === 'swish' ? 'swish' : kind === 'mixed' ? 'mixed' : 'wallet', note: null, ownerCredited: false, approvedAt: null, holdExpiresAt: now, createdAt: now });
    };
    const fulfill = (route, data, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(data) });
    await context.route('**/api/**', async route => {
      const req = route.request(), url = new URL(req.url()), method = req.method();
      if (!url.pathname.startsWith('/api/market/')) return ['GET', 'HEAD'].includes(method) ? route.continue() : fulfill(route, { error: { code: 'qa_blocked', message: 'blocked' } }, 501);
      const ep = url.pathname.slice('/api/market'.length);
      if (ep === '/auth/session') return fulfill(route, { user: anna });
      if (ep.endsWith('/availability')) return fulfill(route, availabilitySchema.parse({ listingId: listing.id, owner, blocked: [], today: '2026-11-27', maxDate: '2027-02-27', checkoutAvailable: true, checkoutMaxTotalSek: 1000 }));
      if (ep === '/wallet') return fulfill(route, { balanceOre: 500000, entries: [], payouts: [], payoutAvailable: false, maxPayoutOre: 100000 });
      if (ep === '/bookings' && method === 'POST') { if (kind === 'unknown') return fulfill(route, { error: { code: 'unavailable', message: 'Fixture uncertain outcome' } }, 503); booking = make(req.postDataJSON()); return fulfill(route, booking, 201); }
      if (ep === `/bookings/${bid}`) return fulfill(route, booking);
      if (!['GET', 'HEAD'].includes(method)) return fulfill(route, { error: { code: 'qa_blocked', message: 'blocked' } }, 501);
      return fulfill(route, { items: [] });
    });
    const dialog = page.getByRole('dialog');
    const day = () => page.getByRole('button', { name: /^Fri, 27 Nov 2026,/ }).filter({ visible: true });
    const next = () => dialog.getByRole('button', { name: 'Continue to payment', exact: true });
    const open = async () => { if (mobile) await page.locator('.hd-mbar').getByRole('button').click(); else await page.getByRole('button', { name: /^(Request to rent|Recover saved request|View request|Review failed payment|Check payment status)$/ }).filter({ visible: true }).click(); await dialog.waitFor(); };
    const run = async k => {
      kind = k; booking = undefined;
      await page.goto(base + '/listings/' + listing.id, { waitUntil: 'networkidle' }); await page.evaluate(() => sessionStorage.clear());
      await page.goto(base + '/listings/' + listing.id, { waitUntil: 'networkidle' });
      if (dark) await page.evaluate(() => { document.documentElement.dataset.theme = 'dark'; });
      if (mobile) await open(); await day().waitFor(); await day().click(); await day().click(); if (!mobile) await open();
      if (mobile) { const go = dialog.getByRole('button', { name: 'Request to rent', exact: true }); if (await go.isVisible()) await go.click(); }
      if (await next().isVisible()) await next().click();
      const method = n => dialog.getByRole('group', { name: 'Payment method' }).getByRole('button', { name: n, exact: true });
      if (k === 'swish') { await method('Swish').click(); { const input = dialog.getByLabel('Demo mobile number', { exact: true }); if (await page.evaluate(() => matchMedia('(pointer: coarse)').matches && matchMedia('(hover: none)').matches && Math.min(screen.width, screen.height) <= 500)) await input.fill('0701234567'); else assert(await input.isHidden() || await input.count() === 0, 'non-phone hides Demo mobile number'); } }
      else await method('Wallet').click();
      await dialog.getByRole('button', { name: /^Pay( with (Swish|wallet))?$/ }).click();
    };
    const check = async (name, fn) => { try { await fn(); console.log('PASS', mode, name); } catch (e) { failed++; console.log('FAIL', mode, name, e.message.replace(/\s+/g, ' ').slice(0, 300)); } };
    await check('wallet success: blue check, neutral, no green/sparkles/brand', async () => {
      await run('wallet');
      const hero = dialog.locator('[data-wallet-success]'); await hero.waitFor(); await page.waitForTimeout(1200);
        await hero.evaluate(el => Promise.all(el.getAnimations({ subtree: true }).filter(x => x.effect.getTiming().iterations !== Infinity).map(x => x.finished.catch(() => {}))));
      assert.equal(await dialog.locator('[data-receipt-kind="wallet"]').count(), 1);
      assert.equal(await dialog.locator('[data-receipt-badge], [class*="sparkles"], img[data-brand-logo], img[alt*="Swish" i]').count(), 0);
      const svg = await hero.locator('svg').boundingBox(); assert(svg.width >= 90, `check size ${svg.width}`);
      const col = await hero.locator('svg').evaluate(el => getComputedStyle(el.parentElement).color); const [r, g, b] = col.match(/\d+/g).map(Number); assert(b > r && b > g, `blue ${col}`);
      const bg = await hero.evaluate(el => getComputedStyle(el).backgroundImage + getComputedStyle(el.closest('section')).backgroundImage); assert.equal(bg, 'nonenone');
      assert.match(await dialog.innerText(), /Payment received/);
      assert.doesNotMatch(await dialog.locator('section').first().innerText(), /swish/i);
      if (reduce) assert.equal(await hero.locator('path').evaluate(el => getComputedStyle(el).animationName), 'none');
      await page.waitForTimeout(1200); await dialog.screenshot({ path: path.join(out, `${mode}-wallet.png`), animations: 'allow' });
    });
    await check('swish success unchanged (green hero, badge)', async () => {
      await run('swish'); await dialog.locator('[data-receipt-kind="swish"] [data-receipt-badge]').waitFor();
      assert.equal(await dialog.locator('[data-wallet-success]').count(), 0);
      await page.waitForTimeout(1200); await dialog.screenshot({ path: path.join(out, `${mode}-swish.png`), animations: 'allow' });
    });
    await check('mixed keeps the Swish visual', async () => { await run('mixed'); await dialog.locator('[data-receipt-kind="swish"] [data-receipt-badge]').waitFor(); assert.equal(await dialog.locator('[data-wallet-success]').count(), 0); });
    await check('unknown never shows success', async () => {
      await run('unknown'); await page.waitForTimeout(1500);
      assert.equal(await dialog.locator('[data-wallet-success], [data-receipt-badge], .hd-pay__status--success').count(), 0);
    });
    await context.close();
  }
  await browser.close(); process.exit(failed ? 1 : 0);
})();
