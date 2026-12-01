/* Focused browser check of keepInputVisible outside a dialog (window scroll and scroll-parent). Neutral fixture, no server.
 * Keyboard is emulated by a fake window.visualViewport. PLAYWRIGHT_MODULE=... CHROME_PATH=... node apps/web/qa/keep-input-visible-inline.cjs */
const assert = require('node:assert/strict');
const path = require('node:path');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright-core');
const esbuild = require('esbuild');
(async () => {
  const code = esbuild.buildSync({ entryPoints: [path.join(__dirname, '../components/keep-input-visible.ts')], bundle: true, format: 'iife', globalName: 'K', write: false }).outputFiles[0].text;
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH, headless: true });
  let failed = 0;
  for (const mode of ['window', 'parent']) {
    const page = await (await browser.newContext({ viewport: { width: 390, height: 800 }, isMobile: true, hasTouch: true })).newPage();
    const fake = () => { const t = new EventTarget(); const vv = Object.assign(t, { width: innerWidth, height: innerHeight, offsetTop: 0, offsetLeft: 0, scale: 1 }); Object.defineProperty(window, 'visualViewport', { value: vv }); window.__kb = h => { vv.height = innerHeight - h; vv.dispatchEvent(new Event('resize')); }; };
    const inner = '<div style="height:520px">top</div><input id="i" style="height:40px;width:300px"><div style="height:900px">rest</div>';
    await page.setContent(`<head><meta name="viewport" content="width=device-width,initial-scale=1"></head><body style="margin:0">${mode === 'parent' ? `<div id="sc" style="height:700px;overflow-y:auto">${inner}</div>` : inner}</body>`);
    await page.evaluate(fake); await page.addScriptTag({ content: code });
    try {
      await page.evaluate(() => { window.__stop = K.keepInputVisible(document.getElementById('i')); document.getElementById('i').focus({ preventScroll: true }); window.__kb(340); });
      await page.waitForFunction(() => document.getElementById('i').getBoundingClientRect().bottom <= visualViewport.height - 16 + 1);
      const r = await page.evaluate(() => ({ b: document.getElementById('i').getBoundingClientRect().bottom, vvh: visualViewport.height, y: scrollY, sc: document.getElementById('sc')?.scrollTop ?? null }));
      assert(mode === 'window' ? r.y > 0 : r.sc > 0 && r.y === 0, JSON.stringify(r));
      await page.evaluate(() => window.__stop());
      console.log('PASS', mode, JSON.stringify(r));
    } catch (e) { failed++; console.log('FAIL', mode, e.message.slice(0, 300)); }
  }
  await browser.close(); process.exit(failed ? 1 : 0);
})();
