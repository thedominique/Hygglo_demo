/* Profile city card QA (fixtures only). Start Next on 127.0.0.1:4850, then:
 * QA_BASE=http://127.0.0.1:4850 [QA_OUTPUT=dir] PLAYWRIGHT_MODULE=... CHROME_PATH=... node apps/web/qa/profile-location-dark.cjs
 * Sets data-theme='dark' AFTER load, measures computed colours (>=4.5:1) in both themes, and checks that a
 * malformed /profile-location response shows only a short message. */
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright-core');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const base = process.env.QA_BASE || 'http://127.0.0.1:4850';
assert(['127.0.0.1', 'localhost'].includes(new URL(base).hostname));
const out = process.env.QA_OUTPUT || path.join(os.tmpdir(), 'profile-location-qa');
fs.mkdirSync(out, { recursive: true });
const anna = { id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', name: 'Anna Lind', email: 'anna@demo.example' };
const loc = { city: 'Stockholm', manualCity: 'Stockholm', deviceCity: 'Göteborg', source: 'manual', confidence: 'explicit', mismatch: true, evidenceCount: 0, cities: ['Stockholm', 'Göteborg'] };
const json = (route, data, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(data) });
(async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  try {
  for (const mode of ['valid', 'invalid']) for (const theme of ['light', 'dark']) {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 900 } });
    await ctx.route('**/api/**', async route => {
      const ep = new URL(route.request().url()).pathname.replace('/api/market', '');
      if (ep === '/auth/session') return json(route, { user: anna });
      if (ep === '/profile-location') return json(route, mode === 'valid' ? loc : { city: 42, source: 'bogus', secret: 'internal' });
      if (ep === '/wallet') return json(route, { balanceOre: 0, entries: [], payouts: [], payoutAvailable: true, maxPayoutOre: 100000 });
      return json(route, { items: [], total: 0 });
    });
    const page = await ctx.newPage();
    await page.goto(base + '/account', { waitUntil: 'load' });
    await page.evaluate(t => { document.documentElement.dataset.theme = t; }, theme);
    const card = page.locator('[data-tour="profile-location"]');
    await card.waitFor({ timeout: 20000 });
    await page.waitForTimeout(800);
    await card.scrollIntoViewIfNeeded();
    const m = await card.evaluate(el => {
      const rgb = c => c.match(/[\d.]+/g).slice(0, 3).map(Number);
      const lum = c => { const [r, g, b] = rgb(c).map(v => { v /= 255; return v <= .03928 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4; }); return .2126 * r + .7152 * g + .0722 * b; };
      const ratio = (a, b) => { const x = lum(a), y = lum(b); return (Math.max(x, y) + .05) / (Math.min(x, y) + .05); };
      const bgOf = n => { for (; n; n = n.parentElement) { const b = getComputedStyle(n).backgroundColor; if (!/rgba\(.*, 0\)|transparent/.test(b)) return b; } return 'rgb(255,255,255)'; };
      const out = {};
      for (const n of el.querySelectorAll('h2, p, label, select, button, strong')) {
        const cs = getComputedStyle(n); if (!n.textContent.trim() && n.tagName !== 'SELECT') continue;
        const key = `${n.tagName}.${n.className || ''}`.slice(0, 40);
        out[key] = Math.round(ratio(cs.color, bgOf(n)) * 100) / 100;
      }
      return { theme: document.documentElement.dataset.theme, card: getComputedStyle(el).backgroundColor, border: getComputedStyle(el).borderTopWidth, ratios: out, text: el.innerText };
    });
    assert.equal(m.theme, theme);
    const expectedBg = theme === 'dark' ? 'rgb(22, 22, 22)' : 'rgb(255, 255, 255)';
    assert.equal(m.card, expectedBg, `card bg ${theme}`); assert.equal(m.border, '0px');
    for (const [k, v] of Object.entries(m.ratios)) if (!/^BUTTON/.test(k)) assert(v >= 4.5, `${mode}/${theme} ${k} ${v}`);
    if (mode === 'invalid') {
      assert(m.text.includes('Could not load your city. Try again.'), m.text);
      assert(!/invalid_type|expected|issues|bogus|internal|\[\s*\{/.test(m.text), m.text);
    }
    await page.screenshot({ path: path.join(out, `${mode}-${theme}.png`) });
    console.log(mode, theme, 'ok', JSON.stringify(m.ratios));
    await ctx.close();
  }
  } finally { await browser.close(); }
})().catch(e => { console.error(e); process.exit(1); });
