// Loads globals.css in a fixture page; samples the highlight moving left->right, themes, widths, reduced motion.
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright-core');
const fs = require('fs'), path = require('path');
(async () => {
  const css = fs.readFileSync(path.join(__dirname, '../app/globals.css'), 'utf8');
  const b = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  const out = process.env.QA_OUT || '/tmp';
  for (const w of [390, 1280]) for (const theme of ['light', 'dark']) for (const rm of ['no-preference', 'reduce']) {
    const p = await b.newPage({ viewport: { width: w, height: 300 }, reducedMotion: rm });
    await p.setContent(`<html data-theme="${theme}"><style>${css}</style><body><div id=s class=hd-skeleton style="height:80px;width:${w - 40}px;margin:20px"></div></body></html>`);
    const pos = [];
    for (let i = 0; i < 6; i++) { pos.push(await p.$eval('#s', e => { const c = getComputedStyle(e); return [c.backgroundPositionX, c.animationName, e.getBoundingClientRect().height]; })); await p.waitForTimeout(250); if (i === 2) await p.screenshot({ path: `${out}/sk-${w}-${theme}-${rm}.png` }); }
    const xs = pos.map(x => parseFloat(x[0]));
    if (rm === 'reduce') { if (pos[0][1] !== 'none') throw new Error('animated under reduce'); }
    else { if (!(xs[0] > xs[3] || xs[1] > xs[4])) throw new Error('no movement ' + xs); if (pos.some(x => x[2] !== 80)) throw new Error('shift'); }
    console.log(w, theme, rm, pos.map(x => x[0]).join(' '));
    await p.close();
  }
  await b.close();
})().catch(e => { console.error(e); process.exit(1); });
