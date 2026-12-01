// Isolated browser QA for the two transient toasts (published listing, new incoming rental request).
// A fictional in-process mock API on :4515 stands in for apps/api; run the web app against it:
//   API_BASE_URL=http://127.0.0.1:4515 WEB_ORIGIN=http://127.0.0.1:4514 npx next dev --hostname 127.0.0.1 --port 4514
//   PLAYWRIGHT_CORE=/path/to/playwright-core CHROME=/path/to/chrome node qa/transient-notices.cjs
const http = require('node:http');
const { chromium } = require(process.env.PLAYWRIGHT_CORE || 'playwright-core');
const base = process.env.QA_BASE_URL || 'http://127.0.0.1:4514';
const A = { id: '11111111-1111-4111-8111-111111111111', name: 'Anna Demo', email: 'anna@demo.example' };
const B = { id: '22222222-2222-4222-8222-222222222222', name: 'Bo Demo', email: 'bo@demo.example' };
const R = { id: '33333333-3333-4333-8333-333333333333', name: 'Renter Demo' };
const tokens = { ['a'.repeat(40)]: A, ['b'.repeat(40)]: B };
const L1 = '44444444-4444-4444-8444-444444444444';
const listing = { id: L1, title: 'Demo tent', description: 'Fictional demo listing.', category: 'outdoor', city: 'Stockholm', dailyPriceSek: 100, owner: { id: A.id, name: A.name } };
const req = (id, owner) => ({ id, status: 'pending_approval', paymentStatus: 'paid', holdExpiresAt: null, owner: { id: owner.id, name: owner.name }, renter: { id: R.id, name: R.name },
  listingId: L1, listingTitle: 'Demo tent', startDate: '2026-12-10', endDate: '2026-12-10', days: 1, dailyPriceSek: 100, totalPriceSek: 100, environment: null, payment: null,
  totalOre: 10000, ownerCredited: false, walletAppliedOre: 10000, swishAmountOre: 0, walletReturnedOre: 0, fundingSource: 'wallet', approvedAt: null, createdAt: '2026-11-28T10:00:00.000Z' });
const bookings = { [A.id]: [req('55555555-5555-4555-8555-000000000001', A)], [B.id]: [req('55555555-5555-4555-8555-000000000002', B)] };

const api = http.createServer((q, s) => {
  const url = new URL(q.url, 'http://x');
  const token = /demo_session=([A-Za-z0-9_-]+)/.exec(q.headers.cookie || '')?.[1];
  const user = tokens[token] || null;
  const send = (code, body) => { s.writeHead(code, { 'Content-Type': 'application/json' }); s.end(JSON.stringify(body)); };
  if (url.pathname === '/v1/auth/session') return send(200, { user });
  if (url.pathname === '/v1/categories') return send(200, { items: [{ slug: 'outdoor', name: 'Outdoor' }] });
  if (url.pathname === '/v1/listings') return send(200, { items: [listing], total: 1 });
  if (url.pathname === `/v1/listings/${L1}`) return send(200, listing);
  if (url.pathname === '/v1/bookings') return user ? send(200, { items: bookings[user.id] }) : send(401, { error: { code: 'unauthorized', message: 'Log in' } });
  send(404, { error: { code: 'not_found', message: 'Not found' } });
});

let failures = 0;
const check = (name, ok, detail) => { console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : ' ' + JSON.stringify(detail)}`); if (!ok) failures++; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function context(browser, token, opts = {}) {
  const ctx = await browser.newContext(opts);
  await ctx.addCookies([{ name: 'demo_session', value: token, domain: '127.0.0.1', path: '/' }]);
  return ctx;
}
const toastBox = (page, p) => page.locator(`[data-toast=${p}]`).boundingBox();
const noOverflow = (page) => page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth);
const focusIsBody = (page) => page.evaluate(() => document.activeElement === document.body);

(async () => {
  await new Promise((r) => api.listen(4515, '127.0.0.1', r));
  const browser = await chromium.launch({ executablePath: process.env.CHROME, headless: true });
  try {
    for (const [w, h] of [[390, 844], [1280, 800]]) {
      const tag = `w${w}`;
      // 1. Publisher toast: marker consumed once, top-centre under the sticky header, 3 s, no focus steal.
      let ctx = await context(browser, 'a'.repeat(40), { viewport: { width: w, height: h } });
      let page = await ctx.newPage();
      await page.goto(`${base}/listings/${L1}`, { waitUntil: 'networkidle' });
      await page.evaluate((id) => sessionStorage.setItem('demo:published-listing', id), L1);
      await page.goto(`${base}/listings/${L1}?published=1`, { waitUntil: 'networkidle' });
      const top = page.locator('[data-toast=top]');
      await top.waitFor({ timeout: 8000 });
      const shownAt = Date.now();
      check(`${tag} publish toast text`, (await top.innerText()).includes('Your listing was successfully published'));
      check(`${tag} live region polite status`, await page.locator('[data-toast-region=top]').evaluate((e) => e.getAttribute('role') === 'status' && e.getAttribute('aria-live') === 'polite'));
      check(`${tag} no persistent published notice`, !(await page.locator('[data-tour=listing-owner-actions]').innerText()).includes('successfully published'));
      check(`${tag} owner edit button stays`, await page.getByRole('link', { name: 'Edit listing' }).isVisible());
      const hb = await page.locator('[data-site-header]').boundingBox(), tb = await toastBox(page, 'top');
      check(`${tag} toast under header and centred`, tb.y >= hb.y + hb.height && Math.abs(tb.x + tb.width / 2 - w / 2) < 3, { hb, tb });
      check(`${tag} no horizontal overflow`, await noOverflow(page));
      check(`${tag} focus not stolen`, await focusIsBody(page));
      check(`${tag} published flag removed from URL`, !page.url().includes('published=1'), page.url());
      await sleep(Math.max(0, shownAt + 2400 - Date.now()));
      check(`${tag} still visible at ~2.4s`, await top.isVisible());
      await sleep(Math.max(0, shownAt + 3600 - Date.now()));
      check(`${tag} gone by ~3.6s`, (await top.count()) === 0);
      await page.reload({ waitUntil: 'networkidle' }); await sleep(1200);
      check(`${tag} reload does not re-toast`, (await top.count()) === 0);
      // 2. Initial old pending request: dot only, no toast.
      check(`${tag} old pending shows no request toast`, (await page.locator('[data-toast=profile]').count()) === 0);
      // 3. New incoming request via the existing refresh event: light-blue toast under the profile anchor; dot stays.
      bookings[A.id].push(req(`55555555-5555-4555-8555-1000000000${w === 390 ? '01' : '02'}`, A));
      await page.evaluate(() => window.dispatchEvent(new Event('booking-approvals-changed')));
      const prof = page.locator('[data-toast=profile]');
      await prof.waitFor({ timeout: 5000 });
      check(`${tag} request toast text`, (await prof.innerText()).includes('You have a new rental request.'));
      const anchor = await page.locator('[data-toast-anchor=profile]').evaluateAll((els) => els.map((e) => e.getBoundingClientRect()).find((r) => r.width > 0));
      await sleep(250); // let the 160 ms entry animation settle before measuring
      const pb = await toastBox(page, 'profile');
      check(`${tag} request toast below profile anchor, inside viewport`, pb.y >= anchor.bottom && pb.x >= 0 && pb.x + pb.width <= w, { anchor, pb });
      check(`${tag} request toast light blue`, await prof.evaluate((e) => getComputedStyle(e).backgroundColor === 'rgb(234, 243, 255)'));
      check(`${tag} focus not stolen (request)`, await focusIsBody(page));
      await page.mouse.wheel(0, 600); await sleep(200);
      const pb2 = await toastBox(page, 'profile');
      check(`${tag} stays anchored on scroll`, Math.abs(pb2.y - pb.y) < 2, { pb, pb2 });
      check(`${tag} no horizontal overflow (request)`, await noOverflow(page));
      await sleep(3600);
      check(`${tag} request toast gone after 3s`, (await prof.count()) === 0);
      const dot = '[aria-label*="your approval"]';
      check(`${tag} red dot remains until handled`, (await page.locator(dot).count()) > 0);
      await page.evaluate(() => window.dispatchEvent(new Event('booking-approvals-changed'))); await sleep(1000);
      check(`${tag} same request not re-toasted`, (await prof.count()) === 0);
      // 4. Account switch by cookie: B's old requests are a baseline, and A's marker never toasts for B.
      bookings[A.id].push(req(`55555555-5555-4555-8555-2000000000${w === 390 ? '01' : '02'}`, A));
      await ctx.addCookies([{ name: 'demo_session', value: 'b'.repeat(40), domain: '127.0.0.1', path: '/' }]);
      await page.evaluate((id) => sessionStorage.setItem('demo:published-listing', id), L1);
      await page.goto(`${base}/listings/${L1}?published=1`, { waitUntil: 'networkidle' }); await sleep(1500);
      check(`${tag} switched account sees no toasts`, (await page.locator('[data-toast]').count()) === 0);
      await ctx.close();
      // 5. Reduced motion: no animation, still 3 s, no focus.
      ctx = await context(browser, 'a'.repeat(40), { viewport: { width: w, height: h }, reducedMotion: 'reduce' });
      page = await ctx.newPage();
      await page.goto(`${base}/listings/${L1}`, { waitUntil: 'networkidle' });
      await page.evaluate((id) => sessionStorage.setItem('demo:published-listing', id), L1);
      await page.goto(`${base}/listings/${L1}?published=1`, { waitUntil: 'networkidle' });
      await page.locator('[data-toast=top]').waitFor({ timeout: 8000 });
      const t0 = Date.now();
      check(`${tag} reduced motion: no animation`, await page.locator('[data-toast=top]').evaluate((e) => getComputedStyle(e).animationName === 'none'));
      check(`${tag} reduced motion: focus not stolen`, await focusIsBody(page));
      await sleep(Math.max(0, t0 + 3600 - Date.now()));
      check(`${tag} reduced motion: gone after 3s`, (await page.locator('[data-toast=top]').count()) === 0);
      await ctx.close();
    }
  } finally {
    await browser.close();
    api.close();
  }
  console.log(failures ? `${failures} FAILED` : 'ALL PASS');
  process.exit(failures ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
