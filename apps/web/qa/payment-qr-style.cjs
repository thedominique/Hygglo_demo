/* Decodes the ACTUAL styled PNG (canvas -> PNG data URL in Chrome) with jsqr+pngjs, light/dark/reduced-motion, 280/320/390/1280 widths.
 * PLAYWRIGHT_MODULE JSQR_MODULE PNGJS_MODULE CHROME_PATH env as in qr-checkout.cjs. Static local page, no network. OUT_DIR for screenshots. */
const assert = require('node:assert/strict'); const path = require('node:path'); const fs = require('node:fs'); const crypto = require('node:crypto');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright-core'); const jsQR = require(process.env.JSQR_MODULE || 'jsqr'); const { PNG } = require(process.env.PNGJS_MODULE || 'pngjs');
const esbuild = require(require.resolve('esbuild', { paths: [path.resolve(__dirname, '../../..')] }));
const out = process.env.OUT_DIR || fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'qr-style-'));
(async () => {
  const contents = `import QRCode from "qrcode"; import { renderPaymentQrPng } from ${JSON.stringify(path.resolve(__dirname, '../lib/payment-qr-style.ts'))}; (window as any).make = (l: string) => renderPaymentQrPng(QRCode, l);`;
  const js = (await esbuild.build({ stdin: { contents, resolveDir: path.resolve(__dirname, '..'), loader: 'ts' }, bundle: true, write: false, format: 'iife', platform: 'browser', absWorkingDir: path.resolve(__dirname, '..') })).outputFiles[0].text;
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' });
  const origins = ['https://dominique-hygglo-demo.fly.dev', 'https://a-very-long-preview-branch-name-for-dense-codes.dominique-hygglo-demo.fly.dev'];
  let n = 0;
  for (const scheme of ['light', 'dark']) for (const w of [320, 390, 1280]) for (const dpr of [1, 2, 3]) {
    const ctx = await browser.newContext({ viewport: { width: w, height: 800 }, colorScheme: scheme, reducedMotion: 'reduce', deviceScaleFactor: dpr }); const page = await ctx.newPage();
    const mark = fs.readFileSync(path.resolve(__dirname, '../public/integrations/swish-primary-light.svg'));
    await page.route('https://qa.test/**', r => r.request().url().endsWith('.svg') ? r.fulfill({ contentType: 'image/svg+xml', body: mark }) : r.fulfill({ contentType: 'text/html', body: '<body></body>' }));
    await page.goto('https://qa.test/'); await page.setContent('<body style="margin:0;background:' + (scheme === 'dark' ? '#111' : '#fff') + '"><img id="q" style="display:block;width:min(280px,100%);height:auto;margin:16px"></body>'); await page.addScriptTag({ content: js });
    for (let i = 0; i < (process.env.N||6); i++) {
      const link = `${origins[i % 2]}/pay#token=${crypto.randomBytes(32).toString('hex')}`;
      const url = await page.evaluate(l => window.make(l), link); assert.match(url, /^data:image\/png;base64,/);
      const png = PNG.sync.read(Buffer.from(url.split(',')[1], 'base64')); const r = jsQR(new Uint8ClampedArray(png.data), png.width, png.height, { inversionAttempts: 'dontInvert' });
      if (process.env.COUNT) { if (i===0) fs.writeFileSync(path.join(out, `raw-${scheme}-${w}-x${dpr}.png`), Buffer.from(url.split(",")[1], "base64")); globalThis.f = (globalThis.f || 0) + (r && r.data === link ? 0 : 1); globalThis.t = (globalThis.t || 0) + 1; continue; } assert.equal(r && r.data, link, `PNG decode ${scheme} ${w} x${dpr} #${i}`);
      await page.evaluate(u => { document.getElementById('q').src = u; }, url); await page.waitForFunction(() => document.getElementById('q').complete);
      const shot = await page.screenshot(); const sp = PNG.sync.read(shot);
      const box = await page.locator('#q').boundingBox(); assert.ok(box.width <= 280.5 && box.width <= w);
      if (i < 2) { fs.writeFileSync(path.join(out, `qr-${scheme}-${w}-x${dpr}-${i}.png`), shot);
        const crop = await page.screenshot({ clip: box }); const cp = PNG.sync.read(crop);
        const rr = jsQR(new Uint8ClampedArray(cp.data), cp.width, cp.height, { inversionAttempts: 'dontInvert' }); assert.equal(rr && rr.data, link, `screenshot decode ${scheme} ${w} x${dpr} (${Math.round(box.width)}px)`); }
      n++;
    }
    await ctx.close();
  }
  await browser.close(); if (process.env.COUNT) console.log('fail', globalThis.f, '/', globalThis.t); console.log(`payment-qr-style: ${n} PNG decodes + screenshots OK; ${out}`);
})().catch(e => { console.error(e); process.exit(1); });
