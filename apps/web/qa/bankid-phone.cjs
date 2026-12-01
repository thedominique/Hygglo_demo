/* Offline BankID TEST phone protocol QA. No API/provider writes: browser POSTs are fixture-only.
 * Build apps/web first with next build --webpack. Uses its own loopback fail-closed API.
 * PLAYWRIGHT_MODULE=/path/to/playwright-core CHROME_PATH=/path/to/chrome node apps/web/qa/bankid-phone.cjs
 */
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright-core');
const root = path.resolve(__dirname, '../../..');
const base = `http://127.0.0.1:${process.env.QA_PORT || 5001}`;
const out = path.resolve(process.env.QA_OUTPUT || path.join(root, 'test-results/bankid-phone'));
fs.mkdirSync(out, { recursive: true });
const token = 'a'.repeat(64), nonce = 'b'.repeat(64), binding = 'c'.repeat(64);
const appUrl = 'https://app.bankid.com/?autostarttoken=fixture-test-only';
const violations = [], results = [];
let browser, preview, logs = '';
const api = http.createServer((req, res) => { violations.push(`server ${req.method} ${req.url}`); res.writeHead(503, { 'Content-Type': 'application/json' }); res.end('{"error":{"code":"fixture","message":"No live API"}}'); });
async function start() {
  await new Promise(r => api.listen(Number(process.env.QA_API_PORT || 5002), '127.0.0.1', r));
  preview = spawn(process.execPath, [path.join(root, 'node_modules/next/dist/bin/next'), 'start', '--hostname', '127.0.0.1', '--port', new URL(base).port], { cwd: path.join(root, 'apps/web'), env: { ...process.env, API_BASE_URL: `http://127.0.0.1:${api.address().port}`, NEXT_TELEMETRY_DISABLED: '1' } });
  preview.stdout.on('data', b => logs += b); preview.stderr.on('data', b => logs += b);
  for (let i = 0; i < 150; i++) { if (preview.exitCode !== null) throw new Error(logs); try { if ((await fetch(base + '/pay')).ok) return; } catch {} await new Promise(r => setTimeout(r, 100)); }
  throw new Error('Preview failed: ' + logs);
}
async function fixture({ scheme = 'light', identityStatus = 'required', hint = null, paymentStatus = 'waiting', legacy = false, bindingRequired = false, abortStart = false } = {}) {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, colorScheme: scheme });
  const page = await context.newPage(), errors = [];
  const control = { identityStatus, hint, paymentStatus, scenario: null, complete: false };
  const calls = [], fonts = [];
  const payload = () => ({ amountOre: 27000, expiresAt: new Date(Date.now() + 600000).toISOString(), status: control.paymentStatus, scenario: control.scenario, ...(!legacy ? { identity: { mode: 'bankid-test', status: control.identityStatus, hint: control.hint, expiresAt: new Date(Date.now() + 600000).toISOString() } } : {}) });
  page.on('pageerror', e => errors.push(String(e)));
  page.on('response', r => { if (/fonts\.(googleapis|gstatic)\.com/.test(r.url()) && r.ok()) fonts.push(r.url()); });
  await page.route('**/*', async route => {
    const request = route.request(), url = new URL(request.url());
    if (url.pathname.startsWith('/api/market/booking-payment-challenges/') && request.method() === 'POST') {
      const action = url.pathname.split('/booking-payment-challenges/')[1], body = request.postDataJSON();
      assert.equal(url.search, '');
      const credential = body.token ? 'token' : 'returnNonce';
      assert.deepEqual(Object.keys(body).sort(), [credential, ...(action === 'resolve' ? ['scenario'] : [])].sort());
      assert.equal(body[credential], credential === 'token' ? token : nonce);
      calls.push({ action, credential, scenario: body.scenario });
      const headers = await request.allHeaders();
      const hasBinding = (headers.cookie || '').includes(`__Host-demo_bankid=${binding}`);
      const reply = (data, status = 200, extra = {}) => route.fulfill({ status, contentType: 'application/json', headers: extra, body: JSON.stringify(data) });
      if ((credential === 'returnNonce' || bindingRequired) && !hasBinding) return reply({ error: { code: 'bankid_binding_required', message: 'private fixture detail must not echo' } }, 403);
      if (action === 'bankid/start') {
        assert.equal(credential, 'token'); assert.equal(calls.filter(c => c.action === action).length, 1, 'never creates a second auth');
        control.identityStatus = 'pending'; control.hint = 'open_app';
        if (abortStart) return route.abort('failed');
        return reply({ ...payload(), autoStartUrl: appUrl }, 200, { 'Set-Cookie': `__Host-demo_bankid=${binding}; Secure; HttpOnly; SameSite=Lax; Path=/; Max-Age=600` });
      }
      if (action === 'bankid/collect') {
        assert.equal(control.paymentStatus, 'waiting', 'collect must stop once MSS choice is submitted');
        if (control.complete) { control.identityStatus = 'verified'; control.hint = null; }
        return reply(payload());
      }
      if (action === 'bankid/cancel') { control.identityStatus = 'cancelled'; control.hint = null; return reply(payload()); }
      if (action === 'resolve') {
        assert(legacy || control.identityStatus === 'verified', 'cannot submit MSS before real server proof');
        control.scenario = body.scenario; control.paymentStatus = body.scenario === 'success' ? 'processing' : 'failed'; return reply(payload());
      }
      assert.equal(action, 'inspect');
      if (control.paymentStatus === 'processing') control.paymentStatus = 'paid';
      return reply(payload());
    }
    if (url.origin === 'https://app.bankid.com') {
      assert.equal(url.href, appUrl); assert.equal(url.searchParams.has('token'), false); assert.equal(url.searchParams.has('returnNonce'), false);
      return route.fulfill({ status: 200, contentType: 'text/html', body: '<title>BankID app fixture</title><p>Offline app handoff fixture, not identity proof.</p>' });
    }
    if (request.method() === 'GET' && /^https:\/\/fonts\.(googleapis|gstatic)\.com$/.test(url.origin)) return route.continue();
    if (request.method() !== 'GET' || url.origin !== base) { violations.push(`unexpected browser ${request.method()} ${url.origin}${url.pathname}`); return route.abort('blockedbyclient'); }
    return route.continue();
  });
  return { context, page, calls, errors, control, fonts };
}
async function screenshot(f, name) { await f.page.screenshot({ path: path.join(out, `${name}.png`), fullPage: true }); }
async function noChoices(f) { assert.equal(await f.page.getByRole('button', { name: /^(Successful|Failed) payment$/ }).count(), 0); assert.equal(f.calls.filter(c => c.action === 'resolve').length, 0); }
(async () => {
  await start(); browser = await chromium.launch({ executablePath: process.env.CHROME_PATH, headless: true });
  const run = async (name, options, check) => {
    const f = await fixture(options), before = violations.length;
    try { await check(f); assert.deepEqual(f.errors, []); assert.equal(violations.length, before); results.push({ name, ok: true, fonts: f.fonts.length }); console.log('PASS', name, 'fontResponses=' + f.fonts.length); }
    catch (error) { results.push({ name, ok: false, error: error.stack || String(error) }); console.error('FAIL', name, error); await screenshot(f, 'FAIL-' + name.replace(/\W+/g, '-')).catch(() => {}); }
    finally { await f.context.close(); }
  };
  try {
    for (const scheme of ['light', 'dark']) await run(`start-appreturn-explicit-MSS-${scheme}`, { scheme }, async f => {
      const p = f.page; await p.goto(`${base}/pay#token=${token}`); await p.getByRole('button', { name: 'Start BankID TEST verification', exact: true }).waitFor(); await noChoices(f);
      assert.equal(await p.locator('input[type=password], input[name*=pin i]').count(), 0);
      await screenshot(f, `${scheme}-identity-required`);
      await p.getByRole('button', { name: 'Start BankID TEST verification', exact: true }).click();
      const launch = p.getByRole('link', { name: 'Open BankID test app', exact: true }); await launch.waitFor(); await noChoices(f);
      assert.equal(await launch.getAttribute('href'), appUrl);
      const cookies = await f.context.cookies(); const cookie = cookies.find(c => c.name === '__Host-demo_bankid'); assert(cookie && cookie.httpOnly && cookie.secure && cookie.sameSite === 'Lax'); assert.equal(await p.evaluate(() => document.cookie.includes('__Host-demo_bankid')), false);
      await screenshot(f, `${scheme}-identity-pending`);
      await launch.click(); await p.waitForURL(appUrl); f.control.complete = true;
      await p.goto(`${base}/pay#bankidNonce=${nonce}`); await p.getByRole('heading', { name: 'BankID TEST identity verified', exact: true }).waitFor();
      assert.equal(await p.locator('main').getAttribute('data-phase'), 'sheet', 'identity is not payment');
      assert.equal(await p.getByRole('heading', { name: 'Test payment verified', exact: true }).count(), 0); assert.equal(f.calls.filter(c => c.action === 'resolve').length, 0);
      await screenshot(f, `${scheme}-identity-verified-unpaid`);
      await p.getByRole('button', { name: 'Successful payment', exact: true }).click();
      await p.getByRole('heading', { name: 'Test payment verified', exact: true }).waitFor();
      assert.deepEqual(f.calls.filter(c => c.action === 'resolve').map(c => [c.credential, c.scenario]), [['returnNonce', 'success']]);
      const resolved = f.calls.findIndex(c => c.action === 'resolve'); assert(f.calls.slice(resolved + 1).every(c => c.action === 'inspect'));
      await p.waitForTimeout(1200); await screenshot(f, `${scheme}-MSS-paid`);
      await p.reload(); await p.getByRole('heading', { name: 'Test payment verified', exact: true }).waitFor(); assert.equal(f.calls.at(-1).action, 'inspect', 'reopened paid nonce uses inspect');
      assert.equal(await p.evaluate(() => localStorage.length), 0); assert.equal(await p.evaluate(() => sessionStorage.length), 0);
    });
    await run('unknown-identity-no-proof-no-second-start', { identityStatus: 'unknown', hint: 'retry_status' }, async f => {
      await f.page.goto(`${base}/pay#token=${token}`); await f.page.getByRole('heading', { name: 'BankID TEST outcome unknown', exact: true }).waitFor(); await noChoices(f);
      assert.equal(await f.page.getByRole('button', { name: 'Start BankID TEST verification', exact: true }).count(), 0); const n = f.calls.length; const check = f.page.getByRole('button', { name: 'Check again', exact: true }); assert(await check.isEnabled()); await check.click();
      await f.page.waitForFunction(k => document.querySelector('[data-check-again]') && !document.querySelector('[data-check-again]').disabled, null);
      await f.page.waitForTimeout(150); assert(f.calls.length > n); assert(f.calls.slice(n).every(c => c.action === 'bankid/collect'), 'recovery reads via collect only: ' + JSON.stringify(f.calls.slice(n)));
      await noChoices(f); await screenshot(f, 'identity-unknown');
    });
    await run('unknown-identity-without-hint-still-offers-check-again', { identityStatus: 'unknown' }, async f => {
      await f.page.goto(`${base}/pay#token=${token}`); await f.page.getByRole('heading', { name: 'BankID TEST outcome unknown', exact: true }).waitFor(); await noChoices(f);
      const n = f.calls.length; await f.page.getByRole('button', { name: 'Check again', exact: true }).click(); await f.page.waitForTimeout(300);
      assert(f.calls.slice(n).length >= 1 && f.calls.slice(n).every(c => c.action === 'bankid/collect')); assert.equal(f.calls.filter(c => ['resolve', 'bankid/start'].includes(c.action)).length, 0);
    });
    for (const hint of ['identity_mismatch', 'device_mismatch']) await run(hint, { identityStatus: 'failed', hint }, async f => {
      await f.page.goto(`${base}/pay#token=${token}`); await f.page.getByRole('heading', { name: 'BankID TEST verification failed', exact: true }).waitFor(); await noChoices(f); await screenshot(f, hint);
    });
    await run('new-browser-nonce-without-cookie-fails-closed', {}, async f => {
      await f.page.goto(`${base}/pay#bankidNonce=${nonce}`); await f.page.getByRole('alert').filter({ hasText: 'Return to the original checkout tab' }).waitFor(); await noChoices(f);
      assert.equal(f.calls[0].action, 'inspect'); assert.equal(await f.page.getByRole('link', { name: 'Open BankID test app', exact: true }).count(), 0); await screenshot(f, 'return-without-binding');
    });
    await run('lost-start-response-does-not-restart-order', { abortStart: true }, async f => {
      await f.page.goto(`${base}/pay#token=${token}`); await f.page.getByRole('button', { name: 'Start BankID TEST verification', exact: true }).click();
      await f.page.getByText("Open the app from the tab that started checkout, or check status there. Don't start again.", { exact: true }).waitFor(); await noChoices(f); assert.equal(f.calls.filter(c => c.action === 'bankid/start').length, 1);
      assert.equal(await f.page.getByRole('link', { name: 'Open BankID test app', exact: true }).count(), 0); await screenshot(f, 'lost-start-response');
    });
    await run('cancel-identity-without-MSS', { identityStatus: 'pending', hint: 'confirm_in_app' }, async f => {
      await f.page.goto(`${base}/pay#token=${token}`); await f.page.getByRole('heading', { name: 'Continue in the BankID test app', exact: true }).waitFor();
      assert.equal(await f.page.locator('[data-check-again]').count(), 0, 'ordinary pending collection polls by itself'); await f.page.getByRole('button', { name: 'Cancel BankID TEST verification', exact: true }).click();
      await f.page.getByRole('heading', { name: 'BankID TEST verification cancelled', exact: true }).waitFor(); await noChoices(f); assert.equal(f.calls.filter(c => c.action === 'bankid/cancel').length, 1);
    });
    await run('verified-identity-explicit-failure-choice', { identityStatus: 'verified' }, async f => {
      await f.page.goto(`${base}/pay#token=${token}`); await f.page.getByRole('heading', { name: 'BankID TEST identity verified', exact: true }).waitFor();
      assert.equal(f.calls.filter(c => c.action === 'resolve').length, 0); await f.page.getByRole('button', { name: 'Failed payment', exact: true }).click();
      await f.page.getByRole('heading', { name: 'Payment failed', exact: true }).waitFor(); assert.equal(f.control.paymentStatus, 'failed'); await screenshot(f, 'identity-verified-MSS-failure');
    });
    await run('ordinary-demo-interstitial-keeps-genuine-BankID-separate', { legacy: true }, async f => {
      await f.page.goto(`${base}/pay#token=${token}`); await f.page.getByRole('button', { name: 'Successful payment', exact: true }).click();
      await f.page.getByRole('heading', { name: 'BankID simulator', exact: true }).waitFor();
      assert.equal(f.calls.filter(c => c.action === 'resolve').length, 0);
      await f.page.getByRole('button', { name: 'Simulate verification', exact: true }).click();
      await f.page.getByRole('heading', { name: 'Test payment verified', exact: true }).waitFor();
      assert(f.calls.every(c => !c.action.startsWith('bankid/'))); assert.equal(f.calls.filter(c => c.action === 'resolve').length, 1);
    });
  } finally { await browser?.close(); preview?.kill(); api.close(); }
  fs.writeFileSync(path.join(out, 'results.json'), JSON.stringify({ results, violations }, null, 2));
  const failed = results.filter(r => !r.ok); console.log(`bankid-phone: ${results.length - failed.length}/${results.length} passed; violations=${violations.length}; screenshots=${out}`);
  if (failed.length || violations.length) process.exit(1);
})().catch(e => { console.error(e); preview?.kill(); api.close(); process.exit(1); });
