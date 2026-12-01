// About → Integrations browser QA. Read-only: loads /about only, no sign-in, payment, AI call or write.
// QA_BASE (default http://127.0.0.1:3321), QA_OUTPUT (screenshots), CHROME_PATH, PLAYWRIGHT_MODULE.
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright-core');
const fs = require('node:fs');
const path = require('node:path');

(async () => {
  const base = process.env.QA_BASE || 'http://127.0.0.1:3321';
  const out = process.env.QA_OUTPUT || 'qa-output/about-integrations';
  fs.mkdirSync(out, { recursive: true });
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH, headless: true });
  let failed = false;
  const check = (name, ok, detail) => { console.log(JSON.stringify({ test: name, ok, ...detail })); if (!ok) failed = true; };
  const blocked = [];
  // focus() on an off-screen link starts its own smooth scroll; let it settle before Enter, then poll (bounded) for the target.
  const settle = (page) => page.waitForFunction(() => new Promise((res) => { let y = scrollY, n = 0; const t = () => { if (scrollY === y) { if (++n > 5) return res(true); } else { n = 0; y = scrollY; } requestAnimationFrame(t); }; t(); }), null, { timeout: 3000 });
  const reach = (page, id) => page.waitForFunction((i) => { const t = document.getElementById(i).getBoundingClientRect().top; return location.hash === '#' + i && t >= 0 && t < innerHeight / 2; }, id, { timeout: 3000 }).catch(() => null);

  for (const width of [375, 1280]) {
    for (const theme of ['light', 'dark']) {
      const mobile = width < 800;
      const context = await browser.newContext({ viewport: { width, height: mobile ? 844 : 900 }, isMobile: mobile, hasTouch: mobile, colorScheme: theme });
      const page = await context.newPage();
      page.on('request', (r) => { if (r.method() !== 'GET' && r.method() !== 'HEAD') blocked.push(r.method() + ' ' + r.url()); });
      await page.route(/\/api\/(?!_next).*/, (route) => route.request().method() === 'GET' ? route.continue() : route.abort());
      await page.goto(base + '/about', { waitUntil: 'networkidle' });
      await page.evaluate((t) => { document.documentElement.dataset.theme = t; }, theme);
      const tag = `${width}-${theme}`;

      const ids = await page.evaluate(() => ['contents', 'money', 'wallet', 'ai', 'integrations', 'integration-swish', 'integration-openai', 'integration-bankid', 'test-suite'].filter((id) => !document.getElementById(id)));
      check('anchors present', ids.length === 0, { tag, missing: ids });

      const toc = await page.locator('#contents a[href="#integrations"], #contents a[href="#integration-swish"], #contents a[href="#integration-openai"], #contents a[href="#integration-bankid"]').count();
      check('contents has 4 Integrations entries incl. BankID', toc === 4, { tag, toc });
      const bankidLinks = await page.evaluate(() => ({
        contents: document.querySelectorAll('#contents a[href="#integration-bankid"]').length,
        nav: document.querySelectorAll('#integrations nav a[href="#integration-bankid"]').length,
        section: document.querySelectorAll('section#integration-bankid').length,
      }));
      check('BankID present in 3 places (contents, integrations nav, own section)', bankidLinks.contents === 1 && bankidLinks.nav === 1 && bankidLinks.section === 1, { tag, ...bankidLinks });

      await page.waitForFunction(() => [...document.querySelectorAll('[data-provider-logo] img')].every((i) => i.complete));
      const logos = await page.evaluate(() => [...document.querySelectorAll('[data-provider-logo] img')]
        .filter((i) => getComputedStyle(i).display !== 'none')
        .map((i) => { const r = i.getBoundingClientRect(); return { src: new URL(i.src).pathname, natural: i.naturalWidth, w: Math.round(r.width), h: Math.round(r.height), ratio: i.naturalWidth / i.naturalHeight, shown: r.width / r.height }; }));
      const wantVariant = theme === 'dark' ? /(dark|white)\./ : /(light|black)\./;
      check('real logos load, right theme variant, natural aspect', logos.length === 9 && logos.every((l) => l.natural > 0 && wantVariant.test(l.src) && Math.abs(l.ratio - l.shown) / l.ratio < 0.06), { tag, logos });

      const overflow = await page.evaluate(() => ({ inner: innerWidth, scroll: document.documentElement.scrollWidth }));
      check('no horizontal overflow', overflow.scroll <= overflow.inner, { tag, ...overflow });
      const layout = await page.evaluate(() => {
        const nav = document.querySelector('#integrations nav ul');
        const table = document.querySelector('#integrations [aria-label="Integration status"]');
        const sources = document.querySelector('#integration-swish > ul:last-of-type');
        const gap = (a, b) => Math.round(b.getBoundingClientRect().top - a.getBoundingClientRect().bottom);
        const cards = [...nav.querySelectorAll('a')].map(a => Math.round(a.getBoundingClientRect().height));
        const groups = [...document.querySelectorAll('#overview ul[aria-label="Status labels used on this page"] > li')];
        return { navToTable: gap(nav, table), tableToNote: gap(table, table.nextElementSibling),
          sourcesToNote: gap(sources, sources.nextElementSibling), cards,
          overviewBullets: groups.map(g => g.querySelectorAll(':scope > ul > li').length) };
      });
      check('integration boxes have a visible 16px gap', [layout.navToTable, layout.tableToNote, layout.sourcesToNote].every(n => n >= 15 && n <= 17), { tag, ...layout });
      check('provider cards share a consistent height', new Set(layout.cards).size === 1, { tag, heights: layout.cards });
      check('overview categories use separate bullet lists', JSON.stringify(layout.overviewBullets) === '[5,4,3]', { tag, counts: layout.overviewBullets });

      // Keyboard: focus the contents Swish button and activate it with Enter.
      await page.locator('#contents a[href="#integration-swish"]').focus();
      await settle(page);
      await page.keyboard.press('Enter');
      await reach(page, 'integration-swish');
      const kb = await page.evaluate(() => { const r = document.getElementById('integration-swish').getBoundingClientRect(); return { hash: location.hash, top: Math.round(r.top), vh: innerHeight }; });
      check('keyboard anchor reaches Swish', kb.hash === '#integration-swish' && kb.top >= 0 && kb.top < kb.vh / 2, { tag, ...kb });
      await page.locator('#integrations nav a[href="#integration-openai"]').focus();
      await settle(page);
      await page.keyboard.press('Enter');
      await reach(page, 'integration-openai');
      const kb2 = await page.evaluate(() => { const r = document.getElementById('integration-openai').getBoundingClientRect(); return { hash: location.hash, top: Math.round(r.top), vh: innerHeight }; });
      check('keyboard anchor reaches OpenAI', kb2.hash === '#integration-openai' && kb2.top >= 0 && kb2.top < kb2.vh / 2, { tag, ...kb2 });

      const text = await page.locator('#integration-openai, #integration-swish, #integrations').allInnerTexts();
      const bad = /certified|endorsed by|official partner|in partnership with/i.test(text.join(' '));
      check('no certification or endorsement claims', !bad, { tag });

      // Automated-tests CTA: href, label, target size, theme tokens, real contrast, focus ring, click (read-only GET).
      const cta = page.locator('a[data-about-tests-cta]');
      check('one tests CTA in #test-suite', (await cta.count()) === 1 && (await page.locator('#test-suite a[data-about-tests-cta]').count()) === 1, { tag });
      await cta.scrollIntoViewIfNeeded();
      const ctaInfo = await cta.evaluate((a) => {
        const parse = (c) => (c.match(/[\d.]+/g) || []).map(Number);
        const lum = ([r, g, b]) => { const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); };
        const cs = getComputedStyle(a), root = getComputedStyle(document.documentElement);
        const fg = parse(cs.color), bg = parse(cs.backgroundColor);
        const [l1, l2] = [lum(fg), lum(bg)].sort((x, y) => y - x);
        const r = a.getBoundingClientRect();
        return { href: a.getAttribute('href'), label: a.textContent.trim(), w: Math.round(r.width), h: Math.round(r.height), color: cs.color, background: cs.backgroundColor, bgAlpha: bg.length > 3 ? bg[3] : 1,
          contrast: Math.round(((l1 + 0.05) / (l2 + 0.05)) * 100) / 100, action: root.getPropertyValue('--action').trim(), onAction: root.getPropertyValue('--on-action').trim(), dataTheme: document.documentElement.dataset.theme };
      });
      check('CTA href and label', ctaInfo.href === '/about/tests' && /Open automated tests/.test(ctaInfo.label), { tag, href: ctaInfo.href, label: ctaInfo.label });
      check('CTA target at least 44px', ctaInfo.h >= 44 && ctaInfo.w >= 44, { tag, w: ctaInfo.w, h: ctaInfo.h });
      check('theme tokens --action/--on-action defined for theme', !!ctaInfo.action && !!ctaInfo.onAction && ctaInfo.dataTheme === theme && (theme === 'dark' ? /^#fff/i.test(ctaInfo.action) : /^#0a0a0a/i.test(ctaInfo.action)), { tag, action: ctaInfo.action, onAction: ctaInfo.onAction, dataTheme: ctaInfo.dataTheme });
      check('CTA computed contrast >= 4.5 (opaque background)', ctaInfo.contrast >= 4.5 && ctaInfo.bgAlpha === 1, { tag, color: ctaInfo.color, background: ctaInfo.background, contrast: ctaInfo.contrast });
      await page.keyboard.press('Tab');
      await cta.focus();
      const focusInfo = await cta.evaluate((a) => { const cs = getComputedStyle(a); return { focused: document.activeElement === a, matches: a.matches(':focus-visible'), outlineStyle: cs.outlineStyle, outlineWidth: cs.outlineWidth, boxShadow: cs.boxShadow }; });
      check('CTA keyboard focus visible indicator', focusInfo.focused && focusInfo.matches && ((focusInfo.outlineStyle !== 'none' && parseFloat(focusInfo.outlineWidth) >= 2) || /\d+px/.test(focusInfo.boxShadow.replace(/rgba?\([^)]*\)/g, ''))), { tag, ...focusInfo });
      await page.locator('#test-suite').screenshot({ path: path.join(out, `${tag}-test-suite-focus.png`) });
      await cta.blur();
      await page.locator('#test-suite').screenshot({ path: path.join(out, `${tag}-test-suite.png`) });
      await Promise.all([page.waitForURL(/\/about\/tests/, { timeout: 15000 }), cta.click()]);
      check('CTA click lands on /about/tests', new URL(page.url()).pathname === '/about/tests', { tag, url: page.url() });
      await page.goto(base + '/about', { waitUntil: 'networkidle' });
      await page.evaluate((t) => { document.documentElement.dataset.theme = t; }, theme);

      for (const id of ['integrations', 'integration-swish', 'integration-openai', 'integration-bankid']) {
        await page.locator('#' + id).screenshot({ path: path.join(out, `${tag}-${id}.png`) });
      }
      await page.locator('#contents').screenshot({ path: path.join(out, `${tag}-contents.png`) });
      await context.close();
    }
  }
  check('no writes attempted', blocked.length === 0, { blocked });
  await browser.close();
  console.log(failed ? 'ABOUT INTEGRATIONS QA FAILED' : 'ABOUT INTEGRATIONS QA PASSED');
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
