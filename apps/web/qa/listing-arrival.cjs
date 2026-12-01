/* Listing open/arrival motion QA. Build web first (next build --webpack).
 * Starts a READ-ONLY delaying proxy (GET/HEAD only, no cookies forwarded) in
 * front of the public demo API and `next start` against it. No writes, AI or payments.
 *   PLAYWRIGHT_MODULE=/path/playwright-core CHROME_PATH=/path/chrome \
 *   QA_PORT=4800 QA_API_PORT=4801 [QA_UPSTREAM=https://…] [QA_SHOTS=/tmp/dir] node apps/web/qa/listing-arrival.cjs
 * Checks, at 390 and 1280, normal and reduced motion: a delayed open shows a
 * detail-shaped placeholder (never the catalogue banner, never a blank frame),
 * the item arrives in place with a short opacity+6px reveal (no transform when
 * reduced), focus is not moved, sibling (related) navigation replays it, and
 * browser Back restores the catalogue scroll and loaded cards.
 */
const http = require('node:http');
const https = require('node:https');
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const root = path.resolve(__dirname, '../../..');
const port = Number(process.env.QA_PORT || 4800), apiPort = Number(process.env.QA_API_PORT || 4801);
const base = `http://127.0.0.1:${port}`;
const upstream = process.env.QA_UPSTREAM || 'https://dominique-hygglo-demo-api.fly.dev';
const shots = process.env.QA_SHOTS || '';
const DELAY = Number(process.env.QA_DELAY || 1200);
const detailHits = [];
let delay = 0, preview, browser, output = '';
const failures = [];
const check = (name, ok, detail) => { console.log((ok ? 'ok   ' : 'FAIL ') + name + (detail === undefined ? '' : ' ' + JSON.stringify(detail))); if (!ok) failures.push(name); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const proxy = http.createServer((req, res) => {
  // A per-run path prefix keys the web server's 60 s data cache, so every run starts cold.
  const url = new URL(req.url.replace(/^\/run-\d+/, ''), 'http://x');
  if (req.method !== 'GET' && req.method !== 'HEAD') { failures.push(`write attempted ${req.method} ${url.pathname}`); res.writeHead(405, { 'content-type': 'application/json' }); return res.end('{"error":{"code":"read_only","message":"QA proxy is read-only"}}'); }
  const go = () => https.get(upstream + url.pathname + url.search, { headers: { accept: 'application/json' } }, (up) => { const h = { ...up.headers }; delete h['set-cookie']; res.writeHead(up.statusCode, h); up.pipe(res); }).on('error', () => { res.writeHead(502); res.end(); });
  if (/^\/v1\/listings\/[0-9a-f-]{36}$/.test(url.pathname)) detailHits.push(url.pathname);
  // Only the item itself is slow, like a cold API for an uncached listing.
  /^\/v1\/listings\/[0-9a-f-]{36}$/.test(url.pathname) && delay ? setTimeout(go, delay) : go();
});

/** Per-frame recorder; survives client navigations (same document). */
function startRecorder(duration) {
  // One recorder at a time: a new start cancels the previous loop, so a sibling navigation never
  // appends frames with a different t0 into the same array.
  const gen = (window.__recGen = (window.__recGen || 0) + 1);
  window.__frames = []; const t0 = performance.now();
  const tick = () => {
    if (window.__recGen !== gen) return;
    const main = document.querySelector('main'); const card = main?.querySelector('article'); const h1 = main?.querySelector('h1');
    const cs = card && getComputedStyle(card);
    window.__frames.push({
      t: Math.round(performance.now() - t0), path: location.pathname, busy: main?.getAttribute('aria-busy') === 'true',
      status: main?.querySelector('[role=status]')?.textContent || '', text: (main?.innerText || '').trim().length,
      catalogueBanner: /Loading the catalogue/.test(main?.innerText || ''), h1: h1?.textContent || '',
      galleryTop: Math.round((main?.querySelector('article [role=group], [class*=skGallery]')?.getBoundingClientRect().top ?? -1) + scrollY),
      op: cs ? Number(cs.opacity) : null, tf: cs ? cs.transform : null, anim: cs ? cs.animationName : null,
      y: Math.round(scrollY), active: document.activeElement?.tagName + (document.activeElement?.closest('main') ? ':main' : ''),
    });
    if (performance.now() - t0 < duration) requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}
const frames = (page) => page.evaluate(() => window.__frames);

async function assertArrival(page, label, reduced, expectSkeleton, shotName, href) {
  if (shots && expectSkeleton) { await page.locator('main[aria-busy=true]').waitFor({ timeout: 3000 }).catch(() => {}); await page.screenshot({ path: path.join(shots, `${shotName}-placeholder.png`) }); }
  await page.locator('main:not([aria-busy]) article h1').first().waitFor();
  if (shots) { await page.waitForTimeout(reduced ? 50 : 90); await page.screenshot({ path: path.join(shots, `${shotName}-mid.png`) }); }
  await page.waitForTimeout(900);
  if (shots) await page.screenshot({ path: path.join(shots, `${shotName}-arrived.png`) });
  const all = await frames(page);
  const nav = all.filter((f) => f.path === href);
  check(`${label}: recording is one monotonic timeline for this navigation`, nav.length > 0 && all.every((f, i) => i === 0 || f.t >= all[i - 1].t), { frames: nav.length });
  const busy = nav.filter((f) => f.busy), done = nav.filter((f) => !f.busy && f.h1);
  const firstDone = done[0], settled = done.at(-1);
  if (process.env.QA_DEBUG) console.log(label, JSON.stringify(nav.filter((f, i) => i === 0 || JSON.stringify({ ...f, t: 0, op: 0, tf: 0 }) !== JSON.stringify({ ...nav[i - 1], t: 0, op: 0, tf: 0 })).slice(0, 12)));
  check(`${label}: never shows the catalogue loading banner`, !nav.some((f) => f.catalogueBanner));
  check(`${label}: no blank frame during navigation`, nav.every((f) => f.busy || f.text > 0), nav.filter((f) => !f.busy && !f.text).slice(0, 2));
  if (expectSkeleton) {
    check(`${label}: detail-shaped placeholder shown while delayed`, busy.length > 5 && busy[0].status === 'Loading this item…', { frames: busy.length, ms: busy.length ? busy.at(-1).t - busy[0].t : 0 });
    const gap = busy.length && settled ? Math.abs(busy.at(-1).galleryTop - settled.galleryTop) : null;
    check(`${label}: gallery settles where the placeholder was (≤2px)`, gap !== null && gap <= 2, { placeholder: busy.at(-1)?.galleryTop, settled: settled?.galleryTop });
  }
  const after = done.slice(0, 40);
  if (reduced) {
    check(`${label}: reduced motion → no animation, no transform, fully opaque`, after.every((f) => f.anim === 'none' && f.tf === 'none' && f.op === 1), after.find((f) => f.anim !== 'none' || f.tf !== 'none' || f.op !== 1));
  } else {
    const minOp = Math.min(...after.map((f) => f.op)); const end = done.find((f) => f.op === 1 && f.tf === 'none');
    const moved = after.map((f) => f.tf).filter((tf) => tf && tf !== 'none').map((tf) => parseFloat(tf.split(',')[5]));
    check(`${label}: short reveal (opacity <1 → 1, ≤6px rise, settled ≤400ms)`, /arrive/.test(firstDone?.anim || '') && minOp < 1 && end && end.t - firstDone.t >= 0 && end.t - firstDone.t <= 400 && moved.every((dy) => dy >= 0 && dy <= 6), { anim: firstDone?.anim, minOp, settleMs: end && end.t - firstDone.t, maxDy: Math.max(0, ...moved) });
  }
  check(`${label}: heading readable after arrival`, await page.locator('main article h1').first().evaluate((h) => getComputedStyle(h).visibility === 'visible' && h.getBoundingClientRect().height > 20 && Number(getComputedStyle(h.closest('article')).opacity) === 1));
  check(`${label}: focus not moved into the page`, nav.every((f) => !f.active.endsWith(':main') || f.active.startsWith('A')), [...new Set(nav.map((f) => f.active))]);
  check(`${label}: starts at the top`, (await page.evaluate(() => scrollY)) === 0);
}

async function run() {
  for (const width of [390, 1280]) for (const reduced of [false, true]) {
    const label = `${width}${reduced ? ' reduced' : ''}`, shot = `${width}${reduced ? '-reduced' : ''}`;
    const ctx = await browser.newContext({ viewport: { width, height: 844 }, reducedMotion: reduced ? 'reduce' : 'no-preference' });
    const page = await ctx.newPage(); page.setDefaultTimeout(20000);
    const errors = []; page.on('pageerror', (e) => errors.push(e.message));
    delay = 0;
    const hitsStart = detailHits.length;
    await page.goto(base + '/?sort=price-asc');
    await page.locator('#catalogue .hd-grid h3 a').first().waitFor();
    // Load a second page so Back has something real to restore.
    for (let i = 0; i < 10 && (await page.locator('#catalogue .hd-grid h3 a').count()) < 24; i++) { await page.evaluate(() => window.scrollTo({ top: document.documentElement.scrollHeight, behavior: 'instant' })); await page.waitForTimeout(700); }
    const count = await page.locator('#catalogue .hd-grid h3 a').count();
    // A different card per scenario: the server caches each item once fetched.
    const index = { '390': 13, '390 reduced': 15, '1280': 17, '1280 reduced': 19 }[label];
    const before = await page.evaluate((n) => { const a = document.querySelectorAll('#catalogue .hd-grid h3 a')[n]; window.scrollTo({ top: a.getBoundingClientRect().top + scrollY - 300, behavior: 'instant' }); return { href: a.getAttribute('href') }; }, index);
    await page.waitForTimeout(500);
    before.y = await page.evaluate(() => scrollY);

    const rsc = []; page.on('request', (r) => { if (/\/listings\//.test(new URL(r.url()).pathname) && r.resourceType() !== 'document') rsc.push({ path: new URL(r.url()).pathname, prefetch: r.headers()['next-router-prefetch'] || '', segment: r.headers()['next-router-segment-prefetch'] || '' }); });
    await page.waitForTimeout(1500);
    check(`${label}: viewport prefetch fetches no item data upstream`, detailHits.length === hitsStart, detailHits.slice(hitsStart));
    if (process.env.QA_DEBUG) console.log(label, 'prefetch requests', JSON.stringify(rsc.slice(0, 6)), rsc.length);
    delay = DELAY;
    await page.evaluate(startRecorder, DELAY + 3000);
    await page.locator(`#catalogue .hd-grid h3 a[href="${before.href}"]`).click();
    await page.waitForURL('**' + before.href);
    await assertArrival(page, `${label} delayed open`, reduced, true, shot, before.href);

    // Gallery controls still work after the reveal.
    const next = page.locator('main article').first().locator('[role=group] button[aria-label^="Next photo"]');
    if (await next.count()) {
      const src = () => page.locator('main article').first().locator('[role=group] img').first().getAttribute('src');
      const was = await src(); await next.click(); await page.waitForTimeout(300);
      check(`${label}: gallery next-photo control works`, (await src()) !== was);
    }

    // Sibling listing (related row) also arrives through the same path.
    const sibling = page.locator('section[aria-labelledby=related-heading] h3 a').nth(reduced ? 1 : 0);
    if (await sibling.count()) {
      const href = await sibling.getAttribute('href');
      await page.evaluate(startRecorder, DELAY + 3000);
      await sibling.click();
      await page.waitForURL('**' + href);
      await assertArrival(page, `${label} sibling open`, reduced, false, `${shot}-sibling`, href);
      await page.goBack(); await page.waitForURL('**' + before.href); await page.locator('article h1').waitFor();
    } else check(`${label}: related listing present`, false);

    delay = 0;
    await page.goBack();
    await page.waitForURL((u) => u.pathname === '/');
    await page.waitForTimeout(800);
    const now = await page.evaluate(() => ({ y: scrollY, cards: document.querySelectorAll('#catalogue .hd-grid h3 a').length, search: location.search }));
    check(`${label}: Back restores catalogue scroll, filters and cards`, Math.abs(now.y - before.y) <= 4 && now.cards >= count && now.search === '?sort=price-asc', { now, before, count });
    check(`${label}: no page errors`, errors.length === 0, errors);
    await ctx.close();
  }
}

(async () => {
  if (shots) fs.mkdirSync(shots, { recursive: true });
  await new Promise((r) => proxy.listen(apiPort, '127.0.0.1', r));
  preview = spawn(process.execPath, [path.join(root, 'node_modules/next/dist/bin/next'), 'start', '--hostname', '127.0.0.1', '--port', String(port)], { cwd: path.join(root, 'apps/web'), env: { ...process.env, API_BASE_URL: `http://127.0.0.1:${apiPort}/run-${Date.now()}`, NEXT_TELEMETRY_DISABLED: '1' }, stdio: ['ignore', 'pipe', 'pipe'] });
  preview.stdout.on('data', (c) => { output += c; }); preview.stderr.on('data', (c) => { output += c; });
  try {
    for (let i = 0; i < 100; i++) { try { if ((await fetch(base + '/healthz')).ok) break; } catch {} await sleep(100); }
    const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright-core');
    browser = await chromium.launch({ executablePath: process.env.CHROME_PATH, headless: true });
    await run();
  } catch (error) { console.error(output.slice(-3000)); failures.push(String(error)); console.error(error); }
  finally { await browser?.close(); preview?.kill('SIGTERM'); proxy.close(); }
  console.log(failures.length ? `\n${failures.length} FAILED` : '\nall listing arrival checks passed');
  process.exitCode = failures.length ? 1 : 0;
})();
