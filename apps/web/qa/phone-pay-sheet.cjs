/* Focused browser QA for the /pay phone simulator "Pay sheet" (presentation only).
 * Build web first (npx next build --webpack in apps/web). Starts its own `next start` against a fail-closed loopback API.
 * Every browser call to /api/market/booking-payment-challenges/{inspect,resolve} is answered by an in-page fixture;
 * any other non-GET request, or any server-side API call, fails the run. No provider, bookings, AI or money.
 * PLAYWRIGHT_MODULE=/path/to/playwright-core CHROME_PATH=/path/to/chrome node apps/web/qa/phone-pay-sheet.cjs
 * Optional: QA_PORT=4972 QA_API_PORT=4973 QA_WIDTHS=320,390,1280 QA_SCHEMES=light,dark QA_OUTPUT=dir QA_CASE=regex
 */
const assert = require('node:assert/strict');
const http = require('node:http');
const path = require('node:path');
const fs = require('node:fs');
const { spawn } = require('node:child_process');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright-core');
const root = path.resolve(__dirname, '../../..');
const base = `http://127.0.0.1:${process.env.QA_PORT || 4972}`;
const out = path.resolve(process.env.QA_OUTPUT || path.join(root, 'test-results/phone-pay-sheet'));
fs.mkdirSync(out, { recursive: true });
const token = 'e'.repeat(64);
const AMOUNT_ORE = 27000;
const heights = { 320: 568, 390: 844, 1280: 800 };
const innerHeightOf = w => heights[w] || 800;
const violations = [], results = []; let preview, browser, logs = '';

const api = http.createServer((req, res) => { violations.push(`server ${req.method} ${req.url}`); res.writeHead(503, { 'Content-Type': 'application/json' }); res.end('{"error":{"code":"fixture","message":"No live API"}}'); });
async function start() {
  await new Promise(r => api.listen(Number(process.env.QA_API_PORT || 4973), '127.0.0.1', r));
  preview = spawn(process.execPath, [path.join(root, 'node_modules/next/dist/bin/next'), 'start', '--hostname', '127.0.0.1', '--port', new URL(base).port], { cwd: path.join(root, 'apps/web'), env: { ...process.env, API_BASE_URL: `http://127.0.0.1:${api.address().port}`, NEXT_TELEMETRY_DISABLED: '1' } });
  preview.stdout.on('data', b => logs += b); preview.stderr.on('data', b => logs += b);
  for (let i = 0; i < 150; i++) { if (preview.exitCode !== null) throw new Error(logs); try { if ((await fetch(base + '/pay')).ok) return; } catch {} await new Promise(r => setTimeout(r, 100)); }
  throw new Error('Preview failed: ' + logs);
}

/* plan: array of inspect replies, each {status, scenario?, delay?, fail?}; resolve: {status|fail, delay?} */
async function fixture({ width, scheme = 'light', motion = 'no-preference', inspect, resolve }) {
  const context = await browser.newContext({ viewport: { width, height: heights[width] || 800 }, deviceScaleFactor: 2, colorScheme: scheme, reducedMotion: motion, hasTouch: width < 900, isMobile: width < 900 });
  const page = await context.newPage();
  const counts = { inspects: 0, resolves: [] }; const errors = [];
  page.on('pageerror', e => errors.push(String(e)));
  page.on('console', m => { if (m.type() === 'error' && !/^Failed to load resource/.test(m.text())) errors.push(m.text()); }); // intentional fixture 4xx/5xx/aborts
  await page.route('**/*', async route => {
    const req = route.request(); const url = new URL(req.url());
    if (url.pathname === '/api/market/booking-payment-challenges/inspect' && req.method() === 'POST') {
      const body = JSON.parse(req.postData()); assert.deepEqual(Object.keys(body), ['token']); assert.equal(body.token, token);
      const step = inspect[Math.min(counts.inspects, inspect.length - 1)]; counts.inspects++;
      if (step.delay) await new Promise(r => setTimeout(r, step.delay));
      if (step.fail) return route.fulfill({ status: step.fail, contentType: 'application/json', body: '{"error":{"code":"fixture","message":"x"}}' });
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ amountOre: AMOUNT_ORE, expiresAt: new Date(Date.now() + 600000).toISOString(), status: step.status, scenario: step.scenario ?? null }) });
    }
    if (url.pathname === '/api/market/booking-payment-challenges/resolve' && req.method() === 'POST') {
      const body = JSON.parse(req.postData()); counts.resolves.push(body.scenario);
      const r = typeof resolve === 'function' ? resolve(counts.resolves.length) : resolve;
      if (r.delay) await new Promise(res => setTimeout(res, r.delay));
      if (r.abort) return route.abort('failed');
      if (r.fail) return route.fulfill({ status: r.fail, contentType: 'application/json', body: '{"error":{"code":"fixture","message":"x"}}' });
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ amountOre: AMOUNT_ORE, expiresAt: new Date(Date.now() + 600000).toISOString(), status: r.status, scenario: body.scenario }) });
    }
    if (req.method() === 'GET' && /^https:\/\/fonts\.(googleapis|gstatic)\.com$/.test(url.origin)) return route.fulfill({ status: 200, contentType: url.hostname.startsWith('fonts.g') && url.pathname.startsWith('/css') ? 'text/css' : 'font/woff2', body: '' }); // site web font: stubbed offline, system fallback
    if (req.method() !== 'GET') { violations.push(`browser ${req.method()} ${url.pathname}`); return route.abort('blockedbyclient'); }
    if (url.origin !== base) { violations.push(`external ${url.href}`); return route.abort('blockedbyclient'); }
    return route.continue();
  });
  return { context, page, counts, errors };
}
const geometry = page => page.evaluate(() => {
  const r = sel => { const el = document.querySelector(sel); if (!el) return null; const b = el.getBoundingClientRect(); return { top: b.top + scrollY, bottom: b.bottom + scrollY, left: b.left, right: b.right, height: b.height, width: b.width }; };
  return { sheet: r('section[aria-label="Demo payment simulator"]'), h1: r('h1'), amount: r('dl > div:nth-child(2) dd'), message: r('dl > div:nth-child(3)'), status: r('[role=status]'), actions: r('section > div:has(> button), [data-actions-placeholder]'), logo: r('img[data-brand-logo]'), tertiary: r('section > button'),
    vw: innerWidth, vh: innerHeight, docW: document.documentElement.scrollWidth, docH: document.documentElement.scrollHeight };
});
function lum(rgb) { const [r, g, b] = rgb.match(/[\d.]+/g).slice(0, 3).map(Number).map(v => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; }
const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
const contrasts = page => page.evaluate(() => {
  const sheet = document.querySelector('section[aria-label="Demo payment simulator"]'); const sheetBg = getComputedStyle(sheet).backgroundColor;
  const pick = (el, bg) => el ? { fg: getComputedStyle(el).color, bg: bg || getComputedStyle(el).backgroundColor, text: el.textContent.trim().slice(0, 30) } : null;
  return [pick(document.querySelector('h1'), sheetBg), pick(document.querySelector('dt'), sheetBg), pick(document.querySelector('dd span:last-child'), sheetBg), pick(document.querySelector('dd span'), sheetBg), pick(document.querySelectorAll('section > p')[0]),
    ...[...sheet.querySelectorAll('p')].filter(p => !p.closest('[role=status]') && p !== sheet.querySelector('section > p')).map(p => pick(p, sheetBg)),
    ...[...document.querySelectorAll('main > div[class*=fineBlock] p')].map(p => pick(p, getComputedStyle(document.querySelector('main')).backgroundColor)),
    pick(document.querySelector('[role=status] p'), sheetBg), ...[...sheet.querySelectorAll('button')].map(b => pick(b, b.matches('[class*=tertiary]') ? sheetBg : null))].filter(Boolean);
});

(async () => {
  await start();
  browser = await chromium.launch({ executablePath: process.env.CHROME_PATH, headless: true });
  const widths = (process.env.QA_WIDTHS || '320,390,1280').split(',').map(Number), schemes = (process.env.QA_SCHEMES || 'light,dark').split(',');
  const run = async (name, opts, fn) => {
    if (process.env.QA_CASE && !new RegExp(process.env.QA_CASE).test(name)) return;
    const f = await fixture(opts); const before = violations.length;
    try { await fn(f); assert.deepEqual(f.errors, []); assert.equal(violations.length, before, violations.slice(before).join('\n')); results.push({ name, ok: true }); console.log('PASS', name); }
    catch (e) { results.push({ name, ok: false, error: e.stack || String(e) }); console.log('FAIL', name, '\n', e.stack || e); try { await f.page.screenshot({ path: path.join(out, `FAIL-${name.replace(/\W+/g, '_')}.png`), fullPage: true }); } catch {} }
    finally { await f.context.close(); }
  };
  try {
    for (const width of widths) for (const scheme of schemes) {
      const tag = `${width} ${scheme}`;
      await run(`${tag} loading→waiting: no amount before load, no layout jump, geometry, contrast, short-viewport scroll`, { width, scheme, inspect: [{ status: 'waiting', delay: 900 }, { status: 'waiting' }], resolve: { status: 'paid' } }, async f => {
        const p = f.page; await p.goto(`${base}/pay#token=${token}`); await p.locator('[data-amount-placeholder]').waitFor();
        await p.waitForTimeout(400); // sheet entrance finished
        const loading = await geometry(p); const loadingText = await p.locator('section[aria-label="Demo payment simulator"]').innerText();
        assert.doesNotMatch(loadingText, /\d\s*kr|SEK|Unavailable/, 'no amount before authoritative state'); assert.equal(await p.getByRole('button', { name: /^(Successful|Failed) payment$/ }).count(), 0);
        assert.equal(await p.getByRole('heading', { level: 1 }).innerText(), 'Pay');
        await p.screenshot({ path: path.join(out, `${width}-${scheme}-loading.png`) });
        await p.getByRole('button', { name: 'Successful payment', exact: true }).waitFor(); await p.waitForTimeout(300);
        const waiting = await geometry(p);
        const amount = await p.locator('[data-amount]').innerText(); assert.match(amount.replace(/\s/g, ' '), /^(SEK 270|270 kr)$/, `amount from amountOre (${amount})`);
        for (const k of ['sheet', 'h1', 'amount', 'message', 'status', 'actions', 'logo']) for (const edge of ['top', 'bottom']) assert(Math.abs(loading[k][edge] - waiting[k][edge]) <= 1, `${k}.${edge} jumped ${loading[k][edge]}→${waiting[k][edge]}`);
        assert(waiting.docW <= waiting.vw, 'no horizontal overflow'); assert(waiting.sheet.left >= 0 && waiting.sheet.right <= waiting.vw);
        assert(waiting.logo.bottom <= waiting.sheet.top + 0.5, 'Swish mark never covered by the sheet');
        assert(waiting.logo.top >= 0 && waiting.logo.height >= (width < 900 && heights[width] < 700 ? 60 : 90), `mark visible and large (${waiting.logo.height})`);
        if (width < 900) assert(waiting.sheet.width >= waiting.vw - 32, 'sheet spans the phone width'); else { assert(waiting.sheet.width <= 440); assert(Math.abs((waiting.sheet.left + waiting.sheet.right) / 2 - waiting.vw / 2) <= 1, 'centered on desktop'); }
        if (width < 900 && heights[width] >= 700) assert(waiting.sheet.top < waiting.vh * 0.36 && waiting.actions.bottom <= waiting.vh, `Pay sheet and both actions above the fold (${waiting.sheet.top}/${waiting.actions.bottom}/${waiting.vh})`);
        const btns = await p.locator('section button').evaluateAll(bs => bs.map(b => { const r = b.getBoundingClientRect(); return { name: b.textContent, h: r.height, w: r.width, top: r.top, left: r.left, right: r.right }; }));
        for (const b of btns.slice(0, 2)) { assert(b.h >= 56, `${b.name} tall`); assert(b.w >= (waiting.sheet.width - 2 * 32 - 10) / 2 - 1 && b.w < waiting.sheet.width / 2, `${b.name} half width`); }
          assert(Math.abs(btns[0].top - btns[1].top) < 1 && btns[0].right <= btns[1].left, 'two choices side by side');
        assert.equal(btns.length, 2, 'ordinary waiting shows no manual status check'); assert.equal(await p.locator('[data-check-again]').count(), 0);
        for (const c of await contrasts(p)) assert(ratio(c.fg, c.bg) >= 4.5, `contrast ${c.text}: ${c.fg} on ${c.bg} = ${ratio(c.fg, c.bg).toFixed(2)}`);
        const fontSizes = await p.evaluate(() => ({ h1: parseFloat(getComputedStyle(document.querySelector('h1')).fontSize), value: parseFloat(getComputedStyle(document.querySelector('[data-amount]')).fontSize), label: parseFloat(getComputedStyle(document.querySelector('dt')).fontSize) }));
        assert(fontSizes.h1 >= 38 && fontSizes.value >= 24 && fontSizes.label < fontSizes.value, JSON.stringify(fontSizes));
        if (waiting.docH > waiting.vh) { const last = p.locator('main > div[class*=fineBlock] summary').last(); await last.scrollIntoViewIfNeeded(); assert(await last.isVisible()); }
        await p.screenshot({ path: path.join(out, `${width}-${scheme}-waiting.png`) }); await p.screenshot({ path: path.join(out, `${width}-${scheme}-waiting-full.png`), fullPage: true });
        assert.equal(f.counts.resolves.length, 0);
        console.log('GEOM', tag, JSON.stringify({ sheet: waiting.sheet, logo: waiting.logo, docH: waiting.docH, vh: waiting.vh, fontSizes }));
      });
    }
    const W = widths.includes(390) ? 390 : widths[0];
    for (const width of widths) for (const scheme of schemes) await run(`${width} ${scheme} BankID simulator: separate step, cancel and double-click`, { width, scheme, inspect: [{ status: 'waiting' }, { status: 'failed', scenario: 'error' }], resolve: { status: 'failed', delay: 400 } }, async f => {
      const p = f.page; await p.goto(`${base}/pay#token=${token}`);
      await p.getByRole('button', { name: 'Successful payment', exact: true }).click();
      await p.getByRole('heading', { name: 'BankID simulator', exact: true }).waitFor();
      assert.equal(await p.locator('main').getAttribute('data-phase'), 'bankid-simulator');
      assert.match(await p.locator('main').innerText(), /Demo only · No identity check/);
      assert.match(await p.locator('main').innerText(), /Selected:\s+Successful payment/);
      assert.equal(await p.locator('input, form, img, a[href*="bankid"]').count(), 0);
      assert.equal(await p.evaluate(() => document.activeElement.id), 'bankid-simulator-title');
      assert.equal(f.counts.resolves.length, 0);
      assert(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      await p.waitForTimeout(250); // capture the settled interstitial, not its entrance opacity
      for (const c of await p.evaluate(() => {
        const bgOf = el => { for (let n = el; n; n = n.parentElement) { const b = getComputedStyle(n).backgroundColor; if (b !== 'rgba(0, 0, 0, 0)') return b; } return 'rgb(255, 255, 255)'; };
        return [...document.querySelectorAll('main p, main h1, main button')].map(el => ({ fg: getComputedStyle(el).color, bg: bgOf(el), text: el.textContent }));
      })) assert(ratio(c.fg, c.bg) >= 4.5, `simulator contrast ${c.text}: ${ratio(c.fg, c.bg)}`);
      await p.screenshot({ path: path.join(out, `${width}-${scheme}-bankid-simulator.png`), fullPage: true });
      await p.getByRole('button', { name: 'Cancel and return', exact: true }).click();
      await p.getByRole('button', { name: 'Successful payment', exact: true }).waitFor();
      assert.equal(f.counts.resolves.length, 0);
      await p.waitForTimeout(30); assert.equal(await p.evaluate(() => document.activeElement.textContent), 'Successful payment');
      await p.getByRole('button', { name: 'Failed payment', exact: true }).click();
      assert.match(await p.locator('main').innerText(), /Selected:\s+Failed payment/);
      // Dispatch both events in one task: a detached/stale CTA cannot send a second resolve.
      await p.getByRole('button', { name: 'Simulate verification', exact: true }).evaluate(el => { el.click(); el.click(); });
      await p.getByRole('heading', { name: 'Payment failed', exact: true }).waitFor();
      assert.deepEqual(f.counts.resolves, ['error']); assert.equal(await p.locator('[data-bankid-simulator]').count(), 0);
      assert.equal(await p.evaluate(() => localStorage.length + sessionStorage.length), 0);
    });
    await run('BankID simulator reload and browser back discard unsubmitted choice', { width: W, inspect: [{ status: 'waiting' }] }, async f => {
      const p = f.page; await p.goto(`${base}/pay#token=${token}`); await p.getByRole('button', { name: 'Successful payment', exact: true }).click();
      await p.getByRole('heading', { name: 'BankID simulator', exact: true }).waitFor(); await p.reload();
      await p.getByRole('button', { name: 'Successful payment', exact: true }).waitFor(); assert.equal(f.counts.resolves.length, 0);
      // A same-document browser history traversal drops only the ephemeral demo selection.
      await p.evaluate(() => history.pushState({ ...history.state, fixture: true }, '', location.href));
      await p.getByRole('button', { name: 'Failed payment', exact: true }).click(); await p.goBack();
      await p.getByRole('button', { name: 'Successful payment', exact: true }).waitFor(); await p.goForward();
      assert.equal(await p.locator('[data-bankid-simulator]').count(), 0); assert.equal(f.counts.resolves.length, 0);
      await p.getByRole('button', { name: 'Successful payment', exact: true }).click();
      await p.evaluate(() => { location.hash = 'token=invalid'; }); await p.locator('main [role=alert]').waitFor();
      assert.equal(await p.getByRole('button', { name: 'Simulate verification', exact: true }).count(), 0); assert.equal(f.counts.resolves.length, 0);
    });
    await run('BankID simulator fresh waiting polls preserve local choice; expiry removes CTA', { width: W, inspect: [{ status: 'waiting' }, { status: 'waiting' }, { status: 'expired' }] }, async f => {
      const p = f.page; await p.goto(`${base}/pay#token=${token}`); await p.getByRole('button', { name: 'Successful payment', exact: true }).click();
      await p.getByRole('heading', { name: 'BankID simulator', exact: true }).waitFor();
      await p.waitForTimeout(4300); assert(await p.getByRole('button', { name: 'Simulate verification', exact: true }).isVisible());
      await p.getByRole('heading', { name: 'Demo link expired', exact: true }).waitFor();
      assert.equal(await p.locator('[data-bankid-simulator]').count(), 0); assert.equal(f.counts.resolves.length, 0);
    });
    await run('BankID simulator reduced motion has no animation', { width: W, motion: 'reduce', inspect: [{ status: 'waiting' }] }, async f => {
      const p = f.page; await p.goto(`${base}/pay#token=${token}`); await p.getByRole('button', { name: 'Successful payment', exact: true }).click();
      await p.getByRole('heading', { name: 'BankID simulator', exact: true }).waitFor(); assert.equal(await p.evaluate(() => document.getAnimations().length), 0);
      await p.getByRole('button', { name: 'Cancel and return', exact: true }).click(); assert.equal(f.counts.resolves.length, 0);
    });
    // Simulated identity failure: local dialog only. No resolve, no extra writes; payment outcome choice kept on Try again.
    const failWidths = widths.filter(w => w === 390 || w === 1280);
    for (const width of failWidths) for (const scheme of schemes) await run(`${width} ${scheme} BankID simulator fail: dialog, Try again keeps choice, Cancel returns, no writes`, { width, scheme, inspect: [{ status: 'waiting' }] }, async f => {
      const p = f.page; await p.goto(`${base}/pay#token=${token}`);
      await p.getByRole('button', { name: 'Successful payment', exact: true }).click();
      await p.getByRole('heading', { name: 'BankID simulator', exact: true }).waitFor();
      const posts = []; p.on('request', r => { if (r.method() !== 'GET') posts.push(new URL(r.url()).pathname); });
      const inspectsBefore = f.counts.inspects;
      await p.getByRole('button', { name: 'Fail verification', exact: true }).click();
      const dialog = p.getByRole('alertdialog', { name: 'Something went wrong' }); await dialog.waitFor();
      assert.match(await dialog.innerText(), /Simulated verification failed\. Nothing was paid\./);
      assert.equal(await p.evaluate(() => document.activeElement.textContent), 'Try again', 'focus moves into the dialog');
      assert.equal(await p.evaluate(() => document.querySelector('[data-bankid-failure]').matches(':modal')), true, 'modal: background inert');
      if (scheme === 'light') { const frames = await p.evaluate(() => document.getAnimations().map(a => a.animationName)); assert(frames.some(n => /failure-in/.test(n)), `animated entrance ${frames}`); }
      await p.waitForTimeout(260);
      const box = await dialog.boundingBox(); const vp = p.viewportSize();
      assert(box.x >= 0 && box.y >= 0 && box.x + box.width <= vp.width && box.y + box.height <= vp.height && box.width <= 340, `compact and inside viewport ${JSON.stringify(box)}`);
      for (const c of await p.evaluate(() => {
        const bgOf = el => { for (let n = el; n; n = n.parentElement) { const b = getComputedStyle(n).backgroundColor; if (b !== 'rgba(0, 0, 0, 0)') return b; } return 'rgb(255, 255, 255)'; };
        return [...document.querySelectorAll('dialog h2, dialog p, dialog button')].map(el => ({ fg: getComputedStyle(el).color, bg: bgOf(el), text: el.textContent }));
      })) assert(ratio(c.fg, c.bg) >= 4.5, `dialog contrast ${c.text}: ${ratio(c.fg, c.bg)}`);
      await p.screenshot({ path: path.join(out, `${width}-${scheme}-bankid-fail-dialog.png`) });
      // Try again (double click in one task): back to the identity step, outcome preserved, no submit.
      await p.getByRole('button', { name: 'Try again', exact: true }).evaluate(el => { el.click(); el.click(); });
      await dialog.waitFor({ state: 'hidden' }); assert.match(await p.locator('main').innerText(), /Selected:\s+Successful payment/);
      await p.waitForTimeout(50); assert.equal(await p.evaluate(() => document.activeElement.textContent), 'Simulate verification');
      // Fail again, then Cancel (double click): original phone choice screen, focus on the chosen outcome.
      await p.getByRole('button', { name: 'Fail verification', exact: true }).click(); await dialog.waitFor();
      await p.getByRole('button', { name: 'Cancel', exact: true }).evaluate(el => { el.click(); el.click(); });
      await p.getByRole('button', { name: 'Successful payment', exact: true }).waitFor(); await p.waitForTimeout(50);
      assert.equal(await p.locator('[data-bankid-simulator], [data-bankid-failure]').count(), 0);
      assert.equal(await p.evaluate(() => document.activeElement.textContent), 'Successful payment');
      assert(await p.getByRole('button', { name: 'Failed payment', exact: true }).isEnabled(), 'unsubmitted choice discarded: both choices open');
      assert.deepEqual(f.counts.resolves, []); assert.deepEqual(posts.filter(x => !x.endsWith('/inspect')), [], 'no write on fail/retry/cancel');
      assert(f.counts.inspects - inspectsBefore <= 1, 'only ordinary polling reads');
      await p.screenshot({ path: path.join(out, `${width}-${scheme}-bankid-fail-cancelled.png`) });
    });
    await run('BankID simulator fail → Try again → Simulate verification resolves the selected failed payment exactly once', { width: W, inspect: [{ status: 'waiting' }, { status: 'failed', scenario: 'error' }], resolve: { status: 'failed', delay: 300 } }, async f => {
      const p = f.page; await p.goto(`${base}/pay#token=${token}`); await p.getByRole('button', { name: 'Failed payment', exact: true }).click();
      await p.getByRole('button', { name: 'Fail verification', exact: true }).click(); await p.getByRole('alertdialog', { name: 'Something went wrong' }).waitFor();
      await p.getByRole('button', { name: 'Try again', exact: true }).click(); assert.equal(f.counts.resolves.length, 0);
      assert.match(await p.locator('main').innerText(), /Selected:\s+Failed payment/);
      await p.getByRole('button', { name: 'Simulate verification', exact: true }).evaluate(el => { el.click(); el.click(); });
      await p.getByRole('heading', { name: 'Payment failed', exact: true }).waitFor(); assert.deepEqual(f.counts.resolves, ['error'], 'payment failure only after explicit verification');
      await p.waitForTimeout(500); assert.deepEqual(f.counts.resolves, ['error']);
    });
    await run('BankID simulator fail dialog: Escape cancels; reload does not auto-submit', { width: W, inspect: [{ status: 'waiting' }] }, async f => {
      const p = f.page; await p.goto(`${base}/pay#token=${token}`); await p.getByRole('button', { name: 'Successful payment', exact: true }).click();
      await p.getByRole('button', { name: 'Fail verification', exact: true }).click(); await p.getByRole('alertdialog').waitFor();
      await p.keyboard.press('Escape'); await p.getByRole('button', { name: 'Successful payment', exact: true }).waitFor();
      assert.equal(await p.locator('[data-bankid-simulator]').count(), 0);
      await p.getByRole('button', { name: 'Successful payment', exact: true }).click(); await p.getByRole('button', { name: 'Fail verification', exact: true }).click(); await p.getByRole('alertdialog').waitFor();
      await p.reload(); await p.getByRole('button', { name: 'Successful payment', exact: true }).waitFor(); await p.waitForTimeout(300);
      assert.equal(await p.locator('[data-bankid-simulator], [data-bankid-failure]').count(), 0); assert.equal(f.counts.resolves.length, 0);
      await p.getByRole('button', { name: 'Successful payment', exact: true }).click(); await p.getByRole('button', { name: 'Fail verification', exact: true }).click(); await p.getByRole('alertdialog').waitFor();
      await p.goBack().catch(() => {}); await p.waitForTimeout(300); assert.equal(f.counts.resolves.length, 0);
    });
    await run('BankID simulator fail dialog unmounts on server expiry', { width: W, inspect: [{ status: 'waiting' }, { status: 'expired' }] }, async f => {
      const p = f.page; await p.goto(`${base}/pay#token=${token}`); await p.getByRole('button', { name: 'Successful payment', exact: true }).click();
      await p.getByRole('button', { name: 'Fail verification', exact: true }).click(); await p.getByRole('alertdialog').waitFor();
      await p.getByRole('heading', { name: 'Demo link expired', exact: true }).waitFor({ timeout: 8000 });
      assert.equal(await p.locator('[data-bankid-simulator], [data-bankid-failure], dialog[open]').count(), 0); assert.equal(f.counts.resolves.length, 0);
      assert.equal(await p.getByRole('button').count(), 0);
    });
    for (const scheme of schemes) await run(`${W} ${scheme} BankID simulator fail dialog reduced motion: no animation`, { width: W, scheme, motion: 'reduce', inspect: [{ status: 'waiting' }] }, async f => {
      const p = f.page; await p.goto(`${base}/pay#token=${token}`); await p.getByRole('button', { name: 'Successful payment', exact: true }).click();
      await p.getByRole('button', { name: 'Fail verification', exact: true }).click(); await p.getByRole('alertdialog').waitFor();
      assert.equal(await p.evaluate(() => document.getAnimations().length), 0);
      await p.screenshot({ path: path.join(out, `${W}-${scheme}-bankid-fail-reduced.png`) });
      await p.getByRole('button', { name: 'Cancel', exact: true }).click(); assert.equal(f.counts.resolves.length, 0);
    });
    await run('BankID simulator late pre-submit poll cannot overwrite provider processing', { width: W, inspect: [{ status: 'waiting' }, { status: 'waiting', delay: 1100 }, { status: 'processing', scenario: 'success', delay: 1400 }, { status: 'paid', scenario: 'success' }], resolve: { status: 'processing', delay: 100 } }, async f => {
      const p = f.page; await p.goto(`${base}/pay#token=${token}`); await p.getByRole('button', { name: 'Successful payment', exact: true }).click();
      await p.getByRole('heading', { name: 'BankID simulator', exact: true }).waitFor();
      await p.waitForTimeout(4200); assert.equal(f.counts.inspects, 2, 'a pre-write waiting poll is in flight');
      await p.getByRole('button', { name: 'Simulate verification', exact: true }).click();
      await p.getByRole('heading', { name: 'Verifying test payment…', exact: true }).waitFor();
      await p.waitForTimeout(1100); assert.equal(await p.locator('main').getAttribute('data-phase'), 'processing', 'late waiting poll ignored');
      assert.equal(await p.locator('[data-bankid-simulator], [data-test-outcomes]').count(), 0);
      assert.equal(await p.getByRole('button', { name: /Check/ }).count(), 0, 'ordinary processing polls by itself');
      await p.getByRole('heading', { name: 'Test payment verified', exact: true }).waitFor(); assert.deepEqual(f.counts.resolves, ['success']);
    });
    await run('motion: sheet slides in; amount fades; reduced motion is immediate', { width: W, inspect: [{ status: 'waiting', delay: 300 }] }, async f => {
      const p = f.page; await p.goto(`${base}/pay#token=${token}`);
      const frames = await p.evaluate(async () => { const s = document.querySelector('section[aria-label="Demo payment simulator"]'); const out = [], t0 = performance.now(); while (performance.now() - t0 < 420) { out.push({ o: +getComputedStyle(s).opacity, ty: new DOMMatrix(getComputedStyle(s).transform).m42 }); await new Promise(requestAnimationFrame); } return out; });
      assert(frames.some(x => x.ty > 1 && x.ty < 23), 'intermediate slide frame'); assert(frames.at(-1).ty === 0 && frames.at(-1).o === 1);
      await p.locator('[data-amount]').waitFor(); assert.match(await p.locator('[data-amount]').evaluate(el => getComputedStyle(el).animationName), /pp-fade-in/);
      await p.emulateMedia({ reducedMotion: 'reduce' });
      const names = await p.evaluate(() => ['section[aria-label="Demo payment simulator"]', '[data-amount]', '[role=status] p'].map(s => getComputedStyle(document.querySelector(s)).animationName));
      assert.deepEqual(names, ['none', 'none', 'none']);
    });
    await run('reduced motion from first paint: no animation, skeleton still', { width: W, motion: 'reduce', inspect: [{ status: 'waiting', delay: 600 }] }, async f => {
      const p = f.page; await p.goto(`${base}/pay#token=${token}`); await p.locator('[data-amount-placeholder]').waitFor();
      assert.equal(await p.evaluate(() => document.getAnimations().length), 0); assert.equal(await p.locator('section[aria-label="Demo payment simulator"]').evaluate(el => getComputedStyle(el).opacity), '1');
    });
    await run('success: exactly one resolve, verified heading, actions removed', { width: W, inspect: [{ status: 'waiting' }, { status: 'paid', scenario: 'success' }], resolve: { status: 'paid', delay: 300 } }, async f => {
      const p = f.page; await p.goto(`${base}/pay#token=${token}`); const ok = p.getByRole('button', { name: 'Successful payment', exact: true }); await ok.click();
      assert.equal(f.counts.resolves.length, 0); await p.getByRole('button', { name: 'Simulate verification', exact: true }).click();
      await p.getByRole('button', { name: 'Checking…' }).waitFor(); assert(await p.getByRole('button', { name: 'Failed payment', exact: true }).isDisabled());
      await p.getByRole('heading', { name: 'Test payment verified', exact: true }).waitFor(); assert.deepEqual(f.counts.resolves, ['success']);
      assert.equal(await p.getByRole('button', { name: /^(Successful|Failed) payment$|Check/ }).count(), 0); assert.match(await p.locator('[data-amount]').innerText(), /270/);
      await p.screenshot({ path: path.join(out, `${W}-paid.png`) });
    });
    await run('failure: one error resolve → unsuccessful heading', { width: W, inspect: [{ status: 'waiting' }, { status: 'failed', scenario: 'error' }], resolve: { status: 'failed' } }, async f => {
      const p = f.page; await p.goto(`${base}/pay#token=${token}`); await p.getByRole('button', { name: 'Failed payment', exact: true }).click();
      assert.equal(f.counts.resolves.length, 0); await p.getByRole('button', { name: 'Simulate verification', exact: true }).click();
      await p.getByRole('heading', { name: 'Payment failed', exact: true }).waitFor(); assert.deepEqual(f.counts.resolves, ['error']);
      await p.screenshot({ path: path.join(out, `${W}-failed.png`) });
    });
    await run('recovery: network failure keeps one choice, alert + Check again → unknown → paid, no second payment', { width: W, inspect: [{ status: 'waiting' }, { status: 'unknown', scenario: 'success' }, { status: 'paid', scenario: 'success' }], resolve: { abort: true } }, async f => {
      const p = f.page; await p.goto(`${base}/pay#token=${token}`); await p.getByRole('button', { name: 'Successful payment', exact: true }).click();
      await p.getByRole('button', { name: 'Simulate verification', exact: true }).click();
      await p.getByRole('heading', { name: 'Payment outcome unknown', exact: true }).waitFor();
      assert.equal(await p.getByRole('button', { name: /^(Successful|Failed) payment$/ }).count(), 0, 'unknown shows no new payment actions');
      await p.screenshot({ path: path.join(out, `${W}-unknown.png`) });
      const check = p.getByRole('button', { name: 'Check again', exact: true }); assert(await check.isVisible() && await check.isEnabled()); const inspects = f.counts.inspects; await check.click();
      await p.getByRole('heading', { name: 'Test payment verified', exact: true }).waitFor(); assert(f.counts.inspects > inspects, 'recovery used inspect');
      await p.getByRole('heading', { name: 'Test payment verified', exact: true }).waitFor(); assert.deepEqual(f.counts.resolves, ['success'], 'never resubmitted');
    });
    await run('recovery: server error on resolve shows alert, waiting retry stays same choice only', { width: W, inspect: [{ status: 'waiting' }, { status: 'waiting', scenario: 'success', delay: 1500 }], resolve: n => n === 1 ? { fail: 503 } : { status: 'paid' } }, async f => {
      const p = f.page; await p.goto(`${base}/pay#token=${token}`); await p.getByRole('button', { name: 'Successful payment', exact: true }).click();
      await p.getByRole('button', { name: 'Simulate verification', exact: true }).click();
      await p.locator('main [role=alert]').filter({ hasText: 'Check status before retrying' }).waitFor();
      await p.getByRole('button', { name: 'Retry successful payment', exact: true }).waitFor(); assert(await p.getByRole('button', { name: 'Failed payment', exact: true }).isDisabled(), 'one choice');
      await p.screenshot({ path: path.join(out, `${W}-resolve-error.png`) });
      await p.getByRole('button', { name: 'Retry successful payment', exact: true }).click(); await p.getByRole('heading', { name: 'Test payment verified', exact: true }).waitFor();
      assert.deepEqual(f.counts.resolves, ['success', 'success'], 'idempotent same-choice retry only');
    });
    await run('inspect failure before load: alert, amount Unavailable (no fake), safe recheck loads', { width: W, inspect: [{ fail: 503 }, { status: 'waiting' }] }, async f => {
      const p = f.page; await p.goto(`${base}/pay#token=${token}`); await p.locator('main [role=alert]').waitFor(); assert.equal(await p.locator('dl > div:nth-child(2) dd').innerText(), 'Unavailable');
      await p.getByRole('button', { name: 'Check again', exact: true }).click(); await p.locator('[data-amount]').waitFor(); assert.equal(await p.locator('main [role=alert]').count(), 0);
    });
    await run('Check again: delayed inspect shows Checking status… then re-enables on error, or yields to terminal', { width: W, inspect: [{ fail: 503 }, { fail: 503, delay: 700 }, { status: 'paid', scenario: 'success', delay: 700 }] }, async f => {
      const p = f.page; await p.goto(`${base}/pay#token=${token}`); await p.locator('main [role=alert]').waitFor();
      const again = p.locator('[data-check-again]');
      await p.getByRole('button', { name: 'Check again', exact: true }).click();
      await p.getByRole('button', { name: 'Checking status…', exact: true }).waitFor(); assert(await again.isDisabled()); assert.equal(await again.getAttribute('aria-busy'), 'true');
      await p.screenshot({ path: path.join(out, `${W}-check-again-busy.png`) });
      await p.getByRole('button', { name: 'Check again', exact: true }).waitFor(); assert(await again.isEnabled(), 're-enabled after the failed read');
      const n = f.counts.inspects; await p.waitForTimeout(4500); assert.equal(f.counts.inspects, n, 'an error stops the timer; no hidden retries');
      await again.click(); await p.getByRole('button', { name: 'Checking status…', exact: true }).waitFor();
      await p.getByRole('heading', { name: 'Test payment verified', exact: true }).waitFor(); assert.equal(await again.count(), 0, 'terminal removes recovery');
      assert.deepEqual(f.counts.resolves, [], 'recovery never submits a payment');
    });
    await run('expired and invalid links keep stable copy', { width: W, inspect: [{ fail: 410 }] }, async f => {
      const p = f.page; await p.goto(`${base}/pay#token=invalid`); await p.getByText(/Link missing or invalid/).waitFor(); assert.equal(f.counts.inspects, 0);
      assert.equal(await p.getByRole('button').count(), 0); assert.equal(await p.locator('[data-amount-placeholder]').count(), 0);
      await p.screenshot({ path: path.join(out, `${W}-invalid.png`) });
      await p.goto(`${base}/pay#token=${token}`); await p.getByText(/invalid or expired/).waitFor();
      const f2 = await fixture({ width: W, inspect: [{ status: 'expired' }] }); try { await f2.page.goto(`${base}/pay#token=${token}`); await f2.page.getByRole('heading', { name: 'Demo link expired', exact: true }).waitFor(); assert.equal(await f2.page.getByRole('button').count(), 0); } finally { await f2.context.close(); }
    });
    for (const scheme of schemes) await run(`${W} ${scheme} processing: full-phone mark + dots, accessible heading, recovery kept`, { width: W, scheme, inspect: [{ status: 'processing', scenario: 'success' }, { status: 'paid', scenario: 'success' }] }, async f => {
      const p = f.page; await p.goto(`${base}/pay#token=${token}`); await p.getByRole('heading', { name: 'Verifying test payment…', exact: true }).waitFor();
      assert.equal(await p.locator('main').getAttribute('data-phase'), 'processing'); assert.equal(await p.locator('main dl').count(), 0, 'old fields replaced');
      assert.equal(await p.locator('[class*=dots] i').count(), 3); assert(await p.locator('img[data-brand-logo]').isVisible());
      assert.match(await p.locator('img[data-brand-logo]').evaluate(el => el.currentSrc), scheme === 'dark' ? /swish-primary-dark\.svg$/ : /swish-primary-light\.svg$/);
      assert.equal(await p.getByRole('button', { name: /^(Successful|Failed) payment$/ }).count(), 0); assert.equal(await p.getByRole('button').count(), 0, 'no inert or manual check while processing');
      const g = await p.evaluate(() => ({ docW: document.documentElement.scrollWidth, vw: innerWidth }));
      assert(g.docW <= g.vw); for (const c of await p.evaluate(() => [...document.querySelectorAll('main p, main h2, main button')].map(el => ({ fg: getComputedStyle(el).color, bg: getComputedStyle(el).backgroundColor !== 'rgba(0, 0, 0, 0)' ? getComputedStyle(el).backgroundColor : getComputedStyle(document.querySelector('main')).backgroundColor, text: el.textContent.slice(0, 30) })))) assert(ratio(c.fg, c.bg) >= 4.5, `contrast ${c.text} ${ratio(c.fg, c.bg).toFixed(2)}`);
      await p.waitForTimeout(400); await p.screenshot({ path: path.join(out, `${W}-${scheme}-processing.png`) });
      await p.getByRole('heading', { name: 'Test payment verified', exact: true }).waitFor(); assert.equal(f.counts.resolves.length, 0);
    });
    for (const width of widths) for (const scheme of schemes) await run(`${width} ${scheme} paid: green hero settles to curved header, receipt shows server amount only`, { width, scheme, inspect: [{ status: 'paid', scenario: 'success' }] }, async f => {
      const p = f.page; await p.goto(`${base}/pay#token=${token}`); await p.getByRole('heading', { name: 'Test payment verified', exact: true }).waitFor();
      const early = await p.locator('[class*=hero]').evaluate(el => el.getBoundingClientRect().height); assert(early >= innerHeightOf(width) * 0.9, `hero fills the phone first (${early})`);
      await p.waitForTimeout(1200);
      const g = await p.evaluate(() => { const h = document.querySelector('[class*=hero]').getBoundingClientRect(); return { hero: h.height, vh: innerHeight, docW: document.documentElement.scrollWidth, vw: innerWidth, radius: getComputedStyle(document.querySelector('[class*=hero]')).borderBottomLeftRadius }; });
      assert(g.hero < g.vh * 0.5 && g.hero >= 200, `hero settles (${g.hero})`); assert.notEqual(g.radius, '0px'); assert(g.docW <= g.vw);
      assert.equal(await p.locator('main').getAttribute('data-phase'), 'paid'); assert.match((await p.locator('[data-amount]').innerText()).replace(/\s/g, ' '), /^(SEK 270|270 kr)$/);
      const text = await p.locator('main').innerText(); assert.match(text, /Demo only · No money moves/); assert.match(text, /Dominique demo/); assert.doesNotMatch(text, /Your payment has been sent|Ifdef|Guinness|Order ID|\d{1,2} \w{3}\.? \d{4}/);
      for (const c of await p.evaluate(() => { const bgOf = el => { for (let n = el; n; n = n.parentElement) { const b = getComputedStyle(n).backgroundColor; if (b !== 'rgba(0, 0, 0, 0)') return b; const img = getComputedStyle(n).backgroundImage; if (img.includes('gradient')) return img.match(/rgb\([^)]+\)/g).at(0); } return 'rgb(255, 255, 255)'; }; return [...document.querySelectorAll('main p, main h2')].map(el => ({ fg: getComputedStyle(el).color, bg: bgOf(el), text: el.textContent.slice(0, 30) })); })) assert(ratio(c.fg, c.bg) >= 4.5, `contrast ${c.text}: ${c.fg} on ${c.bg} ${ratio(c.fg, c.bg).toFixed(2)}`);
      await p.screenshot({ path: path.join(out, `${width}-${scheme}-paid.png`) });
    });
    await run('paid with reduced motion: settled header immediately, receipt visible', { width: W, motion: 'reduce', inspect: [{ status: 'paid', scenario: 'success' }] }, async f => {
      const p = f.page; await p.goto(`${base}/pay#token=${token}`); await p.getByRole('heading', { name: 'Test payment verified', exact: true }).waitFor();
      const g = await p.evaluate(() => ({ hero: document.querySelector('[class*=hero]').getBoundingClientRect().height, vh: innerHeight, body: getComputedStyle(document.querySelector('[class*=receiptBody]')).opacity, anims: document.getAnimations().length }));
      assert(g.hero < g.vh * 0.5); assert.equal(g.body, '1'); assert.equal(g.anims, 0); assert.equal(await p.locator('[data-phone-tap-hero] [class*=sparkles], [data-phone-tap-hero] i').count(), 0, 'no idle particles');
      const h = await p.locator('[data-phone-tap-hero]').boundingBox(); await p.touchscreen.tap(h.x + h.width / 2, h.y + h.height / 3); await p.mouse.click(h.x + h.width * 0.7, h.y + 60);
      await p.waitForTimeout(150); assert.equal(await p.locator('[data-tap-burst]').count(), 0, 'reduced motion: no moving burst'); assert.equal(await p.evaluate(() => document.getAnimations().length), 0);
    });
    const tapWidths = widths.filter(w => w < 900);
    for (const width of tapWidths) for (const scheme of schemes) await run(`${width} ${scheme} paid taps: bursts only from the tapped green point, clipped, bounded, expire`, { width, scheme, inspect: [{ status: 'paid', scenario: 'success' }] }, async f => {
      const p = f.page; await p.goto(`${base}/pay#token=${token}`); await p.getByRole('heading', { name: 'Test payment verified', exact: true }).waitFor(); await p.waitForTimeout(1200);
      const hero = p.locator('[data-phone-tap-hero]'); const bursts = p.locator('[data-tap-burst]');
      assert.equal(await hero.locator('i, [class*=sparkles]').count(), 0, 'no particles before a tap'); await p.waitForTimeout(800); assert.equal(await hero.locator('i').count(), 0, 'still none while idle');
      assert.equal(await p.evaluate(() => document.getAnimations().filter(a => a.playState === 'running').length), 0, 'no idle animation running');
      const h = await hero.boundingBox(); const tx = Math.round(h.x + h.width * 0.72), ty = Math.round(h.y + h.height * 0.28);
      await p.touchscreen.tap(tx, ty); await bursts.first().waitFor({ state: 'attached' });
      assert.equal(await bursts.count(), 1);
      const origin = await bursts.first().evaluate(el => { const r = el.getBoundingClientRect(); return { x: r.left, y: r.top, dots: el.children.length, layer: getComputedStyle(el.parentElement).pointerEvents, hidden: el.parentElement.getAttribute('aria-hidden') }; });
      assert(Math.abs(origin.x - tx) <= 1 && Math.abs(origin.y - ty) <= 1, `burst at the tap point (${origin.x},${origin.y}) vs (${tx},${ty})`);
      assert(origin.dots >= 12 && origin.dots <= 24); assert.equal(origin.layer, 'none'); assert.equal(origin.hidden, 'true');
      const sample = () => bursts.first().evaluate(el => [...el.children].map(i => { const r = i.getBoundingClientRect(); return { d: Math.hypot(r.left + r.width / 2 - el.getBoundingClientRect().left, r.top + r.height / 2 - el.getBoundingClientRect().top), o: +getComputedStyle(i).opacity, c: getComputedStyle(i).backgroundColor }; }));
      await p.waitForTimeout(120); const a = await sample(); await p.screenshot({ path: path.join(out, `${width}-${scheme}-tap-early.png`) });
      await p.waitForTimeout(380); const b = await sample(); await p.screenshot({ path: path.join(out, `${width}-${scheme}-tap-mid.png`) });
      const avg = (xs, k) => xs.reduce((s, x) => s + x[k], 0) / xs.length;
      assert(avg(b, 'd') > avg(a, 'd') + 8, `dots move outward (${avg(a, 'd').toFixed(1)}→${avg(b, 'd').toFixed(1)})`); assert(avg(b, 'o') < avg(a, 'o'), 'dots fade');
      assert(a.every(x => /255, 255, 255/.test(x.c)), 'light dots');
      await p.waitForTimeout(700); assert.equal(await bursts.count(), 0, 'removed after expiry'); assert.equal(await hero.locator('i').count(), 0);
      // Outside the green region: receipt body, and the corner cut away by the rounded bottom edge.
      const body = await p.locator('[data-amount]').boundingBox(); await p.touchscreen.tap(body.x + body.width / 2, body.y + body.height / 2);
      await p.touchscreen.tap(h.x + 2, h.y + h.height - 2); await p.mouse.click(h.x + 2, h.y + h.height - 2);
      await p.waitForTimeout(100); assert.equal(await bursts.count(), 0, 'no burst outside the green region');
      // A drag is not a tap and nothing is prevented.
      await p.mouse.move(h.x + 60, h.y + 60); await p.mouse.down(); await p.mouse.move(h.x + 120, h.y + 110, { steps: 5 }); await p.mouse.up();
      await p.waitForTimeout(100); assert.equal(await bursts.count(), 0, 'drag makes no burst');
      // Mouse click works too, at its own point; status text stays readable under the layer.
      await p.mouse.click(h.x + 40, h.y + 50); assert.equal(await bursts.count(), 1);
      const m = await bursts.first().boundingBox(); assert(Math.abs(m.x - (h.x + 40)) <= 1 && Math.abs(m.y - (h.y + 50)) <= 1);
      assert(await p.getByRole('heading', { name: 'Test payment verified', exact: true }).isVisible());
      // Rapid repeat taps: bounded, then all gone.
      for (let i = 0; i < 12; i++) await p.touchscreen.tap(h.x + 30 + i * ((h.width - 60) / 12), h.y + h.height * 0.4);
      const peak = await bursts.count(); assert(peak >= 1 && peak <= 6, `bounded bursts (${peak})`);
      await p.screenshot({ path: path.join(out, `${width}-${scheme}-tap-repeat.png`) });
      const clipped = await p.evaluate(() => getComputedStyle(document.querySelector('[data-phone-tap-hero]')).overflow); assert.equal(clipped, 'hidden');
      await p.waitForTimeout(1300); assert.equal(await bursts.count(), 0, 'all bursts expire'); assert.equal(await p.evaluate(() => document.getAnimations().filter(a => a.playState === 'running').length), 0);
      assert.equal(f.counts.resolves.length, 0);
    });
    await run('failed and waiting states have no tap layer', { width: W, inspect: [{ status: 'failed', scenario: 'error' }] }, async f => {
      const p = f.page; await p.goto(`${base}/pay#token=${token}`); await p.getByRole('heading', { name: 'Payment failed', exact: true }).waitFor();
      await p.touchscreen.tap(100, 100); await p.mouse.click(120, 200); assert.equal(await p.locator('[data-tap-layer], [data-tap-burst]').count(), 0);
    });
    await run('content: demo branding, no BankID mark, no private fields, unmodified provider asset', { width: W, inspect: [{ status: 'waiting' }] }, async f => {
      const p = f.page; await p.goto(`${base}/pay#token=${token}`); await p.locator('[data-amount]').waitFor(); const text = await p.locator('main').innerText();
      assert.match(text, /Demo only · No money moves/); assert.match(text, /Recipient\s+Dominique demo/); assert.match(text, /Message\s+Demo rental payment/);
      assert.doesNotMatch(text, /Official Merchant|SJ AB|Betala|Avbryt|63 kr|Trevlig/); assert.equal(await p.locator('img[src*=bankid i], svg[aria-label*=BankID i]').count(), 0);
      const src = await p.locator('img[data-brand-logo]').evaluate(el => el.currentSrc); assert.match(src, /\/integrations\/swish-primary-light\.svg$/);
      const served = Buffer.from(await (await fetch(src)).arrayBuffer()); assert.equal(served.length, fs.statSync(path.join(root, 'apps/web/public/integrations/swish-primary-light.svg')).size);
      assert.equal(await p.locator('img[data-brand-logo]').evaluate(el => el.complete && el.naturalWidth > 0), true);
    });
  } finally { await browser?.close(); preview?.kill(); api.close(); }
  const failed = results.filter(r => !r.ok);
  console.log(`phone-pay-sheet: ${results.length - failed.length}/${results.length} passed; violations=${violations.length}; screenshots=${out}`);
  if (failed.length || violations.length) { console.log(violations.join('\n')); process.exit(1); }
})().catch(e => { console.error(e); preview?.kill(); process.exit(1); });
