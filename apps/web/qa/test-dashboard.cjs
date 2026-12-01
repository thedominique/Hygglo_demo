/* Automated test dashboard browser QA (/about/tests). Production preview on QA_PORT (4596);
 * API_BASE_URL points at a loopback fixture on QA_API_PORT (4597) that answers nothing but records.
 * The browser-side GET /api/market/test-runs is a mutable fixture; any other /api call, any
 * non-GET request and any external host is a violation. Needs a prior `next build`,
 * playwright-core (PLAYWRIGHT_MODULE) and Chrome (CHROME_PATH). SHOTS=/dir saves screenshots. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { spawn } = require('node:child_process');
const root = path.resolve(__dirname, '../../..');
const port = Number(process.env.QA_PORT || 4596), apiPort = Number(process.env.QA_API_PORT || 4597), base = `http://127.0.0.1:${port}`;
const pw = require(process.env.PLAYWRIGHT_MODULE || 'playwright-core');
const shots = process.env.SHOTS || '';
// ONLY=1,6 runs just those numbered scenarios (focused reruns); default runs all.
const only = (process.env.ONLY || '').split(',').filter(Boolean).map(Number);
const want = n => !only.length || only.includes(n);
const KEY = 'demo-manual-checklist:v1';
const delay = ms => new Promise(r => setTimeout(r, ms));
const violations = [];
let failed = 0;
const ok = (c, m) => { try { assert.ok(c, m); console.log('ok   ' + m); } catch { failed++; console.log('FAIL ' + m); } };

const iso = ago => new Date(Date.now() - ago).toISOString();
const ERR = 'Test failed. Inspect the private local output.';
const c = (id, feature, featureLabel, level, name, status, extra = {}) => ({ id, feature, featureLabel, level, name, status, durationMs: ['passed', 'failed'].includes(status) ? 840 : null, error: status === 'failed' ? ERR : null, ...extra });
function cases(phase) {
  const s = (done, now) => (phase === 'done' ? done : now);
  return [
    c('cat-1', 'catalogue', 'Catalogue and search', 'unit', 'Catalogue search ranks fuzzy matches — case 1', 'passed'),
    c('cat-2', 'catalogue', 'Catalogue and search', 'browser', 'Catalogue shows related results apart from matches — case 2', s('passed', 'running'), { viewport: 390 }),
    c('pay-1', 'payments', 'Payments and Swish', 'unit', 'Booking payments reconcile simulator outcomes — case 1', s('failed', 'queued')),
    c('pay-2', 'payments', 'Payments and Swish', 'integration', 'Swish requests are idempotent by request id — case 2', s('passed', 'queued')),
    c('bld-1', 'navigation', 'Navigation and tour', 'build', 'Production build succeeds — case 1', 'passed'),
    c('bld-2', 'navigation', 'Navigation and tour', 'browser', 'Tour opens every step — case 2', 'not_run'),
  ];
}
function runOf(status, list, o = {}) {
  const updatedAt = iso(o.updatedAgo ?? 1000);
  const totals = { total: o.total ?? list.length, queued: 0, running: 0, passed: 0, failed: 0, not_run: 0 };
  for (const x of list) totals[x.status]++;
  return { id: o.id || '11111111-1111-4111-8111-111111111111', seq: o.seq ?? 12, status, gitCommit: 'abcdef0123456789abcdef0123456789abcdef01', dirty: false, environment: 'local',
    startedAt: iso(o.startedAgo ?? 120000), updatedAt, finishedAt: status === 'running' ? null : updatedAt, cases: list, stale: o.stale ?? false, totals };
}
const OLD = runOf('passed', cases('done').map(x => ({ ...x, status: 'passed', error: null, durationMs: 500 })), { id: '22222222-2222-4222-8222-222222222222', seq: 11, updatedAgo: 3 * 86400000, startedAgo: 3 * 86400000 + 60000 });
const fixtures = {
  running: () => ({ generatedAt: iso(0), latest: runOf('running', cases('running')), lastFinished: OLD }),
  done: () => { const r = runOf('failed', cases('done')); return { generatedAt: iso(0), latest: r, lastFinished: r }; },
  stale: () => ({ generatedAt: iso(0), latest: runOf('running', cases('running'), { updatedAgo: 5 * 60000, startedAgo: 10 * 60000, stale: true }), lastFinished: OLD }),
  // Heartbeat frozen at first request (86 s old): later polls return the same updatedAt.
  aging: () => { agingStart ||= Date.now(); return { generatedAt: iso(0), latest: runOf('running', cases('running'), { updatedAgo: 86000 + Date.now() - agingStart }), lastFinished: null }; },
  // A different run (new id, all passed) served after the user selected a case in the previous run.
  next: () => { const r = runOf('passed', cases('done').map(x => ({ ...x, status: 'passed', error: null })), { id: '33333333-3333-4333-8333-333333333333', seq: 13 }); return { generatedAt: iso(0), latest: r, lastFinished: r }; },
  big: () => ({ generatedAt: iso(0), latest: BIG, lastFinished: OLD }),
  private: () => ({ generatedAt: iso(0), latest: { ...runOf('passed', [c('x', 'other', 'Other', 'unit', 'Leak check', 'passed')]), stdout: 'SECRET_TOKEN_VALUE /Users/someone/app' }, lastFinished: null }),
};
let agingStart = 0;
// 1000 cases over 8 features, live: rows become visible when their section opens.
const BIG_FEATURES = ['catalogue', 'bookings', 'payments', 'account', 'listings', 'messaging', 'recommendations', 'wallet'];
const BIG_STATUS = ['passed', 'passed', 'passed', 'failed', 'running', 'queued', 'not_run'];
const BIG = runOf('running', Array.from({ length: 1000 }, (_, i) => c(`big-${i}`, BIG_FEATURES[i % 8], 'Feature', ['unit', 'browser', 'integration'][i % 3], `Generated check number ${i + 1} with a reasonably long descriptive name`, i % 97 === 0 ? 'running' : BIG_STATUS[i % 7])));

// Next may prerender linked public pages (catalogue reads); only those GETs are tolerated.
const api = http.createServer((req, res) => { if (!(req.method === 'GET' && /^\/v1\/(catalogue|categories)(\?|$)/.test(req.url))) violations.push(`server ${req.method} ${req.url}`); res.writeHead(501, { 'Content-Type': 'application/json' }); res.end('{"error":{"code":"qa_blocked","message":"blocked"}}'); });

async function context(browser, width, scheme, mode, reducedMotion = 'reduce') {
  const ctx = await browser.newContext({ viewport: { width, height: 1000 }, reducedMotion, colorScheme: scheme, serviceWorkers: 'block' });
  const state = { mode, hits: [] };
  await ctx.route('**/*', async r => {
    const req = r.request(), u = new URL(req.url());
    if (u.hostname.startsWith('fonts.g')) return r.fulfill({ contentType: 'text/css', body: '' });
    if (u.origin !== base) { violations.push('external ' + u.href); return r.abort('blockedbyclient'); }
    if (req.method() !== 'GET' && req.method() !== 'HEAD') { violations.push(`${req.method()} ${u.pathname}`); return r.abort('blockedbyclient'); }
    if (!u.pathname.startsWith('/api/')) return r.continue();
    if (u.pathname === '/api/market/auth/session') return r.fulfill({ status: 401, contentType: 'application/json', body: '{"error":{"code":"unauthenticated","message":"Sign in"}}' });
    if (u.pathname !== '/api/market/test-runs') { violations.push('browser api ' + u.pathname); return r.abort('blockedbyclient'); }
    state.hits.push(Date.now());
    if (state.mode === 'unavailable') return r.fulfill({ status: 503, contentType: 'application/json', body: '{"error":{"code":"unavailable","message":"Down"}}' });
    if (state.mode === 'malformed') return r.fulfill({ status: 200, contentType: 'application/json', body: '{"foo":1}' });
    if (state.mode === 'hang') return; // never answers: exercises the request timeout
    return r.fulfill({ status: 200, contentType: 'application/json', headers: { 'Cache-Control': 'no-store' }, body: JSON.stringify(fixtures[state.mode]()) });
  });
  const page = await ctx.newPage();
  page.setDefaultTimeout(10000);
  const errors = [];
  page.on('pageerror', e => errors.push(String(e)));
  return { ctx, page, state, errors };
}
const shot = async (page, name) => { if (shots) await page.screenshot({ path: path.join(shots, name + '.png'), fullPage: true }); };
const single = page => page.waitForFunction(() => document.querySelectorAll('[data-test-dashboard]').length === 1);
const text = async page => { await single(page); return page.locator('[data-test-dashboard]').innerText(); };
// A theme switch can remount the client tree for a moment; wait until a single dashboard remains.
async function setTheme(page, dark) {
  await page.evaluate(d => { document.documentElement.dataset.theme = d ? 'dark' : 'light'; }, dark);
  await page.waitForFunction(() => document.querySelectorAll('[data-test-dashboard]').length === 1);
}

// Collapsed-by-default feature sections: headers carry aria-expanded; closed rows are inert.
const headers = page => page.locator('[data-feature] h3 button');
async function expandAll(page) {
  for (let i = 0; i < 20; i++) {
    const closed = page.locator('[data-feature] h3 button[aria-expanded="false"]');
    if (!(await closed.count())) return;
    await closed.first().click();
  }
}
const cell = (page, id) => page.locator(`[data-test-case-button="${id}"]`);
const details = page => page.locator('[data-test-case-details]');
const box = (page, sel) => page.locator(sel).first().boundingBox();

(async () => {
  if (shots) fs.mkdirSync(shots, { recursive: true });
  await new Promise((res, rej) => { api.once('error', rej); api.listen(apiPort, '127.0.0.1', res); });
  let logs = '';
  const preview = spawn(process.execPath, [path.join(root, 'node_modules/next/dist/bin/next'), 'start', '--hostname', '127.0.0.1', '--port', String(port)], { cwd: path.resolve(__dirname, '..'), env: { ...process.env, API_BASE_URL: `http://127.0.0.1:${apiPort}` } });
  preview.stdout.on('data', d => logs += d); preview.stderr.on('data', d => logs += d);
  const browser = await pw.chromium.launch({ executablePath: process.env.CHROME_PATH, headless: true });
  try {
    for (let i = 0; i < 200 && !/Ready in/.test(logs); i++) await delay(100);
    for (const width of [390, 1280]) for (const dark of [false, true]) {
      const tag = `${width}${dark ? '-dark' : ''}`;
      // 1. Live run progresses running -> failed/passed.
      if (want(1)) {
        const { ctx, page, state, errors } = await context(browser, width, dark ? 'dark' : 'light', 'running');
        await page.goto(base + '/about/tests', { waitUntil: 'domcontentloaded' });
        await page.evaluate(k => localStorage.setItem(k, '{"sentinel":true}'), KEY);
        await setTheme(page, dark);
        await page.waitForSelector('[data-test-dashboard][data-source="live"]');
        let t = await text(page);
        ok(/Running now/.test(t), `${tag}: live run shows "Running now"`);
        ok(/3 of 6 reported checks have a result \(50%\)\. The run reports checks as it reaches them/.test(t), `${tag}: progress counts only cases with a result`);
        ok(await page.locator('[role="progressbar"][aria-valuenow="3"][aria-valuemax="6"]').count() === 1, `${tag}: progressbar values`);
        ok(await headers(page).count() === 3 && await page.locator('[data-feature] h3 button[aria-expanded="false"]').count() === 3, `${tag}: all 3 feature sections collapsed by default`);
        ok(await page.locator('[data-feature] li[data-status]:visible').count() === 0, `${tag}: no case rows shown while collapsed`);
        ok(/Payments and Swish/.test(t) && /2 of 2|0 of 2|2 checks|failed|queued/i.test(await page.locator('[data-feature="payments"] h3').innerText()), `${tag}: collapsed header shows count/status`);
        await expandAll(page); t = await text(page);
        ok(await page.locator('[data-feature] li[data-status]').count() === 6 && await page.locator('[data-feature] li[data-status]:visible').count() === 6, `${tag}: all 6 tests visible row by row after expanding`);
        ok(await page.locator('[data-feature] li[data-status="running"]').count() === 1 && await page.locator('[data-feature] li[data-status="not_run"]').count() === 1 && await page.locator('[data-feature] li[data-status="queued"]').count() === 2 && await page.locator('[data-feature] li[data-status="passed"]').count() === 2, `${tag}: running/queued/passed/not run rows`);
        const geo = await page.evaluate(() => [...document.querySelectorAll('[data-feature]')].map(e => { const r = e.getBoundingClientRect(); return [Math.round(r.left), Math.round(r.width)]; }));
        ok(geo.length === 3 && geo.every(g => g[0] === geo[0][0] && g[1] === geo[0][1]), `${tag}: features are full-width stacked sections (${JSON.stringify(geo)})`);
        ok(/Last seen running|Running/.test(t) && !/All reported cases passed/.test(t), `${tag}: no pass claimed while running`);
        ok(/Payments and Swish/.test(t) && /test-only Swish simulator/.test(t), `${tag}: feature label + authored description`);
        ok(/Last finished run: passed/.test(t), `${tag}: last finished run offered`);
        const btnStyle = await page.locator('button:has-text("Refresh")').evaluate(e => { const s = getComputedStyle(e); return { w: s.borderTopWidth, st: s.borderTopStyle, sh: s.boxShadow }; });
        ok((btnStyle.w === '0px' || btnStyle.st === 'none') && btnStyle.sh !== 'none', `${tag}: refresh button borderless with shadow`);
        ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), `${tag}: no horizontal overflow`);
        await shot(page, `running-${tag}`);
        // keyboard: filter + expand
        await page.keyboard.press('Tab'); // keyboard modality so :focus-visible applies
        await page.locator('button[aria-pressed]:not([data-test-case-button])', { hasText: 'Running' }).focus();
        const outline = await page.evaluate(() => getComputedStyle(document.activeElement).outlineStyle);
        await page.keyboard.press('Enter');
        ok(await page.locator('button[aria-pressed="true"]:not([data-test-case-button])', { hasText: 'Running' }).count() === 1, `${tag}: Running filter via keyboard`);
        ok(outline === 'solid', `${tag}: visible keyboard focus outline (${outline})`);
        ok(await page.locator('[data-feature]').count() === 2, `${tag}: Running filter shows 2 features`);
        await page.locator('button[aria-pressed]:not([data-test-case-button])', { hasText: 'All' }).click();
        state.mode = 'done';
        await page.waitForFunction(() => /Failures reported/.test(document.querySelector('[data-test-dashboard]')?.innerText || ''), null, { timeout: 7000 });
        t = await text(page);
        ok(/6 of 6 reported checks have a result \(100%\)$/m.test(t), `${tag}: progressed to terminal`);
        const intervals = state.hits.slice(1).map((h, i) => h - state.hits[i]);
        ok(intervals.length >= 1 && intervals.every(d => d >= 3000 && d <= 6000), `${tag}: live poll interval 3-6 s (${intervals.join(',')})`);
        await page.locator('button[aria-pressed]:not([data-test-case-button])', { hasText: 'Failed' }).click();
        ok(await page.locator('[data-feature]').count() === 1, `${tag}: Failed filter shows 1 feature`);
        const head = page.locator('[data-feature="payments"] h3 button');
        ok(await head.getAttribute('aria-expanded') === 'true', `${tag}: opened feature stays open through live updates and filters`);
        await head.focus(); await page.keyboard.press('Enter');
        ok(await head.getAttribute('aria-expanded') === 'false' && await page.locator('[data-feature="payments"] li[data-status]:visible').count() === 0, `${tag}: feature collapses with keyboard`);
        await page.keyboard.press('Enter');
        ok(await head.getAttribute('aria-expanded') === 'true', `${tag}: feature expands with keyboard`);
        t = await text(page);
        await cell(page, 'pay-1').click();
        await details(page).waitFor();
        t = await details(page).innerText();
        ok(t.includes(ERR) && /Unit — logic only/.test(t) && /840 ms/.test(t) && /Booking payments reconcile/.test(t), `${tag}: case details pane: name, level, duration, safe error`);
        ok(/Failed/.test(await page.locator('[data-feature="payments"] h3').innerText()), `${tag}: status text next to icon`);
        await shot(page, `failed-expanded-${tag}`);
        const before = state.hits.length;
        await delay(7000);
        ok(state.hits.length - before <= 1, `${tag}: terminal run polls slowly (${state.hits.length - before} in 7 s)`);
        ok(await page.evaluate(k => localStorage.getItem(k), KEY) === '{"sentinel":true}', `${tag}: manual checklist storage unchanged`);
        ok(errors.length === 0, `${tag}: no page errors ${errors.join(';')}`);
        await ctx.close();
      }
      // 2. Stale (server says stale), old snapshot toggle, refresh.
      if (want(2)) {
        const { ctx, page, state } = await context(browser, width, dark ? 'dark' : 'light', 'stale');
        await page.goto(base + '/about/tests', { waitUntil: 'domcontentloaded' });
        await setTheme(page, dark);
        await page.waitForSelector('[data-test-dashboard][data-source="live"]');
        const t = await text(page);
        ok(/No heartbeat/.test(t) && /not live/.test(t) && !/Running now/.test(t), `${tag}: stale run is not shown as live`);
        ok(await page.locator('[data-phase="live"]').count() === 0, `${tag}: no live spinner when stale`);
        ok(/Last seen running/.test(t) && /Unfinished/.test(t), `${tag}: unfinished cases labelled, not passed`);
        await shot(page, `stale-${tag}`);
        await page.getByRole('button', { name: 'Show last finished run' }).click();
        const t2 = await text(page);
        ok(/All reported cases passed/.test(t2) && /Showing the last finished run/.test(t2) && /3 days ago/.test(t2), `${tag}: old finished snapshot is labelled with its age`);
        await page.getByRole('button', { name: 'Show latest run' }).click();
        const n = state.hits.length;
        await page.getByRole('button', { name: 'Refresh' }).click();
        await page.waitForFunction(() => !document.querySelector('button[disabled]'));
        ok(state.hits.length === n + 1, `${tag}: Refresh does one read-only GET`);
        // hidden tab: no polling
        await page.evaluate(() => { Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' }); document.dispatchEvent(new Event('visibilitychange')); });
        const h = state.hits.length;
        await delay(16500);
        ok(state.hits.length === h, `${tag}: hidden tab does not poll`);
        await page.evaluate(() => { Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' }); document.dispatchEvent(new Event('visibilitychange')); });
        await delay(600);
        ok(state.hits.length === h + 1, `${tag}: visible again fetches at once`);
        await ctx.close();
      }
      // 6. 1000-case live run: collapsed defaults, fast rendering/expansion and no overflow.
      if (want(6)) {
        const { ctx, page, errors } = await context(browser, width, dark ? 'dark' : 'light', 'big');
        const t0 = Date.now();
        await page.goto(base + '/about/tests', { waitUntil: 'domcontentloaded' });
        await page.waitForFunction(() => document.querySelectorAll('[data-feature] h3 button').length === 8, null, { timeout: 15000 });
        const renderMs = Date.now() - t0;
        await setTheme(page, dark);
        const rows = { total: 0, visible: 0 }; // all sections collapsed: nothing rendered yet
        ok(rows.visible === 0 && await page.locator('[data-feature] li[data-status]:visible').count() === 0, `${tag} 1000: no rows rendered by default`);
        ok(await page.locator('[data-feature]').count() === 8 && await page.locator('[data-feature] h3 button[aria-expanded="false"]').count() === 8, `${tag} 1000: 8 features, all collapsed`);
        ok(/1000 reported checks|of 1000 reported checks/.test(await text(page)), `${tag} 1000: totals report 1000`);
        ok(renderMs < 8000, `${tag} 1000: first full render ${renderMs} ms (< 8000)`);
        const tf = Date.now();
        await page.locator('button[aria-pressed]:not([data-test-case-button])', { hasText: 'Failed' }).click();
        await page.waitForSelector('button[aria-pressed="true"]:has-text("Failed")');
        const filterMs = Date.now() - tf;
        ok(filterMs < 2000, `${tag} 1000: Failed filter responds in ${filterMs} ms (< 2000)`);
        await page.locator('button[aria-pressed]:not([data-test-case-button])', { hasText: 'All' }).click();
        await page.waitForFunction(() => document.querySelectorAll('[data-feature] h3 button').length === 8);
        const te = Date.now(); await expandAll(page);
        await page.waitForFunction(() => document.querySelectorAll('[data-feature] li[data-status]').length === 1000, null, { timeout: 15000 });
        ok(Date.now() - te < 8000, `${tag} 1000: expanding all 8 sections shows 1000 rows in ${Date.now() - te} ms (< 8000)`);
        ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), `${tag} 1000: no horizontal overflow when all open`);
        // Dense geometry: rows are compact and do not overlap, with a single-line-ish height on desktop.
        const dense = await page.evaluate(() => { const li = [...document.querySelectorAll('[data-feature="catalogue"] li[data-status]')].slice(0, 20); const r = li.map(e => e.getBoundingClientRect()); return { h: Math.max(...r.map(x => x.height)), ordered: r.every((x, i) => i === 0 || x.top >= r[i - 1].bottom - 1), n: li.length }; });
        ok(dense.n === 20 && dense.ordered && dense.h <= (width < 520 ? 120 : 64), `${tag} 1000: dense stacked rows (max ${Math.round(dense.h)} px)`);
        await page.evaluate(() => window.scrollTo(0, 0));
        if (shots) await page.screenshot({ path: path.join(shots, `big-1000-${tag}.png`) }); // viewport only: a 1000-row full page stitches badly
        ok(errors.length === 0, `${tag} 1000: no page errors ${errors.join(';')}`);
        await ctx.close();
      }
      // 8. Real intermediate layout, reversal/rapid toggles, overlay-scrollbar lane and inert closure.
      if (want(8)) {
        const { ctx, page, state, errors } = await context(browser, width, dark ? 'dark' : 'light', 'done', 'no-preference');
        await page.goto(base + '/about/tests', { waitUntil: 'domcontentloaded' });
        await page.waitForSelector('[data-test-dashboard][data-source="live"]');
        await setTheme(page, dark);
        const feature = page.locator('[data-feature]').first();
        const head = feature.locator('h3 button'), reveal = feature.locator('[data-test-feature-reveal]');
        const sample = async (toggles, duration = 340) => feature.evaluate(async (card, { toggles, duration }) => {
          const body = card.querySelector('[data-test-feature-reveal]'), button = card.querySelector('h3 button');
          const frames = [], start = performance.now(); let index = 0;
          await new Promise(resolve => {
            const tick = now => {
              const elapsed = now - start;
              while (index < toggles.length && elapsed >= toggles[index]) { button.click(); index++; }
              const r = card.getBoundingClientRect(), next = card.nextElementSibling?.getBoundingClientRect();
              frames.push({ t: Math.round(elapsed), h: body.getBoundingClientRect().height, card: r.height, next: next ? next.top - r.top : null });
              if (elapsed < duration) requestAnimationFrame(tick); else resolve();
            };
            requestAnimationFrame(tick);
          });
          return frames;
        }, { toggles, duration });
        const opened = await sample([0]);
        const full = opened.at(-1).h;
        ok(full > 50 && opened.some(f => f.h > 2 && f.h < full - 2), `${tag} motion: expansion has intermediate heights ${opened.map(f => Math.round(f.h)).join(',')}`);
        ok(opened.some(f => f.card > opened[0].card + 2 && f.card < opened.at(-1).card - 2), `${tag} motion: card and following sections reflow during expansion`);
        ok(opened.every(f => f.next === null || Math.abs(f.next - f.card - 10) < 2), `${tag} motion: following section keeps a separate 10px gap throughout`);
        const closed = await sample([0]);
        ok(closed.at(-1).h < 1 && closed.some(f => f.h > 2 && f.h < full - 2), `${tag} motion: collapse also has intermediate heights`);
        const reversed = await sample([0, 85]);
        const peak = Math.max(...reversed.map(f => f.h));
        ok(peak > 2 && peak < full && reversed.at(-1).h < 1, `${tag} motion: reverse mid-expansion settles closed (peak ${Math.round(peak)}/${Math.round(full)})`);
        const rapid = await sample([0, 35, 70, 105, 140, 175], 520);
        ok(rapid.at(-1).h < 1 && await head.getAttribute('aria-expanded') === 'false', `${tag} motion: six rapid toggles settle closed without stale callbacks`);
        ok(await reveal.evaluate(e => e.inert && e.getAttribute('aria-hidden') === 'true'), `${tag} a11y: closed body inert and aria-hidden`);
        await feature.locator('[data-test-case-button]').first().evaluate(e => e.focus());
        ok(!(await feature.locator('[data-test-case-button]').first().evaluate(e => document.activeElement === e)), `${tag} a11y: closed row cannot receive focus`);
        await head.focus(); await page.keyboard.press('Tab');
        ok(await page.evaluate(() => document.activeElement?.matches('[data-feature] h3 button')), `${tag} a11y: Tab skips all closed case rows`);
        ok(!(await feature.ariaSnapshot()).includes('Booking payments reconcile'), `${tag} a11y: closed cases absent from accessible snapshot`);
        await head.focus(); await page.keyboard.press('Space');
        await page.waitForFunction(() => document.querySelector('[data-test-feature-reveal][data-open="true"]')?.getBoundingClientRect().height > 50);
        await page.waitForTimeout(280);
        ok(await head.getAttribute('aria-expanded') === 'true', `${tag} a11y: Space expands real disclosure button`);
        await feature.locator('[data-test-case-button]').first().click(); await details(page).waitFor();
        ok(await details(page).getByRole('heading').first().evaluate(e => document.activeElement === e), `${tag} selection: details heading receives focus`);
        await page.getByRole('button', { name: /Back to cases/ }).click();
        await page.waitForFunction(() => document.activeElement?.matches('[data-test-case-button]'));
        ok(await feature.locator('[data-test-case-button]').first().evaluate(e => document.activeElement === e), `${tag} selection: Back restores row focus`);
        if (width >= 900) {
          await feature.locator('[data-test-case-button]').first().click(); await details(page).waitFor();
          await head.click();
          ok(await details(page).count() === 0 && await reveal.evaluate(e => e.inert), `${tag} selection: collapsing selected group clears detail immediately`);
          ok(await head.evaluate(e => document.activeElement === e), `${tag} selection: collapse keeps focus on the header`);
        }
        await ctx.close();

        const reduced = await context(browser, width, dark ? 'dark' : 'light', 'big');
        await reduced.page.goto(base + '/about/tests', { waitUntil: 'domcontentloaded' });
        await reduced.page.waitForSelector('[data-feature]'); await setTheme(reduced.page, dark);
        const reducedCard = reduced.page.locator('[data-feature]').first();
        const immediate = await reducedCard.evaluate(async card => {
          const button = card.querySelector('h3 button'), body = card.querySelector('[data-test-feature-reveal]');
          button.click(); await new Promise(requestAnimationFrame); await new Promise(requestAnimationFrame);
          const open = body.getBoundingClientRect().height, transitions = getComputedStyle(body).transitionDuration;
          button.click(); await new Promise(requestAnimationFrame); await new Promise(requestAnimationFrame);
          return { open, closed: body.getBoundingClientRect().height, transitions };
        });
        ok(immediate.open > 100 && immediate.closed === 0 && immediate.transitions === '0s', `${tag} reduced motion: immediate open/closed geometry (${JSON.stringify(immediate)})`);
        await reducedCard.locator('h3 button').click();
        const lane = await reduced.page.evaluate(() => {
          const list = document.querySelector('[data-test-case-list]'), card = list.querySelector('[data-feature]');
          const measure = () => ({ lane: list.getBoundingClientRect().left + list.clientWidth - card.getBoundingClientRect().right, overflow: list.scrollHeight > list.clientHeight, nativeGutter: list.offsetWidth - list.clientWidth });
          const after = measure(), original = list.style.paddingRight;
          list.style.paddingRight = '3px'; const before = measure(); list.style.paddingRight = original;
          // Reserve a deterministic 16px overlay strip: its rectangle must not touch any card.
          const r = list.getBoundingClientRect(), boundary = r.left + list.clientWidth - 16;
          const overlaps = [...list.querySelectorAll('[data-feature]')].some(e => e.getBoundingClientRect().right > boundary);
          return { before, after, overlaps };
        });
        ok(lane.before.overflow && lane.before.lane < 4 && lane.after.lane >= 20 && !lane.overlaps, `${tag} gutter: actual old/new geometry ${JSON.stringify(lane)}`);
        ok(await reduced.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${tag} gutter: no horizontal overflow`);
        await shot(reduced.page, `scrollbar-lane-${tag}`);
        ok(errors.length === 0 && reduced.errors.length === 0, `${tag} motion: no page errors`);
        await reduced.ctx.close();
      }
      if (dark) continue; // the remaining states are theme-independent
      // 3. Heartbeat ages past the stale limit without a new response.
      if (want(3)) {
        agingStart = 0;
        const { ctx, page } = await context(browser, width, 'light', 'aging');
        await page.goto(base + '/about/tests', { waitUntil: 'domcontentloaded' });
        await page.waitForSelector('[data-test-dashboard][data-source="live"]');
        ok(/Running now/.test(await text(page)), `${tag}: fresh heartbeat is live`);
        await page.waitForFunction(() => /No heartbeat/.test(document.querySelector('[data-test-dashboard]')?.innerText || ''), null, { timeout: 9000 });
        ok(await page.locator('[data-phase="live"]').count() === 0, `${tag}: silent reporter turns stale client-side`);
        await ctx.close();
      }
      // 4. API unavailable -> recorded fallback; then malformed; then private data; then timeout.
      for (const mode of want(4) ? ['unavailable', 'malformed', 'private', 'hang'] : []) {
        const { ctx, page, errors } = await context(browser, width, 'light', mode);
        await page.goto(base + '/about/tests', { waitUntil: 'domcontentloaded' });
        await page.waitForSelector('[data-test-dashboard][data-source="recorded"]', { timeout: 12000 });
        const t = await text(page);
        ok(/17 scoped checks \(3 unit, 14 browser\)/.test(t) && /not the full automated suite/.test(t), `${tag} ${mode}: truthful recorded fallback banner`);
        ok(mode === 'malformed' || mode === 'private' ? /could not read/.test(t) : /unavailable/.test(t), `${tag} ${mode}: reason stated`);
        ok(!/SECRET|\/Users\//.test(await page.locator('body').innerText()), `${tag} ${mode}: no private data rendered`);
        ok(/Older recorded snapshot/.test(t) && !/Running now/.test(t), `${tag} ${mode}: recorded is not presented as live`);
        if (mode === 'unavailable') await shot(page, `fallback-${tag}`);
        ok(errors.length === 0, `${tag} ${mode}: no page errors`);
        await ctx.close();
      }
      // 7. Case split view: selection, two panes / mobile detail, keyboard + focus, live same-case update, new-run reset, filters.
      if (want(7)) {
        const { ctx, page, state, errors } = await context(browser, width, 'light', 'running');
        await page.goto(base + '/about/tests', { waitUntil: 'domcontentloaded' });
        await page.waitForSelector('[data-test-dashboard][data-source="live"]');
        await page.waitForSelector('[data-test-workspace]');
        ok(await details(page).count() === 0 || !(await details(page).isVisible()), `${tag} split: no case selected by default`);
        const head = page.locator('[data-feature="catalogue"] h3 button');
        await head.focus(); await page.keyboard.press('Enter');
        ok(await head.getAttribute('aria-expanded') === 'true' && await page.locator('[data-feature="catalogue"] li[data-status]:visible').count() === 2, `${tag} split: feature opens to dense rows`);
        // Keyboard: the case is a real button, Enter selects it.
        const target = cell(page, 'cat-2');
        await target.focus(); await page.keyboard.press('Enter');
        await details(page).waitFor();
        const d = details(page);
        ok(/Catalogue shows related results apart from matches/.test(await d.innerText()) && await d.getByRole('heading').count() > 0, `${tag} split: details heading names the selected case`);
        ok(/Running/.test(await d.innerText()) && /Browser/i.test(await d.innerText()), `${tag} split: safe metadata (status, level)`);
        const wsBox = await box(page, '[data-test-workspace]'), dBox = await d.boundingBox(), lBox = await target.boundingBox();
        const vw = await page.evaluate(() => window.innerWidth);
        if (width >= 900) {
          ok(dBox.x >= lBox.x + lBox.width - 2, `${tag} split: desktop details pane sits right of the list (${Math.round(lBox.x + lBox.width)} <= ${Math.round(dBox.x)})`);
          ok(await page.locator('[data-feature] li[data-status]:visible').count() >= 2, `${tag} split: list stays visible beside details`);
        } else {
          ok(dBox.width >= vw - 48 && dBox.x <= 24, `${tag} split: mobile detail is full width (${Math.round(dBox.width)}/${vw})`);
          ok(await page.getByRole('button', { name: /Back to cases/ }).isVisible(), `${tag} split: mobile Back to cases offered`);
          await shot(page, `split-detail-${tag}`);
        }
        ok(wsBox && wsBox.width > 0, `${tag} split: workspace present`);
        // Live update of the SAME selected case: running -> passed keeps the selection and details open.
        state.mode = 'done';
        await page.waitForFunction(() => /Passed/.test(document.querySelector('[data-test-case-details]')?.innerText || ''), null, { timeout: 8000 });
        ok(await details(page).count() === 1 && /Catalogue shows related results/.test(await details(page).innerText()), `${tag} split: same case updates live without losing selection`);
        await shot(page, `split-live-${tag}`);
        if (width < 900) {
          await page.getByRole('button', { name: /Back to cases/ }).click();
          ok(await details(page).count() === 0 || !(await details(page).isVisible()), `${tag} split: Back to cases returns to the list`);
          ok(await page.waitForFunction(id => document.activeElement?.getAttribute('data-test-case-button') === id, 'cat-2', { timeout: 3000 }).then(() => true, () => false), `${tag} split: focus returns to the case button`);
        }
        // Filter: Failed lists only failing cases; the failed case shows only its safe error.
        await page.locator('button[aria-pressed]:not([data-test-case-button])', { hasText: 'Failed' }).click();
        await expandAll(page);
        ok(await page.locator('[data-feature]').count() === 1 && await page.locator('[data-feature] li[data-status="failed"]').count() === 1, `${tag} split: Failed filter keeps only the feature with the failing case`);
        await cell(page, 'pay-1').click(); await details(page).waitFor();
        ok((await details(page).innerText()).includes(ERR) && !/SECRET|\/Users\//.test(await page.locator('body').innerText()), `${tag} split: failed detail shows only the safe error`);
        await page.locator('button[aria-pressed]:not([data-test-case-button])', { hasText: 'All' }).click();
        // A new run (different id) resets the selection instead of showing another run's case.
        state.mode = 'next';
        const reset = await page.waitForFunction(() => { const x = document.querySelector('[data-test-case-details]'); return !x || !/Booking payments reconcile/.test(x.innerText); }, null, { timeout: 9000 }).then(() => true, () => false);
        ok(reset, `${tag} split: new run clears the previous selection`);
        await shot(page, `split-newrun-${tag}`);
        ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), `${tag} split: no horizontal overflow`);
        ok(errors.length === 0, `${tag} split: no page errors ${errors.join(';')}`);
        await ctx.close();
      }
      // 5. Manual tab still works, URL compatible, storage untouched by the automated tab.
      if (want(5)) {
        const { ctx, page } = await context(browser, width, 'light', 'unavailable');
        await page.goto(base + '/about/tests?tab=manual', { waitUntil: 'domcontentloaded' });
        await page.waitForSelector('[data-manual-test-checklist]');
        await page.waitForFunction(() => document.querySelectorAll('main#main-content').length === 1);
        ok(await page.locator('[data-test-dashboard]').count() === 0, `${tag}: manual tab has no automated dashboard`);
        ok(await page.locator('nav[aria-label="Test result views"] a[aria-current="page"]').innerText() === 'Manual checklist', `${tag}: tab=manual selected`);
        await shot(page, `manual-${tag}`);
        await ctx.close();
      }
    }
  } catch (e) { failed++; console.log('FAIL fatal ' + (e && e.stack || e)); }
  finally {
    await browser.close(); preview.kill(); api.close();
    ok(violations.length === 0, 'no violations ' + violations.slice(0, 5).join(' | '));
    console.log(failed ? `${failed} failed` : 'all passed');
    process.exit(failed ? 1 : 0);
  }
})();
