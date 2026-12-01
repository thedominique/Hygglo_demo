/* Read-only browser regression. Assist/config are mocked; catalogue remains public API-backed.
 * QA_BASE=http://127.0.0.1:4458 PLAYWRIGHT_MODULE=/path/to/playwright-core CHROME_PATH=/path/to/chrome node apps/web/qa/sticky-ai-navigation.cjs
 */
const assert = require('node:assert/strict');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright-core');
const base = process.env.QA_BASE || 'http://127.0.0.1:4458';


// Auto-grow contract: grows to a 150px (or 40vh) cap, scrolls only at the cap, never overflows sideways.
const growth = (page) => page.locator('[data-ai-search-panel="open"] textarea').evaluate(el => {
  const cap = Math.min(150, Math.round(innerHeight * 0.4)); const h = Math.round(el.getBoundingClientRect().height);
  return { h, cap, fits: el.scrollHeight <= el.clientHeight + 1, atCap: h >= cap - 1, overflowY: getComputedStyle(el).overflowY, sideways: el.scrollWidth > el.clientWidth };
});
const assertGrowth = (g, label) => {
  assert.equal(g.sideways, false, `${label}: no sideways overflow ${JSON.stringify(g)}`);
  assert(g.h <= g.cap + 1, `${label}: within cap ${JSON.stringify(g)}`);
  assert(g.fits || (g.atCap && g.overflowY === 'auto'), `${label}: no scrollbar before the cap, scrolls at it ${JSON.stringify(g)}`);
};

async function check(browser, width, reducedMotion = 'no-preference') {
  const context = await browser.newContext({ viewport: { width, height: 844 }, reducedMotion });
  const page = await context.newPage();
  page.setDefaultTimeout(12000);
  await page.route('**/api/market/search/config', route => route.fulfill({ json: { aiAvailable: false } }));
  await page.route('**/api/market/search/assist', route => route.fulfill({ json: {
    mode: 'rules', message: 'Your bike search is ready.', notice: 'Demo interpretation — no AI service connected',
    filters: { q: 'bike', category: '', city: '', startDate: '', endDate: '' }, missing: ['dates'],
  } }));
  await page.goto(base);
  const header = page.locator('[data-site-header]');
  const original = page.locator('[data-ai-original-trigger]');
  const nav = page.locator('[data-ai-nav-trigger]');
  const panel = page.locator('[data-ai-search-panel="open"]');
  await page.waitForFunction(() => document.querySelectorAll('[data-ai-original-trigger]').length === 1 && Boolean(document.querySelector('[data-ai-nav-trigger]')));
  await original.waitFor();
  assert.equal(await nav.isVisible(), false, 'shortcut hidden while original is visible');
  assert.equal(await nav.getAttribute('tabindex'), '-1', 'hidden shortcut is not a tab stop');
  const initialHeight = (await header.boundingBox()).height;

  // A below-viewport original is not a scrolled-past original.
  await page.evaluate(() => { document.querySelector('[data-ai-original-trigger]').style.top = '1200px'; });
  await page.waitForTimeout(250);
  assert.equal(await nav.isVisible(), false, 'no shortcut when original is below viewport');
  await page.evaluate(() => { document.querySelector('[data-ai-original-trigger]').style.top = ''; });
  await original.click();
  await panel.waitFor();
  const input = panel.getByRole('textbox', { name: 'Your message' });
  await input.fill('I need a bike');
  await input.press('Enter');
  await panel.getByText('Your bike search is ready.', { exact: true }).waitFor();
  await page.waitForTimeout(320); // Finish the inline reveal before measuring scroll anchoring.
  assert.equal(await input.inputValue(), '', 'draft clears after a valid send');
  await input.fill('Keep this unfinished message');
  await page.evaluate(() => { window.__aiInput = document.querySelector('[data-ai-search-panel] textarea'); });
  const placeholder = await input.getAttribute('placeholder');
  const beforeScrollFocus = await page.evaluate(() => document.activeElement?.id);
  await page.evaluate(() => {
    const trigger = document.querySelector('[data-ai-original-trigger]').getBoundingClientRect();
    const header = document.querySelector('[data-site-header]').getBoundingClientRect();
    window.scrollTo({ top: window.scrollY + trigger.bottom - header.bottom + 20, behavior: 'instant' });
  });
  await page.waitForFunction(() => document.querySelector('[data-ai-nav-trigger]')?.dataset.visible === 'true');
  assert.equal(await page.evaluate(() => document.activeElement?.id), beforeScrollFocus, 'scroll never steals focus');
  assert.equal((await header.boundingBox()).y, 0, 'header stays at viewport top');
  assert.equal((await header.boundingBox()).height, initialHeight, 'header height does not change');
  const scrollBeforeOpen = await page.evaluate(() => scrollY);
  await page.waitForFunction(() => getComputedStyle(document.querySelector('[data-ai-nav-trigger]')).transform === 'none'); // reveal scales from .9
  const navBox = await nav.boundingBox();
  assert(navBox.width >= 44 && navBox.height >= 44, '44px touch target');
  await page.waitForTimeout(220); // Let the shortcut finish its small slide before pointer hit-testing.
  const hitBox = await nav.boundingBox();
  await page.mouse.click(hitBox.x + hitBox.width / 2, hitBox.y + hitBox.height / 2);
  await page.waitForTimeout(320);
  assert.equal(await panel.count(), 1, 'one conversation, not a second dialog');
  assert.equal(await page.evaluate(() => window.__aiInput === document.querySelector('[data-ai-search-panel] textarea')), true, 'same textarea DOM node');
  assert.equal(await input.inputValue(), 'Keep this unfinished message', 'draft survives handoff');
  assert.equal(await input.getAttribute('placeholder'), placeholder, 'typed placeholder state survives handoff');
  assert(await panel.getByText('Item: bike', { exact: true }).isVisible(), 'selected filters survive handoff');
  assert(await panel.getByText('Your bike search is ready.', { exact: true }).isVisible(), 'messages survive handoff');
  assert.equal(await page.evaluate(() => scrollY), scrollBeforeOpen, 'opening nav panel does not jump content');
  const panelBox = await panel.boundingBox();
  assert(panelBox.y >= initialHeight && panelBox.y < initialHeight + 60, `conversation opens below sticky header: ${JSON.stringify({ panelBox, initialHeight, docked: await page.locator('[data-docked]').getAttribute('data-docked') })}`);
  assert(panelBox.x >= 0 && panelBox.x + panelBox.width <= width, 'conversation stays within viewport');
  assert.equal(await page.evaluate(() => document.activeElement === window.__aiInput), true, 'deliberate activation focuses in-view composer');
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), 0, 'no horizontal overflow');
  assert.equal(await page.evaluate(() => { const ids = [...document.querySelectorAll('[id]')].map(el => el.id); return ids.length - new Set(ids).size; }), 0, 'no duplicate IDs');
  if (reducedMotion === 'reduce') assert.equal(await nav.evaluate(el => getComputedStyle(el).transitionDuration), '0s');
  await input.press('Escape');
  assert.equal(await nav.evaluate(el => document.activeElement === el), true, 'Escape returns focus to visible nav shortcut');
  assert.equal(await page.locator('[data-ai-search-panel="closed"] textarea').evaluate(el => Boolean(el.closest('[inert]'))), true, 'closed conversation is inert');

  // Mobile menu is in the top layer and remains operable above the search panel.
  await nav.click();
  if (width < 1024) {
    await page.getByRole('button', { name: 'Menu', exact: true }).click();
    await page.getByRole('dialog', { name: 'Menu', exact: true }).waitFor();
    await page.getByRole('button', { name: 'Close menu', exact: true }).click();
  }
  await page.evaluate(() => scrollTo({ top: 0, behavior: 'instant' }));
  await page.waitForFunction(() => document.querySelector('[data-ai-nav-trigger]')?.dataset.visible === 'false');
  assert.equal(await nav.getAttribute('tabindex'), '-1', 'shortcut leaves keyboard order on return');
  await panel.getByRole('button', { name: 'Close AI search' }).click();
  assert.equal(await original.evaluate(el => document.activeElement === el), true, 'close returns focus to visible original');
  await original.click();
  assert.equal(await input.inputValue(), 'Keep this unfinished message', 'inline return retains same draft');
  assert.equal(await page.locator('[data-ai-search-panel]').count(), 1);

  // Long draft: grows, then re-wraps when the same DOM node moves between inline and docked widths; shrinks when restored.
  const shortDraft = await input.inputValue();
  const baseH = (await growth(page)).h;
  await input.fill('A long message about renting a drill and a ladder for a bathroom renovation next week in Stockholm. '.repeat(3));
  const inlineG = await growth(page); assertGrowth(inlineG, 'inline long'); assert(inlineG.h > baseH, 'long draft grows');
  await page.evaluate(() => { window.__aiInput = document.querySelector('[data-ai-search-panel] textarea'); document.querySelector('[data-ai-search-panel] textarea').focus(); const t = document.querySelector('[data-ai-original-trigger]').getBoundingClientRect(), h = document.querySelector('[data-site-header]').getBoundingClientRect(); scrollTo({ top: scrollY + t.bottom - h.bottom + 20, behavior: 'instant' }); });
  await page.waitForFunction(() => document.querySelector('[data-ai-nav-trigger]')?.dataset.visible === 'true');
  await page.waitForTimeout(220);
  const nb = await nav.boundingBox(); await page.mouse.click(nb.x + nb.width / 2, nb.y + nb.height / 2); await page.waitForTimeout(450);
  const dockedG = await growth(page); assertGrowth(dockedG, 'docked long');
  assert.equal(await page.evaluate(() => window.__aiInput === document.querySelector('[data-ai-search-panel] textarea')), true, 'growth: same textarea DOM node after nav handoff');
  assert.equal(await page.evaluate(() => document.activeElement === window.__aiInput), true, 'growth: focus kept after nav handoff');
  await page.evaluate(() => scrollTo({ top: 0, behavior: 'instant' }));
  await page.waitForFunction(() => document.querySelector('[data-ai-nav-trigger]')?.dataset.visible === 'false');
  await page.waitForTimeout(450);
  if (await page.locator('[data-ai-search-panel="open"]').count()) {
    assertGrowth(await growth(page), 'back inline long');
    await page.locator('[data-ai-search-panel="open"] textarea').fill(shortDraft);
    const back = await growth(page); assertGrowth(back, 'shrunk'); assert(back.h < dockedG.h || back.h <= baseH + 1, `shrinks after deleting text ${JSON.stringify({ back, dockedG })}`);
  } else { await original.click(); await input.fill(shortDraft); }
  assert.equal(await input.inputValue(), shortDraft, 'draft restored after growth check');
  await input.focus();
  const ring = await input.evaluate(el => { const c = el.parentElement, cs = getComputedStyle(c), ts = getComputedStyle(el); return { cb: cs.borderTopColor, shadow: cs.boxShadow, tb: ts.borderTopWidth, tout: ts.outlineStyle }; });
  assert(ring.cb === 'rgba(0, 0, 0, 0)' && ring.tb === '0px' && ring.tout === 'none', `no hard border/outline on composer ${JSON.stringify(ring)}`);
  assert(/0px 0px 0px 2px/.test(ring.shadow) && !/\b3px\b/.test(ring.shadow.split(',').slice(-1)[0] || ''), `soft 2px focus ring composed ${JSON.stringify(ring)}`);

  // Use client navigation so observer teardown and stale portal removal are exercised.
  if (width < 1024) {
    await page.getByRole('button', { name: 'Menu', exact: true }).click();
    await page.getByRole('dialog', { name: 'Menu', exact: true }).getByRole('link', { name: 'About the demo', exact: true }).click();
  } else await page.getByRole('navigation', { name: 'Main', exact: true }).getByRole('link', { name: 'About the demo', exact: true }).first().click();
  await page.waitForURL('**/about');
  assert.equal(await nav.count(), 0, 'no shortcut off catalogue');
  assert.equal(await page.locator('[data-ai-search-panel]').count(), 0, 'no stale panel after route change');
  console.log(`PASS sticky AI navigation ${width}px / ${reducedMotion}`);
  await context.close();
}

(async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH, headless: true });
  try { for (const width of [390, 768, 1280]) await check(browser, width); await check(browser, 390, 'reduce'); }
  finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
