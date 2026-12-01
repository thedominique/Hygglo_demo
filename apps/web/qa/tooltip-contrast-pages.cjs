/* Computed-contrast QA for every InfoTip found on representative pages (Create, Account, Listing, Swish lab,
 * Catalogue) in light/dark at 1280 and 390, opened by real hover, keyboard focus and tap. Local mocked API only.
 * QA_PORT=4620 API_PORT=4621 PLAYWRIGHT_MODULE=... CHROME_PATH=... QA_SHOTS=dir node apps/web/qa/tooltip-contrast-pages.cjs */
const http = require('node:http'), path = require('node:path'), fs = require('node:fs');
const { spawn } = require('node:child_process');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright-core');
const root = path.resolve(__dirname, '../../..');
const port = process.env.QA_PORT || 4620, apiPort = process.env.API_PORT || 4621, base = `http://127.0.0.1:${port}`;
const shots = process.env.QA_SHOTS; if (shots) fs.mkdirSync(shots, { recursive: true });
const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const owner = { id: id(3), name: 'Owner' };
const listing = { id: id(10), title: 'Drill', description: 'Fictional drill', city: 'Malmö', category: 'tools', dailyPriceSek: 20, owner, createdAt: '2026-01-01T00:00:00.000Z', photos: [] };
const user = { id: id(1), name: 'Anna Lind', email: 'anna@demo.example' };
const api = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x'); res.setHeader('Content-Type', 'application/json');
  if (url.pathname === '/v1/categories') return res.end(JSON.stringify({ items: [{ slug: 'tools', name: 'Tools' }] }));
  if (url.pathname === '/v1/catalogue') return res.end(JSON.stringify({ items: [listing], total: 1, nextOffset: null, cities: ['Malmö'], nextAvailable: {}, ranking: { source: 'none', completedRentals: 0 } }));
  if (url.pathname === '/v1/listings') return res.end(JSON.stringify({ items: [listing], total: 1 }));
  if (url.pathname.startsWith('/v1/listings/')) return res.end(JSON.stringify(listing));
  res.statusCode = 404; res.end('{"error":{"code":"not_found","message":"mock"}}');
});
let fails = 0; const ok = (c, m) => { console.log((c ? 'ok   ' : 'FAIL ') + m); if (!c) fails++; };
const measure = (el) => {
  const parse = (s) => { const m = s.match(/rgba?\(([^)]+)\)/); if (!m) return [0, 0, 0, 0]; const p = m[1].split(/[ ,\/]+/).filter(Boolean).map(Number); return [p[0], p[1], p[2], p[3] ?? 1]; };
  let opacity = 1; for (let e = el; e; e = e.parentElement) opacity *= Number(getComputedStyle(e).opacity);
  let bg = [255, 255, 255]; const chain = []; for (let e = el; e; e = e.parentElement) chain.push(e);
  for (const e of chain.reverse()) { const c = parse(getComputedStyle(e).backgroundColor); if (c[3] > 0) bg = bg.map((v, i) => v * (1 - c[3]) + c[i] * c[3]); }
  const f = parse(getComputedStyle(el).color); const fg = f.slice(0, 3).map((v, i) => v * f[3] + bg[i] * (1 - f[3]));
  const lum = (c) => { const [r, g, b] = c.map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
  const [a, b] = [lum(fg), lum(bg)].sort((x, y) => y - x);
  return { ratio: (a + 0.05) / (b + 0.05), opacity };
};
(async () => {
  await new Promise((r) => api.listen(Number(apiPort), '127.0.0.1', r));
  const dev = spawn(process.execPath, [path.join(root, 'node_modules/next/dist/bin/next'), 'dev', '--hostname', '127.0.0.1', '--port', String(port)], { cwd: __dirname + '/..', env: { ...process.env, API_BASE_URL: `http://127.0.0.1:${apiPort}`, NEXT_TELEMETRY_DISABLED: '1' }, stdio: 'ignore' });
  let browser;
  const pages = [['catalogue', '/'], ['catalogue-filters', '/'], ['catalogue-ai', '/'], ['create', '/create'], ['account', '/account'], ['listing', `/listings/${listing.id}`], ['swish', '/swish']];
  const seen = new Map();
  try {
    for (let i = 0; i < 90; i++) { try { if ((await fetch(base + '/healthz')).status) break; } catch { await new Promise((r) => setTimeout(r, 1000)); } }
    browser = await chromium.launch({ executablePath: process.env.CHROME_PATH, headless: true });
    for (const theme of ['light', 'dark']) for (const [vp, width] of [['desktop1280', 1280], ['phone390', 390]]) for (const [pname, url] of pages) {
      const phone = width < 600;
      const ctx = await browser.newContext({ viewport: { width, height: 844 }, colorScheme: theme, hasTouch: phone, isMobile: phone });
      await ctx.route('**/*', (route) => {
        const u = new URL(route.request().url()); if (u.origin !== base) return route.abort('blockedbyclient');
        if (u.pathname === '/api/market/auth/session') return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ user }) });
        const j = (v) => route.fulfill({ contentType: 'application/json', body: JSON.stringify(v) });
        if (/\/availability$/.test(u.pathname)) return j({ listingId: listing.id, owner: { id: owner.id, name: owner.name }, blocked: [], today: '2026-11-28', maxDate: '2027-11-28', checkoutAvailable: true, checkoutMaxTotalSek: 5000 });
        if (u.pathname === '/api/market/bookings') return j({ items: [] });
        if (u.pathname.startsWith('/api/market/') || u.pathname.startsWith('/api/swish/')) return route.fulfill({ status: 404, contentType: 'application/json', body: '{"error":{"code":"mock","message":"mock"}}' });
        return route.continue();
      });
      const page = await ctx.newPage();
      await page.goto(base + url, { waitUntil: 'networkidle', timeout: 120000 }).catch(() => {});
      await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme);
      await page.waitForTimeout(500);
      // Tips in closed (inert/hidden) UI are legitimately unreachable: open the filters panel / AI search first.
      if (pname === 'catalogue-filters') { await page.locator('[aria-controls="catalogue-filters"]').first().click(); await page.waitForTimeout(700); }
      if (pname === 'catalogue-ai') { await page.locator('button[aria-label="AI search"]:visible').first().click(); await page.waitForTimeout(900); }
      const labels = await page.evaluate(() => [...document.querySelectorAll('button[aria-describedby]')].filter((b) => document.getElementById(b.getAttribute('aria-describedby'))?.getAttribute('role') === 'tooltip').map((b) => b.getAttribute('aria-label')));
      seen.set(`${pname}`, Math.max(seen.get(pname) ?? 0, labels.length));
      const tag = `${theme} ${vp} ${pname}`;
      if (!labels.length && theme === 'light' && vp === 'desktop1280') console.log(`info: ${pname} h1/main: ${(await page.evaluate(() => (document.querySelector('h1,h2')?.textContent ?? '') + ' | ' + (document.querySelector('main')?.innerText ?? '').slice(0, 160).replace(/\n/g, ' / '))).trim()}`);
      for (const label of labels) {
        for (const mode of phone ? ['tap'] : ['hover', 'keyboard']) {
          const btn = page.locator(`button[aria-label=${JSON.stringify(label)}]`).first();
          await btn.scrollIntoViewIfNeeded();
          const reachable = await btn.evaluate((b) => { const r = b.getBoundingClientRect(); const e = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return !!e && b.contains(e); });
          if (!reachable) {
            // Closed (inert) panels legitimately hide their tips; once the panel is opened the icon MUST be reachable.
            const mustReach = (pname === 'catalogue-filters' && label === 'About location') || (pname === 'catalogue-ai' && label === 'What to include');
            ok(!mustReach, `${tag} "${label}" ${mustReach ? 'is covered although its panel is open' : 'is in closed UI; skipped'}`); break;
          }
          const tid = await btn.getAttribute('aria-describedby'); const tip = page.locator('#' + tid.replace(/:/g, '\\:'));
          if (mode === 'tap') await btn.tap(); else if (mode === 'hover') await btn.hover(); else { await page.mouse.move(2, 2); await page.evaluate(() => document.activeElement?.blur()).catch(() => {}); await page.waitForTimeout(350); await btn.focus(); }
          await tip.waitFor({ state: 'visible', timeout: 3000 }).catch(() => {});
          await page.waitForTimeout(350);
          const visible = await tip.isVisible();
          const r = await page.evaluate(({ tid, src }) => {
            const tip = document.getElementById(tid); const m = eval(`(${src})`);
            // Inject a nested strong, link and paragraph to prove descendants are pinned too.
            const probe = document.createElement('div'); probe.innerHTML = '<p>Probe <a href="#x">link</a> <strong>bold</strong> <span>span</span></p>'; tip.appendChild(probe);
            const els = [tip, ...tip.querySelectorAll('*')]; const all = els.map((e) => m(e));
            probe.remove();
            return { min: Math.min(...all.map((x) => x.ratio)), op: Math.min(...all.map((x) => x.opacity)), fs: parseFloat(getComputedStyle(tip).fontSize), r: tip.getBoundingClientRect().toJSON() };
          }, { tid, src: measure.toString() });
          ok(visible && r.min >= 4.5 && r.op === 1 && r.fs >= 14 && r.r.left >= 0 && r.r.right <= width, `${tag} [${mode}] "${label}": min contrast ${r.min.toFixed(2)}:1 incl. nested a/strong/span, font ${r.fs}px, in viewport`);
          if (shots && mode !== 'keyboard' && labels.indexOf(label) === 0) await page.screenshot({ path: `${shots}/${theme}-${vp}-${pname}-${mode}.png` });
          if (mode === 'tap') await page.touchscreen.tap(2, 2); await page.mouse.move(2, 2); await page.evaluate(() => document.activeElement?.blur()).catch(() => {}); await page.waitForTimeout(350);
        }
      }
      // New nav / gradient sanity: header links stay readable and the page has no tooltip leakage into them.
      const nav = await page.evaluate((src) => { const m = eval(`(${src})`); const a = document.querySelector('nav[aria-label="Main"] a'); return a ? m(a).ratio : null; }, measure.toString());
      if (nav !== null) ok(nav >= 4.5, `${tag}: header nav link contrast ${nav.toFixed(2)}:1 unaffected`);
      await ctx.close();
    }
    for (const [p, n] of seen) console.log(`info: ${p}: ${n} InfoTip(s) rendered in the mocked fixture`);
    ok(seen.get('catalogue') > 0 && seen.get('create') > 0, 'catalogue and create exercised at least one tip each');
    ok(seen.get('catalogue-filters') > 1 && seen.get('catalogue-ai') > 1, 'filters panel (About location) and AI search (What to include) tips rendered once opened');
  } finally { await browser?.close(); dev.kill('SIGTERM'); await new Promise((r) => api.close(r)); }
  process.exit(fails ? 1 : 0);
})();
