/* Mock-only header QA (no live writes). QA_BASE=http://127.0.0.1:4624 PLAYWRIGHT_MODULE=... CHROME_PATH=... QA_SHOTS=/tmp/dir node apps/web/qa/header-transition.cjs */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright-core');
const base = process.env.QA_BASE || 'http://127.0.0.1:4624';
const shots = process.env.QA_SHOTS || '/tmp/header-qa'; fs.mkdirSync(shots, { recursive: true });
const rect = (page, sel) => page.locator(sel).first().evaluate(el => { const r = el.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; });

const fadeLog = [];
// Decode the screenshot in a blank page; red channel of the left gutter at y=2, mid fade and below the fade.
async function fadeTone(context, png, below) {
  const p = await context.newPage();
  try { return await p.evaluate(async ({ b64, below }) => { const img = new Image(); img.src = `data:image/png;base64,${b64}`; await img.decode(); const c = document.createElement('canvas'); c.width = img.width; c.height = img.height; const g = c.getContext('2d'); g.drawImage(img, 0, 0); const at = y => g.getImageData(3, Math.min(y, img.height - 1), 1, 1).data[0]; return { top: at(2), mid: at(Math.round(below / 2)), below: at(below) }; }, { b64: png.toString('base64'), below }); }
  finally { await p.close(); }
}
// Narrow phone: the roomier brand pill must not clip or push the page sideways.
async function narrow(browser, theme) {
  const context = await browser.newContext({ viewport: { width: 320, height: 700 } });
  const page = await context.newPage(); page.setDefaultTimeout(12000);
  await page.route('**/api/market/search/config', r => r.fulfill({ json: { aiAvailable: false } }));
  await page.addInitScript(t => { try { localStorage.setItem('theme', t); } catch {} }, theme);
  await page.goto(base); await page.evaluate(t => { document.documentElement.dataset.theme = t; }, theme);
  const logo = '[data-site-header] a[aria-label^="Dominique"]', l = await rect(page, logo), n = await rect(page, `${logo} .hd-logo__name`), m = await rect(page, '[data-site-header] .hd-header__menu');
  assert(l.x >= 0 && l.x + l.w <= m.x - 4 && n.x + n.w <= l.x + l.w - 16, `320px pill fits ${JSON.stringify({ l, n, m })}`);
  assert.equal(await page.locator(`${logo} .hd-logo__name`).evaluate(el => el.scrollWidth <= el.clientWidth + 1), true, '320px brand text not clipped');
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), 0, '320px no horizontal overflow');
  await page.screenshot({ path: `${shots}/320-${theme}-top.png`, clip: { x: 0, y: 0, width: 320, height: 140 } });
  console.log(`PASS header 320-${theme} pill=${Math.round(l.x)}..${Math.round(l.x + l.w)} menu=${Math.round(m.x)}`);
  await context.close();
}

async function check(browser, width, theme, motion) {
  const tag = `${width}-${theme}-${motion}`;
  const context = await browser.newContext({ viewport: { width, height: 844 }, reducedMotion: motion });
  const page = await context.newPage(); page.setDefaultTimeout(12000);
  await page.route('**/api/market/search/config', r => r.fulfill({ json: { aiAvailable: false } }));
  await page.route('**/api/market/search/assist', r => r.fulfill({ json: { mode: 'rules', message: 'ok', notice: 'mock', filters: { q: 'bike', category: '', city: '', startDate: '', endDate: '' }, missing: [] } }));
  await page.addInitScript(t => { try { localStorage.setItem('theme', t); } catch {} }, theme);
  await page.goto(base);
  await page.evaluate(t => { document.documentElement.dataset.theme = t; }, theme);
  await page.evaluate(() => { const d = document.createElement('div'); d.style.height = '2400px'; d.setAttribute('aria-hidden', 'true'); document.body.appendChild(d); }); // mock-fixture: API-less catalogue is shorter than the viewport
  const header = '[data-site-header]', logo = `${header} a[aria-label^="Dominique"]`, name = `${logo} .hd-logo__name`, nav = '[data-ai-nav-trigger]';
  const original = page.locator('[data-ai-original-trigger]');
  await page.waitForFunction(() => document.querySelectorAll('[data-ai-original-trigger]').length === 1 && document.querySelector('[data-ai-nav-trigger]'));
  const top = { header: await rect(page, header), logo: await rect(page, logo), mark: await rect(page, `${logo} .hd-logo__mark`) };
  const pad = await page.locator(logo).evaluate(el => { const c = getComputedStyle(el); return { l: parseFloat(c.paddingLeft), r: parseFloat(c.paddingRight) }; });
  assert(pad.r >= 20 && pad.l >= 16, `roomy logo pill at top ${JSON.stringify(pad)}`);
  const nameR = await rect(page, name), gap = nameR.x - (top.mark.x + top.mark.w), inset = top.mark.x - top.logo.x;
  assert(inset >= 15.5 && gap >= 15.5, `inner left padding ${inset}px and D/text gap ${gap}px`);
  assert(top.logo.x >= 0 && nameR.x + nameR.w <= top.logo.x + top.logo.w - 20, `brand text inside pill, not clipped ${JSON.stringify({ logo: top.logo, nameR })}`);
  assert.equal(await page.locator(name).evaluate(el => el.scrollWidth <= el.clientWidth + 1), true, 'brand text not clipped at top');
  assert.equal(await page.locator(name).evaluate(el => getComputedStyle(el).opacity), '1', 'brand text visible at top');
  assert.equal(await page.locator(header).getAttribute('data-scrolled'), 'false');
  const bg = await page.locator(header).evaluate(el => { const c = getComputedStyle(el, '::before'); return { bg: c.backgroundImage, pos: c.position, h: c.height, bgc: getComputedStyle(el).backgroundColor }; });
  assert(/gradient/.test(bg.bg) && bg.pos === 'absolute' && bg.bgc === 'rgba(0, 0, 0, 0)', `soft gradient scrim, header itself transparent ${JSON.stringify(bg)}`);
  const shot = await page.screenshot({ path: `${shots}/${tag}-1-top.png`, clip: { x: 0, y: 0, width, height: 140 } });
  // Visible darker fade: pixel at the very top (left gutter, beside the pills) is darker than the page background and the pill surface.
  const tone = await fadeTone(context, shot, top.header.h + 40 + 4);
  const pageBg = await page.evaluate(() => { const c = document.createElement('i'); c.style.color = 'var(--bg)'; document.body.append(c); const v = getComputedStyle(c).color.match(/\d+/g).map(Number); c.remove(); return v[0]; });
  const pill = await page.locator(logo).evaluate(el => +getComputedStyle(el).backgroundColor.match(/\d+/g)[0]);
  if (theme === 'light') assert(pageBg - tone.top >= 24 && tone.top < pill && tone.top < tone.mid && Math.abs(tone.below - pageBg) <= 2, `visible darker top fade ${JSON.stringify({ tone, pageBg, pill })}`);
  else assert(tone.top < pageBg && tone.top < pill, `darker top fade in dark ${JSON.stringify({ tone, pageBg, pill })}`);
  fadeLog.push(`${tag} top=${tone.top} mid=${tone.mid} below=${tone.below} bg=${pageBg} pill=${pill}`);
  // Draft + focus in the panel before the trigger handoff.
  await original.click();
  const input = page.locator('[data-ai-search-panel] textarea');
  const placeholder = await input.getAttribute('placeholder');
  await input.fill('Keep this draft'); await input.focus();
  await page.evaluate(() => { window.__in = document.querySelector('[data-ai-search-panel] textarea'); window.__samples = []; window.__nm = []; const n = document.querySelector('[data-site-header] .hd-logo__name'); const f = () => { const c = getComputedStyle(n); window.__nm.push({ w: n.getBoundingClientRect().width, o: +c.opacity }); window.__nr = requestAnimationFrame(f); }; f(); });
  const contentBefore = await page.evaluate(() => { const m = document.querySelector('main') || document.body; return m.getBoundingClientRect().top + scrollY; });
  // Scroll until the original trigger is gone; sample the nav trigger every frame.
  await page.evaluate(() => { const t = document.querySelector('[data-ai-nav-trigger]'); const s = () => { const c = getComputedStyle(t); window.__samples.push({ t: performance.now(), o: +c.opacity, tf: c.transform, h: document.querySelector('[data-site-header]').getBoundingClientRect().height }); window.__raf = requestAnimationFrame(s); }; s(); scrollTo({ top: 900, behavior: 'instant' }); });
  await page.waitForFunction(() => document.querySelector('[data-ai-nav-trigger]')?.dataset.visible === 'true');
  await page.waitForTimeout(motion === 'reduce' ? 60 : 110);
  await page.screenshot({ path: `${shots}/${tag}-2-mid.png`, clip: { x: 0, y: 0, width, height: 140 } });
  await page.waitForTimeout(700);
  await page.screenshot({ path: `${shots}/${tag}-3-scrolled.png`, clip: { x: 0, y: 0, width, height: 140 } });
  const samples = await page.evaluate(() => { cancelAnimationFrame(window.__raf); return window.__samples; });
  if (process.env.QA_DEBUG) console.log(samples.length, JSON.stringify(samples.slice(0, 12)));
  const nm = await page.evaluate(() => { cancelAnimationFrame(window.__nr); return window.__nm; });
  const frag = nm.filter(s => s.w < 40 && s.w > 0 && s.o > 0.05); assert.equal(frag.length, 0, `no clipped brand-text fragment while collapsing ${JSON.stringify(frag.slice(0, 3))}`);
  const mid = samples.filter(s => s.o > 0.02 && s.o < 0.98);
  if (motion === 'reduce') assert.equal(mid.length, 0, 'reduced motion: no intermediate opacity');
  else { assert(mid.length >= 4, `smooth fade has many intermediate frames (${mid.length})`); assert(mid.some(s => s.tf !== 'none'), 'translate/scale during fade'); }
  const hs = new Set(samples.map(s => Math.round(s.h))); assert.equal(hs.size, 1, `header height stable ${[...hs]}`);
  const scrolled = { header: await rect(page, header), logo: await rect(page, logo), mark: await rect(page, `${logo} .hd-logo__mark`) };
  assert.equal(await page.locator(header).getAttribute('data-scrolled'), 'true');
  assert.equal(await page.locator(name).evaluate(el => getComputedStyle(el).opacity), '0', 'brand text hidden when scrolled');
  assert(await page.locator(logo).evaluate(el => el.getBoundingClientRect().width) < top.logo.w - 50, 'logo pill collapses to the mark');
  assert.deepEqual([scrolled.header.y, scrolled.header.h, scrolled.header.x, scrolled.header.w], [top.header.y, top.header.h, top.header.x, top.header.w], 'header rect unchanged');
  assert.equal(Math.round(scrolled.mark.x), Math.round(top.mark.x), 'D mark does not move horizontally');
  assert.equal(Math.round(scrolled.mark.y), Math.round(top.mark.y), 'D mark does not move vertically');
  assert.equal(await page.locator(logo).getAttribute('aria-label'), 'Dominique Hygglo Demo home', 'accessible name kept');
  assert.equal(await page.evaluate(() => window.__in === document.querySelector('[data-ai-search-panel] textarea')), true, 'same textarea node');
  assert.equal(await input.inputValue(), 'Keep this draft'); assert.equal(await input.getAttribute('placeholder') !== null, true);
  assert.equal(await page.evaluate(() => document.activeElement === window.__in), true, 'focus kept while trigger portals');
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), 0, 'no horizontal overflow');
  // Keyboard: nav trigger reachable and activates.
  await page.locator(nav).focus(); await page.keyboard.press('Enter');
  assert.equal(await page.evaluate(() => window.__in === document.querySelector('[data-ai-search-panel] textarea')), true, 'keyboard activation keeps node');
  // Return to top: text restored, content position unchanged.
  await page.evaluate(() => scrollTo({ top: 0, behavior: 'instant' }));
  await page.waitForFunction(() => document.querySelector('[data-site-header]').dataset.scrolled === 'false');
  await page.waitForTimeout(700);
  await page.screenshot({ path: `${shots}/${tag}-4-back.png`, clip: { x: 0, y: 0, width, height: 140 } });
  assert.equal(await page.locator(name).evaluate(el => getComputedStyle(el).opacity), '1', 'brand text restored');
  assert.equal(Math.round((await rect(page, logo)).w), Math.round(top.logo.w), 'logo width restored');
  assert.equal(await page.evaluate(() => { const m = document.querySelector('main') || document.body; return Math.round(m.getBoundingClientRect().top + scrollY); }), Math.round(contentBefore), 'content position unchanged');
  // Same-page click scrolls to top.
  await page.evaluate(() => scrollTo({ top: 900, behavior: 'instant' }));
  await page.waitForFunction(() => document.querySelector('[data-site-header]').dataset.scrolled === 'true');
  await page.locator(logo).click();
  await page.waitForFunction(() => scrollY < 2);
  console.log(`PASS header ${tag} pad=${pad.l}/${pad.r} inset=${inset} gap=${gap} mark=${Math.round(top.mark.x)},${Math.round(top.mark.y)} header=${top.header.w}x${top.header.h} midFrames=${mid.length}`);
  await context.close();
}
(async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH, headless: true });
  try { for (const w of [390, 768, 1280]) for (const t of ['light', 'dark']) await check(browser, w, t, 'no-preference'); for (const t of ['light', 'dark']) await check(browser, 390, t, 'reduce'); for (const t of ['light', 'dark']) await narrow(browser, t); console.log(fadeLog.join('\n')); }
  finally { await browser.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; });
