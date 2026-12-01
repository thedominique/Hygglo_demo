/* READ-ONLY live check of Anna's approval indicators on the public demo. Only writes: auth login/logout.
 * QA_BASE=https://dominique-hygglo-demo.fly.dev PLAYWRIGHT_MODULE=... CHROME_PATH=... node apps/web/qa/approval-live.cjs
 * Optional: QA_OUTPUT (screenshots), QA_BASELINE_ONLY=1 (data counts only, no UI), QA_EXPECT_ICON=1 (assert new AI icon + sticky header), QA_EXPECT_PLAIN_DOT=1 (assert the visible approval dot is a plain 12px red circle).
 * Computes the expected count from live /bookings (owner = Anna, pending_approval, paid|credited, hold unexpired)
 * and compares to nav dot, mobile sheet "N to approve" and aria-labels. Prints statuses/payment/hold only. No cookies, no payloads.
 */
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright-core');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const base = process.env.QA_BASE || 'https://dominique-hygglo-demo.fly.dev';
assert(base.startsWith('https://dominique-hygglo-demo.fly.dev'), 'Live QA targets the public demo only');
const out = path.resolve(process.env.QA_OUTPUT || 'apps/web/qa/output');
fs.mkdirSync(out, { recursive: true });
const headers = { Origin: new URL(base).origin, 'Content-Type': 'application/json' };
const failures = [];
const check = (name, ok, detail) => { console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail === undefined ? '' : ' ' + JSON.stringify(detail))); if (!ok) failures.push(name); };

const plainDot = (loc) => loc.evaluate((e) => { const s = getComputedStyle(e), r = e.getBoundingClientRect(); const m = /rgba?\((\d+),\s*(\d+),\s*(\d+)/.exec(s.backgroundColor) || []; const [R, G, B] = m.slice(1).map(Number); return { w: r.width, h: r.height, border: s.borderTopWidth, shadow: s.boxShadow, outline: s.outlineStyle === 'none' || s.outlineWidth === '0px' ? 'none' : s.outlineStyle, radius: s.borderTopLeftRadius, bg: s.backgroundColor, red: R > 150 && G < 90 && B < 90, visible: s.visibility !== 'hidden' && s.display !== 'none' && r.width > 0 }; });
const isPlainDot = (i) => i.visible && Math.round(i.w) === 12 && Math.round(i.h) === 12 && i.border === '0px' && i.shadow === 'none' && i.outline === 'none' && (i.radius === '50%' || parseFloat(i.radius) >= 6) && i.red;
(async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH, headless: true });
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  try {
    const login = await ctx.request.post(base + '/api/market/auth/login', { headers, data: { email: 'anna@demo.example', password: 'Demo-Anna-2026!' } });
    check('login 200', login.status() === 200, login.status());
    const me = (await login.json()).user;
    const res = await ctx.request.get(base + '/api/market/bookings');
    check('bookings 200', res.status() === 200, res.status());
    const items = (await res.json()).items;
    const now = Date.now();
    const rows = items.filter((b) => b.status === 'pending_approval').map((b) => ({
      role: b.owner.id === me.id ? 'owner' : b.renter.id === me.id ? 'renter' : 'other',
      status: b.status, payment: b.paymentStatus, holdExpiresAt: b.holdExpiresAt,
      expired: b.holdExpiresAt !== null && Date.parse(b.holdExpiresAt) <= now,
    }));
    const ownerPending = rows.filter((r) => r.role === 'owner');
    const funded = (r) => ['paid', 'credited'].includes(r.payment);
    const expected = ownerPending.filter((r) => funded(r) && !r.expired).length;
    console.log('total bookings', items.length, '| pending_approval rows:', JSON.stringify(rows));
    console.log('owner pending (canDecide):', ownerPending.length, '| funded+unexpired (nav dot rule):', expected);
    const mismatch = ownerPending.filter((r) => !(funded(r) && !r.expired));
    check('no actionable-list mismatch (every owner pending row is funded+unexpired)', mismatch.length === 0, mismatch);

    if (!process.env.QA_BASELINE_ONLY) {
      for (const [w, h] of [[390, 844], [1280, 800]]) {
        const page = await ctx.newPage();
        await page.setViewportSize({ width: w, height: h });
        await page.goto(base + '/', { waitUntil: 'networkidle' });
        await page.waitForTimeout(1500);
        const tag = 'w' + w;
        if (w === 1280) {
          const dots = await page.locator('[data-testid=approval-dot]').count();
          check(tag + ' avatar dot matches expected', (dots > 0) === (expected > 0), { dots, expected });
          const label = await page.locator('a[aria-label^="My account for"]').first().getAttribute('aria-label');
          check(tag + ' avatar label count', expected === 0 ? !/need/.test(label) : label.includes(`${expected} ${expected === 1 ? 'request needs' : 'requests need'}`), label);
          if (process.env.QA_EXPECT_PLAIN_DOT && expected > 0) {
            const style = await plainDot(page.locator('[data-testid=approval-dot]').first());
            check(tag + ' plain red avatar dot without borders', isPlainDot(style), style);
          }
        } else {
          const menu = page.locator('button[aria-label^="Menu"]').first();
          const ml = await menu.getAttribute('aria-label');
          check(tag + ' menu label count', expected === 0 ? ml === 'Menu' : ml.includes(`${expected} `), ml);
          if (process.env.QA_EXPECT_PLAIN_DOT && expected > 0) {
            const style = await plainDot(menu.locator('span[aria-hidden="true"]'));
            check(tag + ' plain red menu dot without borders', isPlainDot(style), style);
          }
          await menu.click();
          await page.waitForTimeout(500);
          const badge = page.locator('dialog >> text=/\\d+ to approve/');
          const txt = (await badge.count()) ? await badge.first().innerText() : null;
          check(tag + ' sheet badge', expected === 0 ? txt === null : txt === `${expected} to approve`, txt);
          await page.screenshot({ path: path.join(out, 'approval-live-sheet-390.png') });
          await page.keyboard.press('Escape');
        }
        await page.screenshot({ path: path.join(out, `approval-live-${tag}.png`) });
        const hdr = await page.evaluate(() => { const e = document.querySelector('header'); const s = getComputedStyle(e); return { position: s.position, top: s.top }; });
        console.log(tag, 'header', JSON.stringify(hdr));
        const ai = page.locator('[data-ai-original-trigger]').first();
        if (await ai.count()) {
          const measure = (b) => { const s = b.querySelector('svg'); const r = s.getBoundingClientRect(); return { w: r.width, h: r.height, ring: !!s.querySelector('path[d^="M19.9 15.6A8 8"]'), sparkle: !!s.querySelector('path[d^="M24 1.5Q"]'), circles: s.querySelectorAll('circle').length, paths: s.querySelectorAll('path').length, btn: b.getBoundingClientRect().width }; };
        const info = await ai.evaluate(measure);
          console.log(tag, 'AI icon', JSON.stringify(info));
          if (process.env.QA_EXPECT_ICON) {
            check(tag + ' new AI icon (open ring + handle + outer sparkle, >22px)', info.ring && info.sparkle && info.circles === 0 && info.paths === 3 && info.w > 22 && info.h > 22, info);
            check(tag + ' header sticky top 0', hdr.position === 'sticky' && hdr.top === '0px', hdr);
            await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
            const nav = page.locator('[data-ai-nav-trigger][data-visible=true]').first();
            try { await nav.waitFor({ state: 'visible', timeout: 5000 }); } catch { /* reported below */ }
            const navInfo = (await nav.count()) ? await nav.evaluate(measure) : null;
            console.log(tag, 'AI nav icon', JSON.stringify(navInfo));
            check(tag + ' sticky-nav AI trigger visible with same 26px icon', !!navInfo && navInfo.ring && navInfo.sparkle && navInfo.circles === 0 && navInfo.paths === 3 && Math.round(navInfo.w) === 26 && Math.round(navInfo.h) === 26 && navInfo.btn >= 44, navInfo);
          }
        } else if (process.env.QA_EXPECT_ICON) check(tag + ' AI search button present', false);
        await page.close();
      }
    }
  } catch (e) {
    check('unexpected error', false, String(e.message).slice(0, 300));
  } finally {
    try { const lo = await ctx.request.post(base + '/api/market/auth/logout', { headers, data: {} }); check('logout 200', lo.status() === 200, lo.status()); }
    catch (e) { check('logout 200', false, String(e.message).slice(0, 200)); }
    await browser.close();
  }
  if (failures.length) { console.log('FAILURES:', failures.join('; ')); process.exitCode = 1; }
})();
