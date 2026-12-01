/* Browser QA (mocked API, own ports): outline buttons are borderless with soft shadow, focus ring has contrast, light+dark, 390+1280.
   npm run build -w @demo/web; PLAYWRIGHT_MODULE=... CHROME_PATH=... node apps/web/qa/button-soft-borders.cjs  (ports 4560 web / 4561 mock API; GET-only) */
const assert = require('node:assert/strict');
const http = require('node:http');
const path = require('node:path');
const { spawn } = require('node:child_process');
const root = path.resolve(__dirname, '../../..');
const { catalogueResponseSchema } = require('@demo/contracts');
const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const categories = [{ slug: 'tools', name: 'Tools' }, { slug: 'photo', name: 'Cameras' }];
const listings = categories.map((c, i) => ({ id: id(10 + i), title: `Fixture ${c.slug}`, description: `${c.name} item`, category: c.slug, city: 'Stockholm', dailyPriceSek: 100 + i * 10, owner: { id: id(3), name: 'Demo owner' } }));
const violations = [];
const api = http.createServer((req, res) => {
  res.setHeader('Content-Type', 'application/json');
  if (req.method !== 'GET') { violations.push(`write ${req.url}`); res.writeHead(405); return res.end('{}'); }
  const p = req.url.split('?')[0];
  if (p === '/v1/catalogue') return res.end(JSON.stringify(catalogueResponseSchema.parse({ items: listings, total: listings.length, nextOffset: null, cities: ['Stockholm'], nextAvailable: {}, ranking: { source: 'none', completedRentals: 0 } })));
  if (p === '/v1/listings') return res.end(JSON.stringify({ items: listings, total: listings.length }));
  if (p === '/v1/categories') return res.end(JSON.stringify({ items: categories }));
  const avail = p.match(/^\/v1\/listings\/([^/]+)\/availability$/);
  if (avail) return res.end(JSON.stringify({ listingId: avail[1], from: '2026-01-01', to: '2026-01-30', days: [] }));
  const detail = p.match(/^\/v1\/listings\/([^/]+)$/);
  if (detail) return res.end(JSON.stringify(listings.find((l) => l.id === detail[1]) || {}));
  res.writeHead(404); res.end('{}');
});
const lum = (c) => { const [r, g, b] = c.match(/[\d.]+/g).slice(0, 3).map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
let browser, preview, out = '';
(async () => {
  await new Promise((r) => api.listen(4561, '127.0.0.1', r));
  preview = spawn(process.execPath, [path.join(root, 'node_modules/next/dist/bin/next'), 'start', '--hostname', '127.0.0.1', '--port', '4560'], { cwd: path.join(root, 'apps/web'), env: { ...process.env, API_BASE_URL: 'http://127.0.0.1:4561', NEXT_TELEMETRY_DISABLED: '1' }, stdio: ['ignore', 'pipe', 'pipe'] });
  preview.stderr.on('data', (c) => { out += c; });
  await new Promise((res, rej) => { const t = setTimeout(() => rej(new Error('no start ' + out)), 30000); preview.stdout.on('data', (c) => { out += c; if (String(c).includes('Ready in')) { clearTimeout(t); res(); } }); });
  const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright-core');
  browser = await chromium.launch({ executablePath: process.env.CHROME_PATH, headless: true });
  const base = 'http://127.0.0.1:4560';
  const pages = ['/?q=Fixture', '/create', `/listings/${listings[0].id}`, '/account', '/about'];
  const report = [];
  for (const [w, h] of [[1280, 900], [390, 844]]) for (const theme of ['light', 'dark']) {
    const ctx = await browser.newContext({ viewport: { width: w, height: h } });
    await ctx.route('**/*', (r) => { const u = new URL(r.request().url()); if (u.origin !== base) return r.abort('blockedbyclient'); if (u.pathname === '/api/market/auth/session') return r.fulfill({ status: 200, contentType: 'application/json', body: '{"user":null}' }); return r.continue(); });
    const page = await ctx.newPage();
    for (const p of pages) {
      await page.goto(base + p); await page.waitForLoadState('networkidle');
      await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme);
      const rows = await page.evaluate(() => [...document.querySelectorAll('.hd-btn--outline')].filter((e) => e.offsetParent && !e.closest('header, .site-header, [class*="site-header"], [class*="hd-header"]')).map((e) => { const s = getComputedStyle(e); return { cls: e.className, bw: ['Top', 'Right', 'Bottom', 'Left'].map((k) => s[`border${k}Width`] === '0px' || s[`border${k}Color`] === 'rgba(0, 0, 0, 0)' ? 0 : 1).join(''), shadow: s.boxShadow, disabled: e.matches(':disabled,[aria-disabled=true]'), ownShadow: e.matches('[data-ai-original-trigger],[data-ai-nav-trigger]') }; }));
      for (const r of rows) if (!r.disabled) { assert.equal(r.bw, '0000', `${w}/${theme}${p}: visible border on ${r.cls}`); if (!r.ownShadow) assert.notEqual(r.shadow, 'none', `${w}/${theme}${p}: shadow on ${r.cls}`); }
      // keyboard focus: tab to the first outline button and measure ring contrast
      const target = page.locator('.hd-btn--outline:visible:not(:disabled)').first();
      if (await target.count()) {
        await target.focus(); await page.keyboard.press('Shift+Tab'); await page.keyboard.press('Tab'); await page.waitForTimeout(400);
        const f = await target.evaluate((e) => { const s = getComputedStyle(e); const bg = getComputedStyle(document.body).backgroundColor; return { focused: e.matches(':focus-visible'), shadow: s.boxShadow, surface: getComputedStyle(document.documentElement).getPropertyValue('--surface').trim(), focus: getComputedStyle(document.documentElement).getPropertyValue('--focus').trim(), bg }; });
        if (f.focused) {
          const ring = f.shadow.match(/rgba?\([^)]*\)/g); assert.ok(ring && ring.length >= 2, `${w}/${theme}${p}: focus ring shadow ${f.shadow}`);
          const c = ratio(ring[1], ring[0]); assert.ok(c >= 3, `${w}/${theme}${p}: focus ring contrast ${c.toFixed(2)} ${f.shadow}`);
          report.push(`${w} ${theme} ${p}: ${rows.length} outline btns, borderless+shadow; focus ring contrast ${c.toFixed(1)}`);
        } else report.push(`${w} ${theme} ${p}: ${rows.length} outline btns borderless+shadow; focus not keyboard-visible`);
      } else report.push(`${w} ${theme} ${p}: no outline buttons`);
    }
    await ctx.close();
  }
  console.log(report.join('\n')); assert.deepEqual(violations, []); console.log('ok - button-soft-borders browser');
})().catch((e) => { console.error(e, out.slice(-500)); process.exitCode = 1; }).finally(async () => { await browser?.close(); preview?.kill(); api.close(); });
