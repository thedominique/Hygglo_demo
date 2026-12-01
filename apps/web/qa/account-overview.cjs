/* Isolated browser fixtures for the /account overview, NOT live payment verification.
 * First: npm ci --ignore-scripts && npm run build -w @demo/contracts. Start a local Next app.
 * QA_BASE=http://127.0.0.1:4372 PLAYWRIGHT_MODULE=/path/to/playwright-core CHROME_PATH=/path/to/chrome node apps/web/qa/account-overview.cjs
 * Optional: QA_OUTPUT, QA_WIDTHS=390,768,1280, QA_THEME=light|dark, QA_TEST=<substring of a case name>.
 * Every /api/market request is intercepted with fixtures; every other non-GET /api request is blocked.
 * Fixture money is fictional; no live Swish, wallet, booking or message write can happen.
 * Contract (from the account design): #account-overview with data-account-priority in
 * approvals|payment-check|upcoming|waiting|earnings|wallet|empty; #requests (when any), #bookings, #bk, #account-wallet,
 * #account-history, section[aria-labelledby="wallet-heading"]. Existing Approve/Decline/Complete buttons keep their endpoints.
 */
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright-core');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { bookingSchema, calculateBookingPricing } = require('@demo/contracts');
const base = process.env.QA_BASE || 'http://127.0.0.1:4372';
assert(['127.0.0.1', 'localhost'].includes(new URL(base).hostname), 'Fixtures must run against a local app');
const out = path.resolve(process.env.QA_OUTPUT || 'apps/web/qa/output');
fs.mkdirSync(out, { recursive: true });
const U = {
  anna: { id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', name: 'Anna Lind', email: 'anna@demo.example' },
  sara: { id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', name: 'Sara Holm', email: 'sara@demo.example' },
  erik: { id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', name: 'Erik Berg', email: 'erik@demo.example' },
};
const LISTING = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const now = '2026-11-27T12:00:00.000Z';
let seq = 0;
const uid = () => `00000000-0000-4000-8000-${String(++seq).padStart(12, '0')}`;
// owner/renter given as user keys; dates far from "today" so ordering never depends on the clock.
const mk = (o) => {
  const totalOre = (o.totalSek || 150) * 100, status = o.status || 'pending_approval', pay = o.pay || 'paid';
  const id = o.id || uid();
  return bookingSchema.parse({ id, listingId: LISTING, listingTitle: o.title || 'Fixture drill',
    renter: U[o.renter || 'erik'], owner: U[o.owner || 'anna'], startDate: o.start || '2030-03-12', endDate: o.end || '2030-03-13',
    days: 2, dailyPriceSek: 75, totalPriceSek: totalOre / 100, status, paymentStatus: pay, environment: 'mss', payment: null,
    pricing: calculateBookingPricing(totalOre), financialPolicyVersion: 'original-source-v1', refundPreference: 'original',
    originalRefundOre: 0, refundStatus: 'not_needed', ownerEarningsStatus: o.earn || (status === 'confirmed' ? 'pending' : 'not_started'),
    totalOre, walletAppliedOre: 0, swishAmountOre: totalOre, walletReturnedOre: 0, fundingSource: 'swish',
    ...(o.refund ? { originalRefundOre: totalOre, refundStatus: 'simulated' } : {}),
    ...(o.note ? { note: o.note } : {}),
    ownerCredited: o.earn === 'available', approvedAt: status === 'confirmed' ? now : null, holdExpiresAt: Object.hasOwn(o, 'deadline') ? o.deadline : now, createdAt: now });
};
const wallet = (balanceOre = 0, extra = {}) => ({ balanceOre, entries: [], payouts: [], payoutAvailable: true, maxPayoutOre: 100000, ...extra });
// Each case: signed-in user, bookings, wallet and the expected lead priority.
const myListings = {
  [U.anna.id]: Array.from({ length: 14 }, (_, i) => ({ id: `30000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`, ...(i === 0 ? { hasPhoto: true } : {}), title: `Anna item ${i + 1}`, description: 'Fixture', category: 'tools', city: 'Stockholm', dailyPriceSek: 50 + i })),
  [U.erik.id]: [{ id: '30000000-0000-4000-8000-0000000000e1', title: 'Erik only item', description: 'Fixture', category: 'tools', city: 'Malmö', dailyPriceSek: 90 }],
};
const CASES = {
  approvals: { user: 'anna', priority: 'approvals', lead: /Erik Berg/, bookings: [
    mk({ id: uid(), title: 'Owner approve me', status: 'pending_approval', renter: 'erik', owner: 'anna' }),
    mk({ title: 'Also confirmed', status: 'confirmed', renter: 'erik', owner: 'anna', start: '2030-01-01', end: '2030-01-02' })], wallet: wallet(5000) },
  'payment-check': { user: 'erik', priority: 'payment-check', bookings: [
    mk({ title: 'Unknown pay', status: 'pending_payment', pay: 'unknown', renter: 'erik', owner: 'anna' }),
    mk({ title: 'Later confirmed', status: 'confirmed', renter: 'erik', owner: 'anna' })], wallet: wallet(0), noPaidGreen: 'Unknown pay' },
  upcoming: { user: 'erik', priority: 'upcoming', lead: /Anna Lind/, bookings: [
    mk({ title: 'Later trip', status: 'confirmed', start: '2031-06-01', end: '2031-06-02', renter: 'erik', owner: 'anna' }),
    mk({ title: 'Nearest trip', status: 'confirmed', start: '2030-03-12', end: '2030-03-13', renter: 'erik', owner: 'anna' })], wallet: wallet(0), leadTitle: 'Nearest trip' },
  waiting: { user: 'erik', priority: 'waiting', lead: /Anna Lind/, bookings: [mk({ title: 'Waiting on owner', status: 'pending_approval', renter: 'erik', owner: 'anna' })], wallet: wallet(0) },
  earnings: { user: 'anna', priority: 'earnings', bookings: [mk({ title: 'Ended rental', status: 'confirmed', start: '2020-02-01', end: '2020-02-02', renter: 'erik', owner: 'anna' })], wallet: wallet(0) },
  wallet: { user: 'anna', priority: 'wallet', bookings: [], wallet: wallet(25000) },
  empty: { user: 'anna', priority: 'empty', bookings: [], wallet: wallet(0) },
  overlap: { user: 'anna', priority: 'approvals', bookings: [
    mk({ id: '10000000-0000-4000-8000-000000000001', title: 'Overlap drill', status: 'pending_approval', renter: 'erik', owner: 'anna', start: '2030-05-05', end: '2030-05-05' }),
    mk({ id: '10000000-0000-4000-8000-000000000002', title: 'Overlap drill', status: 'pending_approval', renter: 'sara', owner: 'anna', start: '2030-05-05', end: '2030-05-05' })], wallet: wallet(0) },
  'history-only': { user: 'erik', priority: 'empty', historyOnly: true, bookings: [
    mk({ title: 'Failed pay', status: 'payment_failed', pay: 'failed', renter: 'erik', owner: 'anna' }),
    mk({ title: 'Past declined', status: 'declined', pay: 'refunded', start: '2020-02-01', end: '2020-02-02', renter: 'erik', owner: 'anna' })], wallet: wallet(0) },
  many: { user: 'anna', priority: 'approvals', bookings: [
    mk({ id: '20000000-0000-4000-8000-000000000001', title: 'Many A', note: 'Can I pick up at 9?', status: 'pending_approval', renter: 'erik', owner: 'anna', start: '2030-05-05', end: '2030-05-05' }),
    mk({ id: '20000000-0000-4000-8000-000000000002', title: 'Many B', status: 'pending_approval', renter: 'sara', owner: 'anna', start: '2030-05-05', end: '2030-05-05' }),
    mk({ id: '20000000-0000-4000-8000-000000000003', title: 'Many C upcoming', status: 'confirmed', renter: 'erik', owner: 'anna', start: '2031-01-01', end: '2031-01-02' }),
    mk({ id: '20000000-0000-4000-8000-000000000004', title: 'Many D my request', note: '<b>bold</b> ' + 'x'.repeat(200), status: 'pending_approval', renter: 'anna', owner: 'erik', start: '2031-02-01', end: '2031-02-02' }),
    mk({ id: '20000000-0000-4000-8000-000000000005', title: 'Many E refunded', status: 'declined', pay: 'refunded', renter: 'anna', owner: 'sara', start: '2020-02-01', end: '2020-02-02', refund: true })], wallet: wallet(0) },
};
const results = [];
(async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH, headless: true });
  try {
    for (const width of (process.env.QA_WIDTHS || '390,768,1280').split(',').map(Number)) {
      for (const dark of (process.env.QA_THEME ? [process.env.QA_THEME === 'dark'] : [false, true])) {
        const mobile = width < 1024, mode = `${width}-${dark ? 'dark' : 'light'}`;
        const context = await browser.newContext({ viewport: { width, height: 1000 }, isMobile: mobile, hasTouch: mobile, reducedMotion: 'reduce', serviceWorkers: 'block' });
        const page = await context.newPage();
        page.setDefaultTimeout(8000);
        let actionDelay = 0, actionFailure = false, hold = null, failBookingsGet = false, kase = CASES.empty, bookings = [], walletMode = 'ok', calls = [], walletDelay = 0, sessionUser = U.anna, listingCalls = [];
        const fulfill = (route, data, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(data) });
        await context.route('**/api/**', async route => {
          const req = route.request(), url = new URL(req.url()), method = req.method();
          if (!url.pathname.startsWith('/api/market/')) {
            if (!['GET', 'HEAD'].includes(method)) return fulfill(route, { error: { code: 'qa_blocked', message: 'Unmocked mutation blocked' } }, 501);
            return route.continue();
          }
          const ep = url.pathname.slice('/api/market'.length);
          if (/^\/listings\/[^/]+\/photos\/0$/.test(ep)) return route.fulfill({ status: 200, contentType: 'image/gif', body: Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64') });
          if (method !== 'GET') calls.push(`${method} ${ep}`);
          if (ep === '/auth/session') return fulfill(route, { user: sessionUser });
          if (ep === '/profile-location' && method === 'GET') return fulfill(route, { manualCity: null, deviceCity: null, city: null, source: 'none', confidence: 'none', evidenceCount: 0, mismatch: false, cities: ['Stockholm', 'Malmö'] });
          if (ep === '/my-listings' && method === 'GET') {
            listingCalls.push(url.search);
            const off = Number(url.searchParams.get('offset') || 0), lim = Number(url.searchParams.get('limit') || 12);
            const mine = sessionUser ? myListings[sessionUser.id] || [] : [];
            const items = mine.slice(off, off + lim);
            const next = off + items.length < mine.length ? off + items.length : null;
            return fulfill(route, { items, total: mine.length, nextOffset: mine.length ? next : null, cities: [...new Set(items.map(i => i.city))], nextAvailable: {}, ranking: { source: 'none', completedRentals: 0 } });
          }
          if (ep === '/bookings' && method === 'GET' && hold && !hold.snapshot) {
            hold.snapshot = JSON.parse(JSON.stringify(bookings)); // stale read taken BEFORE the approval
            await hold.released;
            return fulfill(route, { items: hold.snapshot });
          }
          if (ep === '/bookings' && method === 'GET') return failBookingsGet ? fulfill(route, { error: { code: 'unavailable', message: 'Fixture refresh failure' } }, 503) : fulfill(route, { items: bookings });
          const act = ep.match(/^\/bookings\/([^/]+)\/(approve|decline|complete|cancel)$/);
          if (act && method === 'POST') {
            const i = bookings.findIndex(b => b.id === act[1]); assert(i >= 0, 'action targets a fixture booking');
            const b = bookings[i];
            if (actionDelay) await new Promise(r => setTimeout(r, actionDelay));
            if (actionFailure) return route.abort('failed');
            if (act[2] === 'approve' && kase === CASES.overlap) {
              // Server-side rule under test (mocked): losers are declined and refunded; the response carries only the winner.
              bookings = bookings.map((o, j) => j !== i && o.status === 'pending_approval' ? { ...o, status: 'declined', paymentStatus: 'refunded', originalRefundOre: o.swishAmountOre, refundStatus: 'simulated' } : o);
            }
            bookings[i] = act[2] === 'approve' ? { ...b, status: 'confirmed', approvedAt: now, ownerEarningsStatus: 'pending' }
              : act[2] === 'decline' ? { ...b, status: 'declined', paymentStatus: 'refunded' }
              : act[2] === 'complete' ? { ...b, ownerEarningsStatus: 'available', ownerCredited: true } : { ...b, status: 'cancelled' };
            return fulfill(route, bookings[i]);
          }
          if (/^\/bookings\/[^/]+$/.test(ep) && method === 'GET') return fulfill(route, bookings.find(b => ep.endsWith(b.id)));
          if (ep === '/wallet' && method === 'GET') {
            if (walletDelay) await new Promise(r => setTimeout(r, walletDelay));
            if (walletMode === 'fail') return fulfill(route, { error: { code: 'unavailable', message: 'Fixture wallet failure' } }, 503);
            return fulfill(route, kase.wallet);
          }
          if (ep.startsWith('/wallet/payouts')) return fulfill(route, { error: { code: 'qa_blocked', message: 'Fixture withdrawal blocked' } }, 501);
          if (method !== 'GET') return fulfill(route, { error: { code: 'qa_blocked', message: 'Unmocked market mutation blocked' } }, 501);
          return fulfill(route, { items: [] });
        });
        const test = async (name, fn) => {
          if (process.env.QA_TEST && !name.includes(process.env.QA_TEST)) return;
          try { await fn(); results.push({ mode, name, status: 'PASS' }); } catch (e) { results.push({ mode, name, status: 'FAIL', error: e.message.split('\n')[0] }); await page.screenshot({ path: path.join(out, `account-overview-${mode}-${name.replace(/\W+/g, '-')}.png`) }).catch(() => {}); }
          console.log(JSON.stringify(results.at(-1)));
          fs.writeFileSync(path.join(out, 'account-overview-results.json'), JSON.stringify(results, null, 2));
        };
        const open = async (name, walletOpts = {}) => {
          actionDelay = 0; actionFailure = false; kase = CASES[name]; sessionUser = U[kase.user]; bookings = JSON.parse(JSON.stringify(kase.bookings)); walletMode = walletOpts.mode || 'ok'; failBookingsGet = false; hold = null; walletDelay = walletOpts.delay || 0; calls = [];
          await page.goto(base + '/account', { waitUntil: walletOpts.delay ? 'domcontentloaded' : 'networkidle' });
          if (dark) await page.evaluate(() => { document.documentElement.dataset.theme = 'dark'; });
          await page.locator('#account-overview').waitFor();
          if (!walletOpts.delay) { await page.waitForFunction(() => !document.querySelector('#account-overview [role="status"]'), null, { timeout: 8000 }); await page.locator('#account-overview article[data-account-priority]').waitFor(); }
        };
        const overview = () => page.locator('#account-overview');
        const noOverflow = async () => assert(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth), 'no horizontal overflow');
        const lead = () => page.locator('#account-overview article[data-account-priority]');
        const priority = async () => (await lead().count()) ? lead().getAttribute('data-account-priority') : null;
        const openFolds = () => page.evaluate(() => document.querySelectorAll('#requests details').forEach(d => { d.open = true; }));
        const text = () => overview().innerText();
        const noPaidGreen = async (title) => {
          await openFolds();
          const row = page.locator('li[data-booking-id]').filter({ hasText: title }).first();
          assert(!/\bPaid\b/.test(await row.innerText()), `${title} must not read as Paid`);
          assert(!(await row.locator('[class*="ok"]').count()), `${title} has no success-toned badge`);
        };

        for (const name of Object.keys(CASES)) {
          await test(`lead:${name}`, async () => {
            await open(name);
            await page.waitForFunction(p => document.querySelector('#account-overview article[data-account-priority]')?.getAttribute('data-account-priority') === p, CASES[name].priority).catch(() => {});
            assert.equal(await priority(), CASES[name].priority);
            if (CASES[name].lead) assert.match(await text(), CASES[name].lead);
            if (CASES[name].leadTitle) assert.match(await text(), new RegExp(CASES[name].leadTitle));
            if (name === 'upcoming') assert.match(await text(), /2030|Mar/);
            if (name === 'earnings') assert.doesNotMatch(await text(), /earnings (are )?available/i, 'pending earnings not shown as available');
            if (CASES[name].noPaidGreen) await noPaidGreen(CASES[name].noPaidGreen);
            if (CASES[name].historyOnly) assert.doesNotMatch(await text(), /Failed pay|Past declined/, 'failed/past bookings stay out of the lead card');
            for (const sel of ['#bookings', '#bk', '#account-wallet', '#account-history', 'section[aria-labelledby="wallet-heading"]']) assert(await page.locator(sel).count(), `${sel} exists`);
            await noOverflow();
          });
        }
        await test('waiting: renter pending request links to its detail page', async () => {
          await open('waiting');
          const id = CASES.waiting.bookings[0].id;
          assert.equal(await overview().getByRole('link', { name: 'View request' }).getAttribute('href'), `/account/requests/${id}`);
          assert.equal(await page.locator(`li[data-booking-id="${id}"] a[data-view-request]`).getAttribute('href'), `/account/requests/${id}`);
        });
        await test('overlap: approving one request refreshes everything, loser declined and refunded', async () => {
          await open('overlap');
          const winner = page.locator('li[data-booking-id="10000000-0000-4000-8000-000000000001"]');
          const loser = page.locator('li[data-booking-id="10000000-0000-4000-8000-000000000002"]');
          assert(await loser.getByRole('button', { name: 'Approve' }).count(), 'both requests await a decision');
          await page.locator('li[data-booking-id="10000000-0000-4000-8000-000000000001"]').getByRole('button', { name: 'Approve' }).click();
          await page.waitForFunction(() => ![...document.querySelectorAll('li[data-booking-id="10000000-0000-4000-8000-000000000002"] button')].some(x => x.textContent === 'Approve'), null, { timeout: 8000 });
          // The Requests tab stays put (no flip to Bookings) and shows the auto-declined sibling.
          assert.equal(await page.locator('#bookings li[data-booking-id="10000000-0000-4000-8000-000000000001"]').count(), 1, 'approved winner moved to Bookings');
          assert.equal(await loser.count(), 0, 'declined sibling leaves the overview entirely');
          await page.goto(base + '/account/requests?tab=history', { waitUntil: 'networkidle' });
          await loser.waitFor({ state: 'attached' });
          await openFolds();
          assert.equal(await winner.count(), 0, 'confirmed winner moved to Bookings');
          const lt = await loser.innerText();
          assert.match(lt, /Declined/); assert.match(lt, /dates were not reserved/, lt.replace(/\n/g, ' / '));
          assert.doesNotMatch(lt + (await loser.innerHTML()), /SIMULATED|Swish|wallet|Original payment/i, 'owner never sees the renter\'s payment method or refund split');
          assert.doesNotMatch(lt, /Pending approval/);
          assert.deepEqual(calls, ['POST /bookings/10000000-0000-4000-8000-000000000001/approve'], 'exactly one financial POST');
          await noOverflow();
        });
        await test('overlap: stale poll resolving after the fresh read cannot restore the declined sibling', async () => {
          await open('overlap');
          let release; hold = { snapshot: null, released: new Promise(r => { release = r; }) };
          for (let i = 0; i < 130 && !hold.snapshot; i++) await page.waitForTimeout(100);
          assert(hold.snapshot, 'a background poll started before the approval');
          await page.locator('li[data-booking-id="10000000-0000-4000-8000-000000000001"]').getByRole('button', { name: 'Approve' }).click();
          await page.waitForFunction(() => ![...document.querySelectorAll('li[data-booking-id="10000000-0000-4000-8000-000000000002"] button')].some(x => x.textContent === 'Approve'), null, { timeout: 8000 });
          release(); await page.waitForTimeout(700);
          // A stale snapshot would put the sibling back as pending.
          assert.equal(await page.locator('li[data-booking-id="10000000-0000-4000-8000-000000000002"]').count(), 0, 'declined sibling not restored');
          assert.equal(await page.getByRole('button', { name: 'Approve' }).count(), 0, 'no approve button restored');
          assert.equal(await page.locator('#bookings li[data-booking-id="10000000-0000-4000-8000-000000000001"]').count(), 1, 'winner stays in Bookings');
          assert.deepEqual(calls, ['POST /bookings/10000000-0000-4000-8000-000000000001/approve']);
        });
        await test('overlap: failed refresh is reported and never re-posts approve', async () => {
          await open('overlap');
          failBookingsGet = true;
          await page.locator('li[data-booking-id="10000000-0000-4000-8000-000000000001"]').getByRole('button', { name: 'Approve' }).click();
          await page.getByText(/could not be refreshed/).first().waitFor();
          await page.waitForTimeout(500);
          assert.deepEqual(calls, ['POST /bookings/10000000-0000-4000-8000-000000000001/approve'], 'no extra POST after failed refresh');
          failBookingsGet = false;
          await page.getByRole('button', { name: 'Refresh' }).first().click();
          await page.waitForFunction(() => !/could not be refreshed/.test(document.body.innerText), null, { timeout: 8000 });
          assert.equal(calls.length, 1);
        });
        await test('nav: account section links stay inside viewport', async () => {
          await open('approvals');
          const links = page.locator('nav[aria-label="Account sections"] a').filter({ visible: true });
          assert((await links.count()) >= 2, 'jump links visible');
          const first = await links.first().boundingBox();
          if (width >= 1024) assert(first.x < width / 3, 'sticky nav rail sits at the left on desktop');
          for (const l of await links.all()) { const box = await l.boundingBox(); assert(box.x >= 0 && box.x + box.width <= width, 'nav link inside viewport'); }
          assert(await page.locator('nav[aria-label="Account sections"] a:visible').first().evaluate(el => el.getAttribute('href').startsWith('#')), 'nav links are in-page anchors');
          await noOverflow();
        });
        await test('history-collapsed', async () => {
          await open('history-only');
          assert(await page.locator('#requests li[data-booking-id]').count() <= 2, 'history never explodes the preview');
          await page.goto(base + '/account/requests?tab=history', { waitUntil: 'networkidle' });
          const row = page.locator('li[data-booking-id]').filter({ hasText: 'Failed pay' }).first();
          await row.waitFor({ state: 'attached' });
          assert(!(await row.isVisible()), 'failed/past history collapsed by default');
          await row.locator('xpath=ancestor::details[1]').locator('summary').first().click();
          await row.waitFor({ state: 'visible' });
        });
        await test('preview: separate Requests list, then Bookings with only the role switch', async () => {
          await open('many');
          assert.equal(await page.locator('[data-account-tabs]').count(), 0, 'no Requests/Bookings tabs on the overview');
          assert.deepEqual(await page.locator('[data-preview-role]').count(), 1, 'exactly one role switch');
          const heads = await page.locator('#requests h3, #bookings h2').allInnerTexts();
          assert.match(heads[0], /^Requests to review\s*\(2\)/); assert.match(heads[1], /^My requests\s*\(1\)/); assert.match(heads[2], /^Bookings\s*\(1\)/);
          assert.equal(await page.locator('#requests [data-preview-role]').count(), 0, 'Requests has no role switch');
          const reqRows = page.locator('#requests [data-booking-preview="requests"] li[data-booking-id]');
          assert.deepEqual(await reqRows.evaluateAll(els => els.map(e => e.dataset.bookingId)), ['20000000-0000-4000-8000-000000000001', '20000000-0000-4000-8000-000000000002', '20000000-0000-4000-8000-000000000004'], 'incoming and own requests have separate previews');
          assert.equal(await page.locator('#requests [data-booking-preview] li[data-booking-id]').evaluateAll(els => els.filter(e => /Approve/.test(e.innerText)).length), 2, 'owner approvals stay visible');
          assert.equal(await page.locator('[data-see-all-requests]').count(), 0, 'neither section exceeds two');
          const role = page.locator('#bookings [data-preview-role]');
          assert.equal(await role.getByRole('button', { name: /Renting from me/ }).getAttribute('aria-pressed'), 'true', 'side with bookings first');
          assert.match(await role.innerText(), /I.m renting\s*0/); assert.match(await role.innerText(), /Renting from me\s*1/);
          assert.deepEqual(await page.locator('#bookings [data-booking-preview="bookings"] li').evaluateAll(els => els.map(e => e.dataset.bookingId)), ['20000000-0000-4000-8000-000000000003'], 'bookings never repeat requests');
          const sec = await page.locator('#requests, #bookings').allInnerTexts();
          assert.doesNotMatch(sec.join('\n').replace(/Renting from me/g, ''), /\bRenting\b|Lending|legacy, no fee|Owner service fee/, 'no jargon or always-visible fee text');
          assert.match(sec[0], /Renter Erik Berg/);
          await role.getByRole('button', { name: /I.m renting/ }).click();
          assert.match(await page.locator('#bookings').innerText(), /No bookings where you rent\./);
          assert.equal(await page.locator('#requests [data-booking-preview] li').count(), 3, 'switch never touches Requests');
          const all = page.locator('[data-booking-history]');
          assert.equal(await all.innerText(), 'View rental history (1)');
          await all.focus(); await page.keyboard.press('Enter');
          await page.waitForURL(/\/account\/requests\?tab=history$/);
          await page.locator('h1').filter({ hasText: 'Requests & bookings' }).waitFor();
          await page.locator('li[data-booking-id]').first().waitFor({ state: 'attached' });
          assert.equal(await page.locator('li[data-booking-id]').count(), 1, 'History tab on the full list');
          assert.match(await page.locator('[data-status-filter]').getByRole('button', { name: /^All/ }).getAttribute('aria-pressed'), /true/, 'All is the default filter');
          await noOverflow();
        });
        await test('preview: no requests hides the Requests section; empty role stays explicit', async () => {
          await open('upcoming');
          assert.equal(await page.locator('#requests').count(), 0, 'empty Requests hidden');
          assert.equal(await page.locator('#bookings [data-preview-role]').count(), 1);
          await page.locator('#bookings [data-preview-role]').getByRole('button', { name: /Renting from me/ }).click();
          assert.match(await page.locator('#bookings').innerText(), /No bookings of your items\./);
        });
        await test('preview: See all requests appears when there are more than two', async () => {
          await open('overlap');
          const extra = JSON.parse(JSON.stringify(bookings[0])); extra.id = '10000000-0000-4000-8000-000000000009';
          bookings.push(extra);
          await page.getByRole('button', { name: 'Refresh' }).first().click();
          const link = page.locator('[data-see-all-requests]');
          await link.waitFor();
          assert.equal(await link.innerText(), 'See all requests (3)');
          assert.equal(await page.locator('#requests [data-booking-preview="requests"] li').count(), 2);
          assert.equal(await link.getAttribute('href'), '/account/requests?tab=requests&role=owner');
        });
        await test('full list: role actions, one amount, refund truth, filter', async () => {
          await open('many');
          await page.goto(base + '/account/requests', { waitUntil: 'networkidle' });
          if (dark) await page.evaluate(() => { document.documentElement.dataset.theme = 'dark'; });
          await page.locator('li[data-booking-id]').first().waitFor();
          const row = (n) => page.locator(`li[data-booking-id="20000000-0000-4000-8000-00000000000${n}"]`);
          assert(await row(1).getByRole('button', { name: 'Approve', exact: true }).count(), 'owner can approve');
          assert.equal(await row(4).getByRole('button', { name: 'Approve', exact: true }).count(), 0, 'renter cannot approve own request');
          assert(await row(4).getByRole('button', { name: 'Cancel request' }).count(), 'renter can cancel');
          assert.match(await row(4).innerText(), /Owner Erik Berg/);
          assert.equal(await row(1).locator('[data-booking-amount]').count(), 1, 'one amount');
          assert.equal(await row(1).locator('[data-booking-amount]').getAttribute('data-booking-amount'), 'owner-net');
          assert.equal(await row(4).locator('[data-booking-amount]').getAttribute('data-booking-amount'), 'renter-total');
          await page.evaluate(() => document.querySelectorAll('#requests details').forEach(d => { d.open = true; }));
          assert.equal(await row(5).count(), 0, 'declined request is only in history');
          assert.match(await row(1).locator('[data-booking-note]').innerText(), /Note from renter:\s*Can I pick up at 9\?/);
          const longNote = row(4).locator('details[data-booking-note]');
          assert.equal(await longNote.count(), 1, 'long note folds into details');
          assert.match(await longNote.innerText(), /<b>bold<\/b>/, 'note is escaped plain text');
          assert.equal(await row(4).locator('[data-booking-note] b').count(), 0, 'no HTML injected');
          const ownerHtml = (await row(1).innerHTML()) + (await row(2).innerHTML());
          assert.doesNotMatch(ownerHtml, /Swish|SIMULATED|Paid with|Balance reserved|Wallet used|Original payment|Restored to demo wallet/i, 'owner rows hide renter payment method');
          assert.equal(await page.locator('#account-messages, a[href="#account-messages"]').count(), 0, 'no Messages section');
          assert.equal(await page.locator('[data-role-filter]').count(), 0, 'no redundant role control on Requests');
          assert.match(await page.locator('#requests').innerText(), /Requests to review/);
          assert.match(await page.locator('#requests').innerText(), /Waiting for a response/);
          await page.goto(base + '/account/requests?tab=requests&role=owner', { waitUntil: 'networkidle' });
          await page.locator('li[data-booking-id]').first().waitFor();
          assert.equal(await page.locator('li[data-booking-id]').count(), 2, 'legacy owner URL still filters incoming requests');
          await page.goto(base + '/account/requests?role=owner&show=approvals', { waitUntil: 'networkidle' });
          await page.locator('li[data-booking-id]').first().waitFor();
          assert.deepEqual(await page.locator('li[data-booking-id]').evaluateAll(els => els.map(e => e.dataset.bookingId)), ['20000000-0000-4000-8000-000000000001', '20000000-0000-4000-8000-000000000002'], 'approvals deep link: owner approvals, not empty renter view');
          await noOverflow();
        });
        await test('full list: approving one updates every request (overlap declined) with one POST', async () => {
          await open('overlap');
          await page.goto(base + '/account/requests', { waitUntil: 'networkidle' });
          await page.locator('li[data-booking-id]').first().waitFor();
          await page.locator('li[data-booking-id="10000000-0000-4000-8000-000000000001"]').getByRole('button', { name: 'Approve' }).click();
          await page.waitForFunction(() => !document.querySelector('li[data-booking-id="10000000-0000-4000-8000-000000000002"]'), null, { timeout: 8000 });
          assert.equal(await page.getByRole('button', { name: 'Approve', exact: true }).count(), 0);
          assert.deepEqual(calls, ['POST /bookings/10000000-0000-4000-8000-000000000001/approve']);
        });
        await test('summary: confirmed zero tiles hidden, wallet always shown, tiles fill the row', async () => {
          await open('history-only');
          const tiles = page.locator('[data-summary-tiles] > *');
          const tileTexts = await tiles.evaluateAll(els => els.map(e => e.textContent.trim().split(/\s/)[0]));
          if (JSON.stringify(tileTexts) !== '["Demo"]') throw new Error('only the wallet tile, got ' + JSON.stringify(tileTexts));
          const w = await page.locator('[data-summary-tiles]').boundingBox(), t = await tiles.first().boundingBox();
          assert(t.width > w.width * 0.9, 'lone wallet tile fills the row');
          await open('many');
          assert.match(await page.locator('[data-summary-tiles]').innerText(), /To approve/);
          assert.equal(await page.locator('[data-summary-tiles] a[href="/account/requests?tab=requests&role=owner&show=approvals"]').count(), 1);
          await noOverflow();
        });
        await test('overview: ongoing/upcoming bookings share a two-row preview, no request role or payment method', async () => {
          await open('empty');
          const today = await page.evaluate(() => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Stockholm' }).format(new Date()));
          const plus = (n) => new Date(Date.parse(today + 'T00:00:00Z') + n * 86400000).toISOString().slice(0, 10);
          bookings = [
            mk({ title: 'Ongoing paid booking', renter: 'anna', owner: 'erik', status: 'confirmed', start: today, end: today }),
            mk({ title: 'Upcoming paid booking', renter: 'anna', owner: 'erik', status: 'confirmed' }),
            mk({ title: 'Third booking hidden', renter: 'anna', owner: 'erik', status: 'confirmed', start: '2031-01-01', end: '2031-01-02' }),
            mk({ title: 'Owner ongoing booking', status: 'confirmed', start: today, end: plus(3) }),
            mk({ title: 'Completed booking hidden', renter: 'anna', owner: 'erik', status: 'confirmed', earn: 'available' }),
            mk({ title: 'Declined request hidden', renter: 'anna', owner: 'erik', status: 'declined', refund: true }),
            mk({ title: 'Own pending request', renter: 'anna', owner: 'erik' }),
            mk({ title: 'Incoming pending request' }),
          ];
          await page.getByRole('button', { name: 'Refresh', exact: true }).first().click();
          await page.locator('[data-booking-date-group="ongoing"]').waitFor();
          assert.equal(await page.locator('[data-booking-preview="bookings"] li').count(), 2, 'two across date groups, not two each');
          assert.match(await page.locator('[data-summary-tiles] a[href="#bookings"]').innerText(), /^Bookings\s*4/, 'summary includes ongoing plus upcoming, never labels them all upcoming');
          assert.match(await page.locator('[data-booking-date-group="ongoing"]').innerText(), /Ongoing bookings[\s\S]*Ongoing paid booking/);
          assert.match(await page.locator('[data-booking-date-group="upcoming"]').innerText(), /Upcoming bookings[\s\S]*Upcoming paid booking/);
          const ongoingText = await page.locator('[data-booking-date-group="ongoing"]').innerText();
          assert.match(ongoingText, /Return today/);
                    assert.doesNotMatch(ongoingText, /Confirmed|In progress|Ends today|Return on/, 'ongoing rows carry no redundant Confirmed badge');
          assert.match(await page.locator('[data-booking-date-group="upcoming"]').innerText(), /Confirmed/, 'upcoming keeps its badge');
          assert.match(await page.locator('[data-request-section="outgoing"]').innerText(), /My requests[\s\S]*Waiting for a response[\s\S]*Own pending request/);
          assert.match(await page.locator('[data-request-section="incoming"]').innerText(), /Requests to review[\s\S]*Incoming pending request/);
          const visible = await page.locator('#bookings, #requests, #account-overview').allInnerTexts();
          assert.doesNotMatch(visible.join(' '), /Your request|For your item|Paid with|Swish test|Wallet used|Payment details|Third booking hidden|Completed booking hidden|Declined request hidden/);
          assert.equal(await page.locator('[data-see-all-bookings]').getAttribute('href'), '/account/requests?tab=bookings&role=renting');
          await page.screenshot({ path: path.join(out, `account-separated-lists-${mode}.png`), fullPage: true });
          await page.locator('[data-preview-role]').getByRole('button', { name: /Renting from me/ }).click();
          assert.equal(await page.locator('[data-booking-preview="bookings"] li').count(), 1);
          assert.match(await page.locator('#bookings').innerText(), /Owner ongoing booking/);
          assert.match(await page.locator('#bookings').innerText(), /3 days until return/);
          assert.doesNotMatch(await page.locator('#bookings').innerText(), /Confirmed/);
          assert.doesNotMatch(await page.locator('#bookings').innerText(), /Your request|For your item|Paid with|Payment details/);
          // Only the renter can inspect their method, only on the full details list.
          await page.goto(base + '/account/requests?tab=bookings&role=renting', { waitUntil: 'networkidle' });
          const detail = page.locator('li[data-booking-id]').filter({ hasText: 'Ongoing paid booking' });
          await detail.waitFor();
          assert.doesNotMatch(await detail.innerText(), /Your request/);
          await detail.getByText('Payment details', { exact: true }).click();
          assert.match(await detail.innerText(), /Paid with Swish test/);
          await page.goto(base + '/account/requests?tab=bookings&role=owner', { waitUntil: 'networkidle' });
          await page.locator('li[data-booking-id]').first().waitFor();
          assert.doesNotMatch(await page.locator('li[data-booking-id]').first().innerHTML(), /Paid with|Swish test|Wallet used/);
          await noOverflow();
        });
        await test('lead card: ongoing booking shows the return countdown without a Confirmed badge', async () => {
          await open('empty');
          const today = await page.evaluate(() => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Stockholm' }).format(new Date()));
          const plus = (n) => new Date(Date.parse(today + 'T00:00:00Z') + n * 86400000).toISOString().slice(0, 10);
          bookings = [mk({ title: 'Lead ongoing', renter: 'anna', owner: 'erik', status: 'confirmed', start: today, end: plus(1) })];
          await page.getByRole('button', { name: 'Refresh', exact: true }).first().click();
          const lead = page.locator('#account-overview article[data-account-priority="upcoming"]');
          await lead.waitFor();
          const t = await lead.innerText();
          assert.match(t, /Ongoing booking[\s\S]*Return tomorrow/);
          assert.doesNotMatch(t, /Confirmed(?! bookings)|In progress|Ends today/);
          await page.screenshot({ path: path.join(out, `account-lead-ongoing-${mode}.png`), fullPage: true });
        });
        await test('history: completed booking with a current or future end shows no return countdown', async () => {
          await open('empty');
          const today = await page.evaluate(() => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Stockholm' }).format(new Date()));
          const plus = (n) => new Date(Date.parse(today + 'T00:00:00Z') + n * 86400000).toISOString().slice(0, 10);
          bookings = [mk({ title: 'Completed future end', renter: 'anna', owner: 'erik', status: 'confirmed', earn: 'available', start: today, end: plus(2) }),
            mk({ title: 'Ongoing live', renter: 'anna', owner: 'erik', status: 'confirmed', start: today, end: plus(2) })];
          await page.goto(base + '/account/requests?tab=history', { waitUntil: 'networkidle' });
          const row = page.locator('li[data-booking-id]').filter({ hasText: 'Completed future end' });
          await row.first().waitFor({ state: 'attached' });
          await openFolds();
          assert.doesNotMatch(await row.innerText(), /until return|Return (today|tomorrow)|Return on/);
          assert.equal(await page.locator('li[data-booking-id]').filter({ hasText: 'Ongoing live' }).count(), 0, 'ongoing stays out of History');
          await page.goto(base + '/account/requests?tab=bookings', { waitUntil: 'networkidle' });
          const live = page.locator('li[data-booking-id]').filter({ hasText: 'Ongoing live' });
          await live.waitFor();
          assert.match(await live.innerText(), /2 days until return/);
          assert.equal(await page.locator('li[data-booking-id]').filter({ hasText: 'Completed future end' }).count(), 0);
        });
        await test('summary layout: zero through four nonzero metrics, max two columns and wider content', async () => {
          for (let count = 0; count <= 4; count++) {
            await open('empty');
            kase = { ...kase, wallet: wallet(count ? 25000 : 0) };
            const fixtures = [mk({ title: 'Tile approval' }), mk({ title: 'Tile upcoming', status: 'confirmed' }), mk({ title: 'Tile waiting', renter: 'anna', owner: 'erik' })];
            bookings = fixtures.slice(0, Math.max(0, count - 1));
            await page.getByRole('button', { name: 'Refresh', exact: true }).first().click();
            await page.waitForFunction(n => document.querySelectorAll('[data-summary-tiles] > a').length === n, Math.max(1, count));
            const tiles = page.locator('[data-summary-tiles] > a');
            assert.equal(await tiles.count(), Math.max(1, count), `zero status metrics hidden, wallet stays at count ${count}`);
            const boxes = await tiles.evaluateAll(els => els.map(el => { const b = el.getBoundingClientRect(); return { x: Math.round(b.x), y: Math.round(b.y), w: b.width }; }));
            const rows = new Map();
            for (const box of boxes) rows.set(box.y, (rows.get(box.y) || 0) + 1);
            assert(Math.max(...rows.values()) <= (width < 640 ? 1 : 2), JSON.stringify(boxes));
            if (count === 4) assert.deepEqual([...rows.values()], width < 640 ? [1, 1, 1, 1] : [2, 2], 'four tiles form 2x2 or mobile stack');
            if (width >= 1024) {
              const main = await page.locator('#account-overview').boundingBox();
              assert(main.width >= Math.min(1200, width - 64) - 184, `160px rail + 24px gap leave wider account content ${main.width}`);
            }
            await noOverflow();
            if (count === 4) await page.screenshot({ path: path.join(out, `account-layout-${mode}.png`), fullPage: true });
          }
        });
        await test('my listings: preview 3, See all, bounded pages, view/edit, session switch', async () => {
          await open('many');
          const sec = page.locator('#account-listings');
          await sec.locator('[data-my-listings="preview"] li').first().waitFor();
          assert.equal(await sec.locator('[data-my-listings="preview"] li').count(), 3);
          assert.match(await sec.locator('h2').innerText(), /My listings\s*\(14\)/);
          const th = sec.locator('[data-my-listings="preview"] li [data-listing-thumb]');
          assert.deepEqual(await th.evaluateAll(els => els.map(e => e.dataset.listingThumb)), ['image', 'placeholder', 'placeholder'], 'thumbnail only where a photo exists');
          const img = sec.locator('[data-my-listings="preview"] li img');
          assert.equal(await img.count(), 1); assert.equal(await img.getAttribute('loading'), 'lazy'); assert.equal(await img.getAttribute('alt'), '');
          assert.equal((await img.boundingBox()).width, 64);
          assert.equal(await sec.getByRole('link', { name: 'Edit Anna item 1' }).getAttribute('href'), '/listings/30000000-0000-4000-8000-000000000001/edit');
          assert.equal(await sec.getByRole('link', { name: 'View Anna item 1' }).getAttribute('href'), '/listings/30000000-0000-4000-8000-000000000001');
          assert(listingCalls.every(q => /limit=(3|12)\b/.test(q) && /sort=created-desc/.test(q)), 'bounded server page: ' + listingCalls.join(' '));
          await sec.locator('[data-see-all-listings]').click();
          await page.waitForURL(/\/account\/listings$/);
          await page.locator('[data-my-listings="full"] li').first().waitFor();
          assert.equal(await page.locator('[data-my-listings="full"] li').count(), 12);
          await page.locator('nav[aria-label="Listing pages"]').getByRole('button', { name: 'Next' }).click();
          await page.getByText('13–14 of 14').waitFor();
          assert.equal(await page.locator('[data-my-listings="full"] li').count(), 2);
          assert(await page.locator('nav[aria-label="Listing pages"]').getByRole('button', { name: 'Next' }).isDisabled());
          assert(listingCalls.some(q => /offset=12/.test(q)));
          await noOverflow();
          // Session switch: Erik never sees Anna's rows.
          kase = CASES.waiting; sessionUser = U.erik; bookings = JSON.parse(JSON.stringify(kase.bookings));
          await page.goto(base + '/account/listings', { waitUntil: 'networkidle' });
          await page.locator('[data-my-listings="full"] li').first().waitFor();
          assert.deepEqual(await page.locator('[data-my-listings="full"] li h4').allInnerTexts(), ['Erik only item']);
        });
        await test('my listings: signed out sees sign in, no rows', async () => {
          sessionUser = null; listingCalls = [];
          await page.goto(base + '/account/listings', { waitUntil: 'networkidle' });
          await page.getByRole('link', { name: 'Sign in' }).waitFor();
          assert.equal(await page.locator('[data-my-listings] li').count(), 0);
          assert.equal(listingCalls.length, 0, 'no listing fetch while signed out');
        });
        await test('account top: no demo banner, no duplicate Create listing', async () => {
          await open('many');
          assert.equal(await page.locator('main').getByText('Demo only. No real money.').count(), await page.locator('#account-wallet').getByText('Demo only. No real money.').count(), 'only inside the wallet panel, not the page top');
          assert.equal(await page.locator('main header').getByRole('link', { name: 'Create listing' }).count(), 0);
        });
        await test('header: coloured 48px avatar next to Your account', async () => {
          await open('approvals');
          const av = page.locator('main header [data-profile-avatar]');
          assert.equal(await av.count(), 1, 'avatar rendered in account header');
          const info = await av.evaluate(el => { const r = el.getBoundingClientRect(), cs = getComputedStyle(el); return { w: r.width, h: r.height, bg: cs.backgroundColor, text: el.textContent, hidden: el.getAttribute('aria-hidden') }; });
          assert.equal(Math.round(info.w), 48); assert.equal(Math.round(info.h), 48);
          assert.equal(info.text, 'AL'); assert.equal(info.hidden, 'true');
          assert(!/rgba?\(0, 0, 0(, 0)?\)|transparent/.test(info.bg), `coloured background: ${info.bg}`);
          const h1 = await page.locator('main header h1').boundingBox(), a = await av.boundingBox();
          assert(Math.abs((a.y + a.height / 2) - (h1.y + h1.height / 2)) < 40 && a.x < h1.x, 'avatar beside the heading');
          await noOverflow();
        });
        await test('route guard: signed out sees sign in, no rows', async () => {
          sessionUser = null; kase = CASES.many; bookings = JSON.parse(JSON.stringify(kase.bookings));
          await page.goto(base + '/account/requests', { waitUntil: 'networkidle' });
          await page.getByRole('link', { name: 'Sign in' }).waitFor();
          assert.equal(await page.locator('li[data-booking-id]').count(), 0);
        });
        await test('summary: one request has guarded direct decisions and network failure never clears pending', async () => {
          await open('approvals');
          assert.equal(await lead().getByRole('button', { name: 'Approve', exact: true }).count(), 1);
          assert.equal(await lead().getByRole('button', { name: 'Decline', exact: true }).count(), 1);
          actionDelay = 700; actionFailure = true;
          await lead().getByRole('button', { name: 'Approve', exact: true }).click();
          assert(await lead().getByRole('button', { name: 'Approving…', exact: true }).isDisabled());
          assert(await lead().getByRole('button', { name: 'Decline', exact: true }).isDisabled());
          assert(await page.locator('#requests').getByRole('button', { name: 'Decline', exact: true }).isDisabled());
          await page.locator('[role="alert"]').first().waitFor();
          await page.waitForTimeout(900);
          assert.equal(await priority(), 'approvals');
          assert.equal(await lead().getByRole('button', { name: 'Approve', exact: true }).count(), 1);
          assert.equal(calls.filter(c => /\/approve$/.test(c)).length, 1);
          assert(await page.locator('[role="alert"]').first().isVisible(), 'network failure remains visible');
        });
        await test('summary: review scroll clears sticky navigation and cleans transient highlight', async () => {
          await open('overlap');
          assert.equal(await lead().getByRole('button', { name: 'Approve', exact: true }).count(), 0, 'multiple requests need review');
          await page.evaluate(() => { window.__scrolls = []; const original = window.scrollTo.bind(window); window.scrollTo = opts => { window.__scrolls.push(opts); original(opts); }; });
          await lead().getByRole('link', { name: 'Review request' }).click();
          const row = page.locator('[data-request-highlight]');
          await row.waitFor();
          const position = await row.evaluate(el => ({ top: el.getBoundingClientRect().top, header: document.querySelector('[data-site-header]').getBoundingClientRect().bottom }));
          assert(position.top >= position.header + 30, JSON.stringify(position));
          assert.equal(await page.evaluate(() => window.__scrolls.at(-1).behavior), 'instant');
          await row.waitFor({ state: 'detached', timeout: 3500 });
          assert.equal(await page.locator('[data-request-highlight]').count(), 0);
          await page.emulateMedia({ reducedMotion: 'no-preference' });
          await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
          await lead().getByRole('link', { name: 'Review request' }).click();
          assert.equal(await page.evaluate(() => window.__scrolls.at(-1).behavior), 'smooth');
          assert(await page.locator('[data-request-highlight]').evaluate(el => el === document.activeElement), 'review keeps keyboard focus on the target row');
          await page.emulateMedia({ reducedMotion: 'reduce' });
        });
        await test('owner approve updates row, endpoint, next lead', async () => {
          await open('approvals');
          assert.equal(await priority(), 'approvals');
          const btn = page.getByRole('button', { name: 'Approve', exact: true }).first();
          await btn.focus(); await btn.click();
          await page.waitForFunction(() => document.querySelector('#account-overview article[data-account-priority]')?.getAttribute('data-account-priority') !== 'approvals');
          assert(calls.some(c => /^POST \/bookings\/[^/]+\/approve$/.test(c)), `approve endpoint called: ${calls}`);
          assert.equal(await priority(), 'upcoming');
          assert(!(await page.getByText(/Earnings available|available earnings/i).count()), 'earnings not available after approve');
          assert(!calls.some(c => c.includes('wallet')), 'no wallet writes');
        });
        await test('owner decline endpoint', async () => {
          await open('approvals');
          await page.getByRole('button', { name: 'Decline', exact: true }).first().click();
          await page.waitForFunction(() => document.querySelector('#account-overview article[data-account-priority]')?.getAttribute('data-account-priority') !== 'approvals');
          assert(calls.some(c => /\/decline$/.test(c)), `decline endpoint: ${calls}`);
        });
        await test('owner complete endpoint', async () => {
          await open('earnings');
          await page.goto(base + '/account/requests?tab=history', { waitUntil: 'networkidle' });
          await openFolds();
          const btn = page.getByRole('button', { name: 'Complete demo rental' }).first();
          await btn.click();
          await page.waitForFunction(() => ![...document.querySelectorAll('button')].some(b => b.textContent === 'Complete demo rental'));
          assert(calls.some(c => /\/complete$/.test(c)), `complete endpoint: ${calls}`);
        });
        await test('wallet: zero / positive / loading / failure', async () => {
          await open('empty');
          assert.match(await page.locator('section[aria-labelledby="wallet-heading"]').innerText(), /0|zero/i);
          await open('wallet');
          await page.waitForFunction(() => /250/.test(document.querySelector('#account-wallet')?.textContent || ''));
          assert.equal(await priority(), 'wallet');
          await open('empty', { delay: 1500 });
          await page.getByText('Loading demo balance…').waitFor();
          await page.getByText('Loading demo balance…').waitFor({ state: 'detached', timeout: 6000 });
          await open('wallet', { mode: 'fail' });
          await page.locator('section[aria-labelledby="wallet-heading"] [role="alert"]').waitFor();
          assert.notEqual(await priority(), 'wallet', 'failed wallet read must not claim a positive balance lead');
        });
        await test('withdraw details accessible, same id behaviour', async () => {
          await open('wallet');
          const w = page.locator('section[aria-labelledby="wallet-heading"]');
          const expander = w.locator('summary, button[aria-expanded="false"]').filter({ hasText: /withdraw/i }).first();
          if (await expander.count()) { await expander.focus(); await page.keyboard.press('Enter'); }
          const amount = w.getByLabel('Test amount (SEK)');
          await amount.waitFor(); await amount.fill('10');
          await w.getByRole('button', { name: 'Withdraw via MSS test' }).click();
          await w.locator('[role="alert"]').waitFor();
          assert(calls.filter(c => c === 'POST /wallet/payouts').length === 1, 'one blocked payout attempt');
          const retry = w.getByRole('button', { name: 'Check withdrawal' });
          assert(await retry.count(), 'same-request retry offered after interrupted response');
        });
        await test('account switch: no stale lead', async () => {
          await open('approvals');
          assert.equal(await priority(), 'approvals');
          kase = CASES['waiting']; bookings = JSON.parse(JSON.stringify(kase.bookings)); sessionUser = U.erik;
          await page.evaluate(() => window.dispatchEvent(new Event('demo-session-change')));
          await page.goto(base + '/account', { waitUntil: 'networkidle' });
          await overview().waitFor();
          assert.equal(await priority(), 'waiting');
          assert.doesNotMatch(await page.locator('main').innerText(), /Owner approve me/);
        });
        await test('focus: lead button stable and visible', async () => {
          await open('approvals');
          const btn = page.getByRole('button', { name: 'Approve', exact: true }).first();
          await btn.focus();
          assert(await btn.evaluate(el => el === document.activeElement), 'focused');
          const b = await btn.boundingBox(); assert(b.width >= 44 || b.height >= 32, 'usable hit target');
          await page.mouse.move(0, 0);
          assert(await btn.evaluate(el => el === document.activeElement), 'focus survives idle polling');
        });
        await test('countdown: incoming and own requests tick once a minute through expiry, exact deadline retained', async () => {
          await page.clock.install({ time: new Date('2026-11-28T12:00:00Z') });
          await page.clock.pauseAt(new Date('2026-11-28T12:00:01Z'));
          await open('empty');
          const rows = [
            mk({ title: 'Two hours incoming', deadline: '2026-11-28T14:00:01Z' }),
            mk({ title: 'One hour incoming', deadline: '2026-11-28T13:00:01Z' }),
            mk({ title: 'Fifty nine own', renter: 'anna', owner: 'erik', deadline: '2026-11-28T12:59:01Z' }),
            mk({ title: 'One minute own', renter: 'anna', owner: 'erik', deadline: '2026-11-28T12:01:01Z' }),
            mk({ title: 'Subminute own', renter: 'anna', owner: 'erik', deadline: '2026-11-28T12:00:31Z' }),
            mk({ title: 'Expired incoming', deadline: '2026-11-28T12:00:00Z' }),
            mk({ title: 'Missing incoming', deadline: null }),
            mk({ title: 'Invalid own', renter: 'anna', owner: 'erik', deadline: 'not-a-date' }),
          ];
          bookings = rows;
          await page.goto(base + '/account/requests?tab=requests', { waitUntil: 'networkidle' });
          if (dark) await page.evaluate(() => { document.documentElement.dataset.theme = 'dark'; });
          const row = title => page.locator('li[data-booking-id]').filter({ hasText: title });
          for (const [title, expected] of [['Two hours incoming', '2 hours left'], ['One hour incoming', '1 hour left'], ['Fifty nine own', '59 minutes left'], ['One minute own', '1 minute left'], ['Subminute own', '1 minute left'], ['Expired incoming', 'Expired'], ['Missing incoming', 'Response deadline unavailable'], ['Invalid own', 'Response deadline unavailable']]) {
            await row(title).waitFor();
            assert.equal(await row(title).locator('[data-response-countdown]').innerText(), expected, title);
          }
          const exact = row('Two hours incoming').locator('time[data-response-countdown]');
          assert.equal(await exact.getAttribute('datetime'), '2026-11-28T14:00:01Z');
          assert.match(await exact.getAttribute('title'), /Response deadline/);
          assert.equal(await page.locator('[data-role-filter]').count(), 0);
          assert.doesNotMatch(await page.locator('#requests').innerText(), /Decide by|Owner decision due|0 hours left|0 minutes left/);
          await page.clock.fastForward(60_000);
          assert.equal(await row('Two hours incoming').locator('[data-response-countdown]').innerText(), '1 hour left');
          assert.equal(await row('One hour incoming').locator('[data-response-countdown]').innerText(), '59 minutes left');
          assert.equal(await row('One minute own').locator('[data-response-countdown]').innerText(), 'Expired');
          assert.equal(await row('Subminute own').locator('[data-response-countdown]').innerText(), 'Expired');
          assert.deepEqual(calls, [], 'countdown never posts financial actions or fabricates a server status transition');
          await page.screenshot({ path: path.join(out, `account-countdowns-${mode}.png`), fullPage: true });
          await noOverflow();
          // Overview still previews two per direction; both See all links keep their old role URL semantics.
          await page.goto(base + '/account', { waitUntil: 'networkidle' });
          for (const [key, role] of [['incoming', 'owner'], ['outgoing', 'renting']]) {
            assert.equal(await page.locator(`[data-request-section="${key}"] li[data-booking-id]`).count(), 2);
            assert.equal(await page.locator(`[data-see-all-requests="${key}"]`).getAttribute('href'), `/account/requests?tab=requests&role=${role}`);
          }
          await page.clock.resume();
        });
        await context.close();
      }
    }
  } finally { await browser.close(); }
  const failed = results.filter(r => r.status === 'FAIL');
  console.log(`${results.length - failed.length}/${results.length} passed`);
  process.exit(failed.length ? 1 : 0);
})();
