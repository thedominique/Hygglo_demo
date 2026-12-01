/* Computed-style tooltip contrast QA against the real app (next dev) with a local mocked API.
 * QA_PORT=4620 API_PORT=4621 PLAYWRIGHT_MODULE=... CHROME_PATH=... node apps/web/qa/tooltip-contrast.cjs */
const http = require('node:http'), path = require('node:path'), fs = require('node:fs');
const { spawn } = require('node:child_process');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright-core');
const root = path.resolve(__dirname, '../../..');
const port = process.env.QA_PORT || 4620, apiPort = process.env.API_PORT || 4621, base = `http://127.0.0.1:${port}`;
const shots = process.env.QA_SHOTS; if (shots) fs.mkdirSync(shots, { recursive: true });
const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const listings = [{ id: id(10), title: 'Drill', description: 'Fictional drill', city: 'Malmö', category: 'tools', dailyPriceSek: 20, owner: { id: id(3), name: 'Owner' } }];
const api = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x'); res.setHeader('Content-Type', 'application/json');
  if (url.pathname === '/v1/categories') return res.end(JSON.stringify({ items: [{ slug: 'tools', name: 'Tools' }] }));
  if (url.pathname === '/v1/catalogue') return res.end(JSON.stringify({ items: listings, total: 1, nextOffset: null, cities: ['Malmö'], nextAvailable: {}, ranking: { source: 'none', completedRentals: 0 } }));
  res.statusCode = 404; res.end('{}');
});
let fails = 0; const ok = (c, m) => { console.log((c ? 'ok   ' : 'FAIL ') + m); if (!c) fails++; };
// Effective colours: walk ancestors multiplying opacity, composite translucent backgrounds over the chain.
const measure = (el) => {
  const parse = (s) => { const m = s.match(/rgba?\(([^)]+)\)/); if (!m) return [0, 0, 0, 0]; const p = m[1].split(/[ ,\/]+/).filter(Boolean).map(Number); return [p[0], p[1], p[2], p[3] ?? 1]; };
  let opacity = 1; for (let e = el; e; e = e.parentElement) opacity *= Number(getComputedStyle(e).opacity);
  let bg = [255, 255, 255]; const chain = []; for (let e = el; e; e = e.parentElement) chain.push(e);
  for (const e of chain.reverse()) { const c = parse(getComputedStyle(e).backgroundColor); if (c[3] > 0) bg = bg.map((v, i) => v * (1 - c[3]) + c[i] * c[3]); }
  const fg0 = parse(getComputedStyle(el).color); const fg = fg0.slice(0, 3).map((v, i) => v * fg0[3] + bg[i] * (1 - fg0[3]));
  const lum = (c) => { const [r, g, b] = c.map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
  const bgO = bg.map((v) => v * opacity + 255 * 0 * (1 - opacity)); // opacity < 1 reported separately
  const [a, b] = [lum(fg), lum(bg)].sort((x, y) => y - x);
  return { ratio: (a + 0.05) / (b + 0.05), opacity, fontSize: parseFloat(getComputedStyle(el).fontSize), bg: bg.map(Math.round).join() };
};
(async () => {
  await new Promise((r) => api.listen(Number(apiPort), '127.0.0.1', r));
  const dev = spawn(process.execPath, [path.join(root, 'node_modules/next/dist/bin/next'), 'dev', '--hostname', '127.0.0.1', '--port', String(port)], { cwd: __dirname + '/..', env: { ...process.env, API_BASE_URL: `http://127.0.0.1:${apiPort}`, NEXT_TELEMETRY_DISABLED: '1' }, stdio: 'ignore' });
  let browser;
  try {
    for (let i = 0; i < 90; i++) { try { if ((await fetch(base + '/healthz-probe')).status) break; } catch { await new Promise((r) => setTimeout(r, 1000)); } }
    browser = await chromium.launch({ executablePath: process.env.CHROME_PATH, headless: true });
    for (const theme of ['light', 'dark']) for (const [name, width] of [['desktop1280', 1280], ['phone390', 390]]) {
      const ctx = await browser.newContext({ viewport: { width, height: 844 }, colorScheme: theme, hasTouch: width < 600, isMobile: width < 600 });
      await ctx.addInitScript((t) => { try { localStorage.setItem('theme', t); localStorage.setItem('demo.theme', t); } catch {} }, theme);
      await ctx.route('**/*', (route) => { const u = new URL(route.request().url()); if (u.origin !== base) return route.abort('blockedbyclient'); if (u.pathname.startsWith('/api/') && u.pathname.endsWith('/auth/session')) return route.fulfill({ contentType: 'application/json', body: '{"user":null}' }); return route.continue(); });
      const page = await ctx.newPage();
      page.on('pageerror', (e) => console.log('pageerror', e.message));
      await page.goto(base + '/', { waitUntil: 'networkidle', timeout: 120000 });
      await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme);
      if (shots) await page.screenshot({ path: `${shots}/page-${theme}-${name}.png` });
      const btn = page.getByRole('button', { name: 'About sorting' });
      await btn.waitFor({ timeout: 15000 }); await btn.scrollIntoViewIfNeeded();
      const tip = page.locator('#' + (await btn.getAttribute('aria-describedby')).replace(/:/g, '\\:'));
      if (width < 600) await btn.tap(); else { await btn.focus(); }
      await tip.waitFor({ state: 'visible' }); await page.waitForTimeout(400);
      const m = await tip.evaluate(measure, undefined).catch(() => null) ?? await page.evaluate(`(${measure})(document.getElementById(${JSON.stringify(await tip.getAttribute('id'))}))`);
      const tag = `${theme} ${name} Sort by tip`;
      ok(m.ratio >= 4.5 && m.opacity === 1, `${tag}: contrast ${m.ratio.toFixed(2)}:1 opacity ${m.opacity} font ${m.fontSize}px bg rgb(${m.bg})`);
      const box = await tip.boundingBox();
      ok(box.x >= 0 && box.x + box.width <= width, `${tag}: inside viewport`);
      const btnColor = await btn.evaluate((el) => getComputedStyle(el).color);
      ok(!!btnColor, `${tag}: icon colour ${btnColor}`);
      if (shots) await page.screenshot({ path: `${shots}/sort-tip-${theme}-${name}.png` });
      await ctx.close();
    }
  } finally { await browser?.close(); dev.kill('SIGTERM'); await new Promise((r) => api.close(r)); }
  process.exit(fails ? 1 : 0);
})();
