// Real-browser QA for InfoTip: hover/focus/tap, Escape inside a modal dialog, top layer, viewport bounds,
// no form submit / card navigation, reduced motion. Self-contained fixture bundled with esbuild; no server.
// Run: node apps/web/qa/info-tip.cjs   (env PLAYWRIGHT_CORE, CHROME override the defaults)
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const esbuild = require('esbuild');
const { chromium } = require(process.env.PLAYWRIGHT_CORE || '/private/tmp/dominique-qa.oA3SuV/node_modules/playwright-core');
const CHROME = process.env.CHROME || '/Users/dominiquepersson/Library/Caches/ms-playwright/chromium-1243/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing';
const web = path.resolve(__dirname, '..');

const LONG = 'Your Swish test payment funds the request. The owner then has 24 hours to approve; if they decline or do not answer, the full amount is refunded automatically. Averyveryverylongunbrokenwordthatmustwrapinsidethetooltipwithoutoverflowing.';
const entry = `
import { createRoot } from "react-dom/client";
import { InfoTip } from ${JSON.stringify(path.join(web, 'components/info-tip.tsx'))};
window.__submits = 0; window.__cardClicks = 0;
function App() {
  return <main style={{ padding: 24 }}>
    <p id="plain">Payment <InfoTip label="About payment">${LONG}</InfoTip></p>
    <form id="f" onSubmit={(e) => { e.preventDefault(); window.__submits++; }}>
      <label>Name <input name="n" /></label> <InfoTip label="About form">Form note.</InfoTip>
    </form>
    <a id="card" href="#navigated" onClick={() => { window.__cardClicks++; }} style={{ display: "block", overflow: "hidden", height: 60, borderRadius: 26, background: "var(--surface)" }}>
      Card <InfoTip label="About card">Card note.</InfoTip>
    </a>
    <div style={{ position: "absolute", right: 16, top: 300 }}><InfoTip label="About edge">${LONG}</InfoTip></div>
    <button id="openDialog" type="button" onClick={() => document.getElementById("dlg").showModal()}>Open dialog</button>
    <dialog id="dlg" style={{ overflow: "hidden", width: 300, height: 200, transform: "translateY(0px)" }}>
      <div style={{ overflow: "auto", height: 120 }}>Inside dialog <InfoTip label="About dialog">${LONG}</InfoTip></div>
    </dialog>
  </main>;
}
createRoot(document.getElementById("root")).render(<App />);
`;

async function bundle() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'infotip-qa-'));
  const file = path.join(dir, 'entry.tsx');
  fs.writeFileSync(file, entry);
  const out = await esbuild.build({ entryPoints: [file], bundle: true, write: false, outdir: dir, jsx: 'automatic', format: 'iife',
    loader: { '.module.css': 'local-css', '.css': 'css' }, define: { 'process.env.NODE_ENV': '"production"' }, nodePaths: [path.join(web, 'node_modules'), path.resolve(web, '../../node_modules')], logLevel: 'error' });
  fs.rmSync(dir, { recursive: true, force: true });
  const js = out.outputFiles.find((f) => f.path.endsWith('.js')).text;
  const css = out.outputFiles.find((f) => f.path.endsWith('.css'))?.text ?? '';
  const tokens = fs.readFileSync(path.join(web, 'app/design-system/tokens.css'), 'utf8');
  return `<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><style>${tokens}\n${css}\nbody{margin:0;background:var(--bg);font-family:sans-serif}</style></head><body><div id="root"></div><script>${js}</script></body></html>`;
}

const results = [];
const check = (name, ok, detail = '') => { results.push({ name, ok: !!ok, detail }); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ' ' + detail : ''}`); };

(async () => {
  const html = await bundle();
  const browser = await chromium.launch({ executablePath: CHROME, headless: true });
  try {
    // Desktop
    {
      const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
      const page = await ctx.newPage();
      const errors = []; page.on('pageerror', (e) => errors.push(e.message)); page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
      await page.setContent(html); await page.waitForSelector('button[aria-label="About payment"]');
      const btn = page.getByRole('button', { name: 'About payment' });
      const tipOf = async (b) => page.locator('#' + (await b.getAttribute('aria-describedby')).replace(/:/g, '\\:'));
      const tip = await tipOf(btn);
      const box = await btn.boundingBox();
      check('hit area is 44px', Math.round(box.width) === 44 && Math.round(box.height) === 44, JSON.stringify(box));
      const svg = await btn.locator('svg').boundingBox();
      check('visual icon is 20px', Math.round(svg.width) === 20, JSON.stringify(svg));
      check('hidden initially', !(await tip.isVisible()));
      check('no title attribute', (await btn.getAttribute('title')) === null);
      await page.mouse.move(box.x + 22, box.y + 22);
      await tip.waitFor({ state: 'visible', timeout: 1000 });
      check('hover opens', await tip.isVisible());
      check('rendered in top layer', await tip.evaluate((el) => el.matches(':popover-open')));
      const tb = await tip.boundingBox();
      check('long text wraps within 320px', tb.width <= 320.5, `w=${tb.width}`);
      // Move onto the tooltip through the gap: it must stay open.
      await page.mouse.move(box.x + 22, tb.y + 4, { steps: 4 });
      await page.waitForTimeout(400);
      check('pointer can move onto tooltip', await tip.isVisible());
      await page.mouse.move(5, 790); await page.waitForTimeout(400);
      check('leaving closes after delay', !(await tip.isVisible()));

      // Click pins; outside click closes.
      await btn.click(); await page.mouse.move(5, 790); await page.waitForTimeout(400);
      check('click pins open', await tip.isVisible());
      await page.mouse.click(600, 700);
      check('outside click closes', !(await tip.isVisible()));

      // Keyboard focus + Escape.
      await page.locator('#plain').click({ position: { x: 2, y: 2 } });
      await page.keyboard.press('Tab');
      check('keyboard focus lands on button', await btn.evaluate((el) => el === document.activeElement));
      check('focus opens', await tip.isVisible());
      await page.keyboard.press('Escape');
      check('Escape dismisses', !(await tip.isVisible()));
      await page.keyboard.press('Tab');
      check('blur closes / focus moves on', !(await tip.isVisible()));

      // Form: no submit; Enter on the button does not submit.
      const formBtn = page.getByRole('button', { name: 'About form' });
      await formBtn.click(); await formBtn.press('Enter'); await page.locator('input[name=n]').click();
      check('no accidental form submit', (await page.evaluate(() => window.__submits)) === 0);

      // Card link: no navigation, no card click handler.
      const cardBtn = page.getByRole('button', { name: 'About card' });
      const cardTip = await tipOf(cardBtn);
      await cardBtn.click();
      check('card tip opens despite overflow:hidden ancestor', await cardTip.isVisible());
      const cardTipBox = await cardTip.boundingBox(); const cardBox = await page.locator('#card').boundingBox();
      check('card tip not clipped (extends past card)', cardTipBox.y + cardTipBox.height > cardBox.y + cardBox.height);
      await cardTip.click();
      check('clicking tooltip text keeps it open', await cardTip.isVisible());
      check('no ancestor card navigation', !page.url().includes('#navigated') && (await page.evaluate(() => window.__cardClicks)) === 0);
      await page.mouse.click(600, 700);

      // Unique ids.
      const ids = await page.locator('[role=tooltip]').evaluateAll((els) => els.map((e) => e.id));
      check('unique tooltip ids', new Set(ids).size === ids.length && ids.length === 5, ids.join(','));

      // Dialog: top layer above modal, Escape closes tip but not dialog.
      await page.locator('#openDialog').click();
      const dBtn = page.getByRole('button', { name: 'About dialog' });
      const dTip = await tipOf(dBtn);
      await dBtn.click();
      await dTip.waitFor({ state: 'visible' });
      const db = await dTip.boundingBox();
      const top = await page.evaluate(({ x, y, id }) => { const el = document.elementFromPoint(x, y); return !!el && !!el.closest('#' + CSS.escape(id)); }, { x: db.x + db.width / 2, y: db.y + db.height - 4, id: await dBtn.getAttribute('aria-describedby') });
      check('dialog tip is topmost (not behind modal/clipped)', top);
      const dlgBox = await page.locator('#dlg').boundingBox();
      check("dialog tip extends outside clipped dialog", db.y + db.height > dlgBox.y + dlgBox.height || db.x < dlgBox.x || db.x + db.width > dlgBox.x + dlgBox.width, JSON.stringify({ db, dlgBox }));
      await page.keyboard.press('Escape');
      check('Escape closes tip only', !(await dTip.isVisible()) && (await page.locator('#dlg').evaluate((d) => d.open)));
      await page.keyboard.press('Escape');
      check('second Escape closes dialog', !(await page.locator('#dlg').evaluate((d) => d.open)));

      check('no console/page errors', errors.length === 0, errors.join(' | '));
      await ctx.close();
    }
    // Mobile, touch
    {
      const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, reducedMotion: 'reduce' });
      const page = await ctx.newPage();
      await page.setContent(html); await page.waitForSelector('button[aria-label="About edge"]');
      const btn = page.getByRole('button', { name: 'About edge' });
      const tip = page.locator('#' + (await btn.getAttribute('aria-describedby')).replace(/:/g, '\\:'));
      await btn.tap();
      await tip.waitFor({ state: 'visible', timeout: 1000 });
      check('mobile tap opens', await tip.isVisible());
      const tb = await tip.boundingBox();
      check('mobile tip inside viewport', tb.x >= 7.5 && tb.x + tb.width <= 382.5 && tb.y >= 0 && tb.y + tb.height <= 844, JSON.stringify(tb));
      check('reduced motion: no animation', (await tip.evaluate((el) => getComputedStyle(el).animationName)) === 'none');
      await page.waitForTimeout(400);
      check('tap stays open (not hover-dependent)', await tip.isVisible());
      await btn.tap();
      check('second tap closes', !(await tip.isVisible()));
      await btn.tap(); await page.touchscreen.tap(20, 700);
      check('tap outside closes', !(await tip.isVisible()));
      // Dialog on mobile
      await page.locator('#openDialog').tap();
      const dBtn = page.getByRole('button', { name: 'About dialog' });
      const dTip = page.locator('#' + (await dBtn.getAttribute('aria-describedby')).replace(/:/g, '\\:'));
      await dBtn.tap(); await dTip.waitFor({ state: 'visible' });
      const db = await dTip.boundingBox();
      check('mobile dialog tip inside viewport', db.x >= 7.5 && db.x + db.width <= 382.5 && db.y + db.height <= 844, JSON.stringify(db));
      check('mobile dialog still open', await page.locator('#dlg').evaluate((d) => d.open));
      await ctx.close();
    }
  } finally { await browser.close(); }
  const failed = results.filter((r) => !r.ok);
  console.log(`${results.length - failed.length}/${results.length} passed`);
  process.exit(failed.length ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
