/* Offline timing/protocol QA. Build this worktree first. Every payment/identity
 * request is intercepted, unexpected requests fail closed; never calls a provider.
 * QA_TIMING_MODE=baseline measures the unchanged 4s scheduler, otherwise adaptive.
 * QA_PORT=5320 QA_API_PORT=5321 PLAYWRIGHT_MODULE=... CHROME_PATH=... node ...
 */
const assert = require('node:assert/strict');
const http = require('node:http');
const path = require('node:path');
const fs = require('node:fs');
const { spawn } = require('node:child_process');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright-core');
const root = path.resolve(__dirname, '../../..');
const base = `http://127.0.0.1:${process.env.QA_PORT || 5320}`;
const mode = process.env.QA_TIMING_MODE || 'adaptive';
const out = path.resolve(process.env.QA_OUTPUT || path.join(root, 'test-results/phone-payment-timing'));
fs.mkdirSync(out, { recursive: true });
const token = 'e'.repeat(64), otherToken = 'f'.repeat(64);
const challenge = status => ({ amountOre: 27000, expiresAt: '2030-01-01T00:00:00.000Z', status, scenario: status === 'waiting' ? null : 'success' });
let preview, browser, logs = '';
const violations = [], results = [];
const api = http.createServer((req, res) => { violations.push(`server ${req.method} ${req.url}`); res.writeHead(503); res.end('{}'); });
async function start() {
  await new Promise(r => api.listen(Number(process.env.QA_API_PORT || 5321), '127.0.0.1', r));
  preview = spawn(process.execPath, [path.join(root, 'node_modules/next/dist/bin/next'), 'start', '--hostname', '127.0.0.1', '--port', new URL(base).port], { cwd: path.join(root, 'apps/web'), env: { ...process.env, API_BASE_URL: `http://127.0.0.1:${api.address().port}`, NEXT_TELEMETRY_DISABLED: '1' } });
  preview.stdout.on('data', b => logs += b); preview.stderr.on('data', b => logs += b);
  for (let i = 0; i < 150; i++) { if (preview.exitCode !== null) throw new Error(logs); try { if ((await fetch(base + '/pay')).ok) return; } catch {} await new Promise(r => setTimeout(r, 100)); }
  throw new Error(logs);
}
async function fixture(width, scheme, handler) {
  const context = await browser.newContext({ viewport: { width, height: 844 }, isMobile: width < 900, hasTouch: width < 900, colorScheme: scheme, reducedMotion: 'reduce' });
  const page = await context.newPage(); const errors = [], calls = [];
  await page.addInitScript(() => {
    new MutationObserver(() => {
      if (!window.__phonePaidObserved && document.querySelector('main[data-phase="paid"] h2')) {
        window.__phonePaidObserved = true;
        requestAnimationFrame(() => requestAnimationFrame(() => { window.__phonePaidPaintAt = performance.now(); }));
      }
    }).observe(document, { childList: true, subtree: true });
  });
  page.on('pageerror', e => errors.push(String(e)));
  await page.route('**/*', async route => {
    const req = route.request(), url = new URL(req.url());
    if (url.origin === base && url.pathname.startsWith('/api/market/booking-payment-challenges/') && req.method() === 'POST') {
      const action = url.pathname.split('booking-payment-challenges/')[1], body = JSON.parse(req.postData());
      assert.equal(body.token === token || body.token === otherToken, true);
      calls.push({ action, at: await page.evaluate(() => performance.now()), body });
      const value = await handler(action, body, calls, page);
      if (value === 'abort') return route.abort('failed');
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(value) }).catch(() => {});
    }
    if (req.method() === 'GET' && /^https:\/\/fonts\.(googleapis|gstatic)\.com$/.test(url.origin)) return route.fulfill({ status: 200, body: '' });
    if (req.method() !== 'GET' || url.origin !== base) { violations.push(`${req.method()} ${url.href}`); return route.abort('blockedbyclient'); }
    return route.continue();
  });
  return { page, context, errors, calls };
}
async function run(name, width, scheme, handler, check) {
  const f = await fixture(width, scheme, handler);
  try { const evidence = await check(f); assert.deepEqual(f.errors, []); results.push({ name, ok: true, ...evidence, calls: f.calls }); console.log('PASS', name, JSON.stringify(evidence || {})); }
  catch (e) { results.push({ name, ok: false, error: e.stack, calls: f.calls }); console.error('FAIL', name, e); }
  finally { await f.context.close(); }
}
async function choose(page) {
  await page.getByRole('button', { name: 'Successful payment', exact: true }).click();
  await page.getByRole('button', { name: 'Simulate verification', exact: true }).click();
}
(async () => {
  await start(); browser = await chromium.launch({ executablePath: process.env.CHROME_PATH, headless: true });
  try {
    for (const width of [390, 1280]) for (const scheme of ['light', 'dark']) {
      let readyAt = Infinity, resolveAt = null, responseAt = null;
      await run(`${mode} ${width} ${scheme} provider-ready to rendered paid`, width, scheme, async (action, body, calls, page) => {
        if (action === 'resolve') { resolveAt = calls.at(-1).at; return challenge('processing'); }
        assert.equal(action, 'inspect');
        if (resolveAt === null) return challenge('waiting');
        const at = await page.evaluate(() => performance.now());
        if (!Number.isFinite(readyAt)) readyAt = at + 100;
        if (at < readyAt) return challenge('processing');
        responseAt = at; return challenge('paid');
      }, async f => {
        const p = f.page; await p.goto(`${base}/pay#token=${token}`); await choose(p);
        await p.getByRole('heading', { name: 'Verifying test payment…', exact: true }).waitFor();
        assert.equal(await p.getByRole('heading', { name: 'Test payment verified', exact: true }).count(), 0, 'never claims paid before authoritative reply');
        await p.getByRole('heading', { name: 'Test payment verified', exact: true }).waitFor({ timeout: 7000 });
        await p.waitForFunction(() => typeof window.__phonePaidPaintAt === 'number');
        const renderedAt = await p.evaluate(() => window.__phonePaidPaintAt);
        const elapsed = renderedAt - readyAt;
        if (mode === 'baseline') assert(elapsed > 3500 && elapsed < 5500, `legacy staleness ${elapsed}`);
        else assert(elapsed >= 0 && elapsed < 1400, `adaptive staleness ${elapsed}`);
        assert.equal(f.calls.filter(c => c.action === 'resolve').length, 1);
        await p.screenshot({ path: path.join(out, `${mode}-${width}-${scheme}-paid.png`), fullPage: true });
        return { fixture: 'processing until 100ms after first post-resolve inspect', resolveAt, readyAt, responseAt, renderedAt, providerReadyToRenderMs: elapsed, responseToRenderMs: renderedAt - responseAt };
      });
    }
    if (mode !== 'baseline') {
      for (const terminal of ['paid', 'failed', 'expired', 'cancelled']) {
        let resolved = false;
        await run(`terminal ${terminal} resolve never re-inspects or regresses`, 390, 'light', async action => {
          if (action === 'resolve') { resolved = true; return challenge(terminal); }
          assert.equal(action, 'inspect'); return challenge('waiting');
        }, async f => {
          await f.page.goto(`${base}/pay#token=${token}`); await choose(f.page);
          const label = terminal === 'paid' ? 'Test payment verified' : terminal === 'failed' ? 'Payment failed' : terminal === 'expired' ? 'Demo link expired' : 'Request closed';
          await f.page.getByRole('heading', { name: label, exact: true }).waitFor();
          assert(resolved); const count = f.calls.length; await f.page.waitForTimeout(650);
          assert.equal(f.calls.length, count); assert.equal(f.calls.filter(c => c.action === 'inspect').length, 1);
          return { terminal, callsAfterTerminal: 0 };
        });
      }
      let inspects = 0;
      await run('late pre-write waiting read cannot replace processing/paid', 390, 'dark', async action => {
        if (action === 'resolve') return challenge('processing');
        assert.equal(action, 'inspect'); const n = ++inspects;
        if (n === 2) await new Promise(r => setTimeout(r, 800));
        return challenge(n <= 2 ? 'waiting' : 'paid');
      }, async f => {
        await f.page.goto(`${base}/pay#token=${token}`);
        await f.page.getByRole('button', { name: 'Successful payment', exact: true }).waitFor();
        assert.equal(await f.page.locator('[data-check-again]').count(), 0, 'ordinary waiting polls by itself');
        while (inspects < 2) await f.page.waitForTimeout(25); // the scheduled pre-write waiting read is now in flight
        await choose(f.page);
        await f.page.getByRole('heading', { name: 'Test payment verified', exact: true }).waitFor();
        assert.equal(f.calls.filter(c => c.action === 'resolve').length, 1);
        return { ignoredLateWaiting: true };
      });
      let slowResolveAt = null, slowReadyAt = Infinity, slowResolveDone = null;
      await run('slow resolve POST (4000ms): paid renders from inspect, one resolve, no early paid', 390, 'light', async (action, body, calls, page) => {
        if (action === 'resolve') { slowResolveAt = calls.at(-1).at; await new Promise(r => setTimeout(r, 4000)); slowResolveDone = await page.evaluate(() => performance.now()).catch(() => null); return challenge('paid'); }
        assert.equal(action, 'inspect');
        if (slowResolveAt === null) return challenge('waiting');
        const at = await page.evaluate(() => performance.now());
        if (!Number.isFinite(slowReadyAt)) slowReadyAt = at + 300;
        return at < slowReadyAt ? challenge('waiting') : challenge('paid');
      }, async f => {
        const p = f.page; await p.goto(`${base}/pay#token=${token}`); await choose(p);
        await p.getByRole('heading', { name: 'Test payment verified', exact: true }).waitFor({ timeout: 8000 });
        await p.waitForFunction(() => typeof window.__phonePaidPaintAt === 'number');
        const renderedAt = await p.evaluate(() => window.__phonePaidPaintAt);
        assert(slowResolveDone === null || renderedAt < slowResolveDone, `paid waited for the POST: ${renderedAt} vs ${slowResolveDone}`);
        assert.equal(f.calls.filter(c => c.action === 'resolve').length, 1);
        return { slowResolveAt, slowReadyAt, renderedAt, slowResolveDone, readyToRenderMs: renderedAt - slowReadyAt };
      });
      for (const late of ['abort', 'timeout-like']) {
        let at0 = null, readyAt = Infinity;
        await run(`inspect terminal while slow POST pending, POST later fails (${late}): no stale error, one resolve`, 390, 'light', async (action, body, calls, page) => {
          if (action === 'resolve') { at0 = calls.at(-1).at; await new Promise(r => setTimeout(r, 2500)); return 'abort'; }
          assert.equal(action, 'inspect');
          if (at0 === null) return challenge('waiting');
          const at = await page.evaluate(() => performance.now());
          if (!Number.isFinite(readyAt)) readyAt = at + 300;
          return at < readyAt ? challenge('waiting') : challenge('paid');
        }, async f => {
          const p = f.page; await p.goto(`${base}/pay#token=${token}`); await choose(p);
          await p.getByRole('heading', { name: 'Test payment verified', exact: true }).waitFor({ timeout: 6000 });
          await p.waitForTimeout(3200);
          assert.equal(await p.locator('main [role=alert]').count(), 0, 'no stale error after authoritative paid');
          assert.equal(await p.getByRole('heading', { name: 'Test payment verified', exact: true }).count(), 1);
          assert.equal(f.calls.filter(c => c.action === 'resolve').length, 1);
          return { noAlertAfterPaid: true };
        });
      }
      {
        let at0 = null;
        await run('slow POST fails while inspect stays waiting: unknown stays unknown, recovery offered, never paid', 390, 'light', async (action, body, calls) => {
          if (action === 'resolve') { at0 = calls.at(-1).at; await new Promise(r => setTimeout(r, 1500)); return 'abort'; }
          assert.equal(action, 'inspect'); return challenge('waiting');
        }, async f => {
          const p = f.page; await p.goto(`${base}/pay#token=${token}`); await choose(p);
          await p.getByRole('button', { name: 'Retry successful payment', exact: true }).waitFor({ timeout: 6000 }); // latched choice, status still waiting: idempotent retry offered
          await p.waitForTimeout(1200);
          assert.equal(await p.getByRole('heading', { name: 'Test payment verified', exact: true }).count(), 0);
          assert.equal(f.calls.filter(c => c.action === 'resolve').length, 1);
          return { stillWaitingRetryOffered: true };
        });
      }
      {
        let resolveToken = null;
        await run('token switch during slow POST: late result not rendered, no duplicate resolve', 390, 'light', async (action, body, calls) => {
          if (action === 'resolve') { resolveToken = body.token; await new Promise(r => setTimeout(r, 1500)); return challenge('paid'); }
          assert.equal(action, 'inspect'); return challenge('waiting');
        }, async f => {
          const p = f.page; await p.goto(`${base}/pay#token=${token}`); await choose(p);
          while (!f.calls.some(c => c.action === 'resolve')) await p.waitForTimeout(25);
          await p.evaluate(t => { location.hash = `token=${t}`; }, otherToken);
          await p.waitForTimeout(2600);
          assert.equal(await p.getByRole('heading', { name: 'Test payment verified', exact: true }).count(), 0, 'late paid for the old token never renders');
          assert.equal(f.calls.filter(c => c.action === 'resolve').length, 1);
          assert(f.calls.filter(c => c.action === 'inspect' && c.body.token === otherToken).length >= 1);
          return { switched: true };
        });
      }
      {
        let rAt = null;
        const verified = { mode: 'bankid-test', status: 'verified', hint: null, expiresAt: null };
        await run('genuine BankID verified + slow resolve: concurrent reads are inspect only', 390, 'light', async (action, body, calls, page) => {
          if (action === 'resolve') { rAt = calls.at(-1).at; await new Promise(r => setTimeout(r, 2000)); return { ...challenge('paid'), identity: verified }; }
          assert.equal(action, 'inspect'); return { ...challenge('waiting'), identity: verified };
        }, async f => {
          const p = f.page; await p.goto(`${base}/pay#token=${token}`);
          await p.getByRole('button', { name: 'Successful payment', exact: true }).click();
          const v = p.getByRole('button', { name: 'Simulate verification', exact: true });
          if (await v.count()) await v.click();
          await p.getByRole('heading', { name: 'Test payment verified', exact: true }).waitFor({ timeout: 6000 });
          assert(f.calls.every(c => ['inspect', 'resolve'].includes(c.action)), JSON.stringify(f.calls.map(c => c.action)));
          assert.equal(f.calls.filter(c => c.action === 'resolve').length, 1);
          return { actions: f.calls.map(c => c.action) };
        });
      }
      let collect = 0;
      const identity = { mode: 'bankid-test', status: 'pending', hint: null, expiresAt: null };
      await run('genuine BankID TEST retains separate collect cadence and never means paid', 390, 'light', async action => {
        if (action === 'bankid/collect') collect++;
        else assert.equal(action, 'inspect');
        return { ...challenge('waiting'), identity };
      }, async f => {
        await f.page.goto(`${base}/pay#token=${token}`);
        await f.page.getByRole('heading', { name: 'Continue in the BankID test app', exact: true }).waitFor();
        await f.page.waitForTimeout(900); assert.equal(collect, 0);
        assert.equal(await f.page.getByRole('button', { name: 'Successful payment', exact: true }).count(), 0);
        assert.equal(f.calls.filter(c => c.action === 'resolve').length, 0);
        return { collectCallsWithin900ms: collect, notPaid: true };
      });
    }
  } finally { await browser?.close(); preview?.kill(); await new Promise(r => api.close(r)); }
  fs.writeFileSync(path.join(out, `${mode}.json`), JSON.stringify({ mode, results, violations }, null, 2));
  assert.deepEqual(violations, []); assert(results.every(r => r.ok), 'one or more browser cases failed');
  console.log(`phone-payment-timing ${mode}: ${results.length}/${results.length}, no live writes`);
})().catch(e => { console.error(e); preview?.kill(); api.close(); process.exitCode = 1; });
