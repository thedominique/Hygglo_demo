/* Navigation scroll regression. Read-only except one demo sign-in (session cookie); no bookings, messages or favourites.
 * QA_BASE=http://127.0.0.1:4472 PLAYWRIGHT_MODULE=/path/to/playwright-core CHROME_PATH=/path/to/chrome node apps/web/qa/navigation-scroll.cjs
 */
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright-core');
const base = process.env.QA_BASE || 'http://127.0.0.1:4472';
const failures = [];
const check = (name, ok, detail) => { console.log((ok ? 'ok   ' : 'FAIL ') + name + (detail === undefined ? '' : ' ' + JSON.stringify(detail))); if (!ok) failures.push(name); };
const settle = (page) => page.waitForTimeout(600);
const cards = (page) => page.locator('#catalogue .hd-grid h3 a').count();

async function loadCatalogue(page, url, minCards) {
  await page.goto(base + url);
  await page.locator('#catalogue .hd-grid h3 a').first().waitFor();
  for (let i = 0; i < 20 && (await cards(page)) < minCards; i++) {
    await page.evaluate(() => window.scrollTo({ top: document.documentElement.scrollHeight, behavior: 'instant' }));
    await page.waitForTimeout(700);
  }
}
/** Scroll so card n is in mid-viewport; return its title and the scroll offset. */
async function park(page, n) {
  return page.evaluate((index) => {
    const link = document.querySelectorAll('#catalogue .hd-grid h3 a')[index];
    window.scrollTo({ top: link.getBoundingClientRect().top + window.scrollY - 300, behavior: 'instant' });
    return { title: link.textContent, href: link.getAttribute('href'), y: window.scrollY };
  }, n);
}
async function cardAt300(page) {
  return page.evaluate(() => [...document.querySelectorAll('#catalogue .hd-grid h3 a')].map((a) => ({ t: a.textContent, top: a.getBoundingClientRect().top })).find((a) => a.top > 200 && a.top < 420)?.t ?? null);
}
async function assertRestored(page, label, before, count, search) {
  await page.waitForURL((url) => url.pathname === '/');
  await settle(page);
  const now = await page.evaluate(() => ({ y: window.scrollY, search: location.search }));
  check(`${label}: filters kept in URL`, now.search === search, now.search);
  check(`${label}: loaded cards kept`, (await cards(page)) >= count, { now: await cards(page), count });
  check(`${label}: exact scroll restored`, Math.abs(now.y - before.y) <= 4, { now: now.y, before: before.y });
  check(`${label}: same card in view`, (await cardAt300(page)) === before.title, before.title);
}

(async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH, headless: true });
  try {
    for (const width of [1280, 390]) {
      const context = await browser.newContext({ viewport: { width, height: 844 } });
      const page = await context.newPage();
      page.setDefaultTimeout(15000);
      const search = '?sort=price-asc';
      await loadCatalogue(page, '/' + search, 36);
      const count = await cards(page);
      check(`${width}: catalogue loaded several pages`, count >= 36, count);
      let before = await park(page, 30);
      await settle(page);
      before = await page.evaluate((b) => ({ ...b, y: window.scrollY }), before);

      // Catalogue → listing starts at the top.
      await page.locator(`#catalogue .hd-grid h3 a[href="${before.href}"]`).click();
      await page.waitForURL('**' + before.href);
      await page.locator('h1').waitFor();
      await settle(page);
      check(`${width}: catalogue→listing starts at top`, (await page.evaluate(() => window.scrollY)) === 0, await page.evaluate(() => window.scrollY));

      // Back link sits at the content's left edge, without overflow.
      const back = page.getByRole('link', { name: /Back to the catalogue/ }).first();
      const geo = await back.evaluate((el) => {
        const main = el.closest('main'); const cs = getComputedStyle(main); const m = main.getBoundingClientRect(); const r = el.getBoundingClientRect();
        return { left: r.left, contentLeft: m.left + parseFloat(cs.paddingLeft), right: r.right, overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth, position: getComputedStyle(el).position, href: el.getAttribute('href') };
      });
      check(`${width}: back link left-aligned`, Math.abs(geo.left - geo.contentLeft) <= 2 && geo.right < width / 2 + 40, geo);
      check(`${width}: back link not absolute, no overflow`, geo.position !== 'absolute' && geo.overflow <= 0, geo);
      check(`${width}: back link href keeps catalogue context`, geo.href === '/' + search + '#catalogue', geo.href);

      // Browser Back restores the same entry.
      await page.goBack();
      await assertRestored(page, `${width} browser Back`, before, count, search);

      // The in-page link returns to that same history entry.
      const historyLength = await page.evaluate(() => history.length);
      await page.locator(`#catalogue .hd-grid h3 a[href="${before.href}"]`).click();
      await page.waitForURL('**' + before.href);
      await page.locator('h1').waitFor();
      await settle(page);
      await page.getByRole('link', { name: /Back to the catalogue/ }).first().click();
      await assertRestored(page, `${width} Back link`, before, count, search);
      check(`${width}: Back link reuses history entry`, (await page.evaluate(() => history.length)) === historyLength, { now: await page.evaluate(() => history.length), historyLength });

      // Listing → related listing: the link must not jump back two entries.
      await page.locator(`#catalogue .hd-grid h3 a[href="${before.href}"]`).click();
      await page.waitForURL('**' + before.href);
      await page.locator('h1').waitFor();
      const related = page.locator('#related-heading ~ * h3 a, section[aria-labelledby="related-heading"] h3 a').first();
      if (await related.count()) {
        const relHref = await related.getAttribute('href');
        await page.evaluate(() => window.scrollTo({ top: document.documentElement.scrollHeight, behavior: 'instant' }));
        await related.click();
        await page.waitForURL('**' + relHref);
        await page.locator('h1').waitFor();
        await settle(page);
        check(`${width}: listing→related starts at top`, (await page.evaluate(() => window.scrollY)) === 0, await page.evaluate(() => window.scrollY));
        await page.getByRole('link', { name: /Back to the catalogue/ }).first().click();
        await page.waitForURL((url) => url.pathname === '/');
        await settle(page);
        const landed = await page.evaluate(() => location.search + location.hash);
        check(`${width}: Back link from second listing opens catalogue href`, landed === search + '#catalogue', landed);
        check(`${width}: ...as a new entry, not two steps back`, (await page.evaluate(() => history.length)) > historyLength, await page.evaluate(() => history.length));
      }

      // Hard-loaded listing in a fresh tab: no known catalogue entry, link is a plain href.
      // (Not page.goto on the current tab: a same-URL load is a reload, which keeps the entry's
      // history state, and the previous entry really is the catalogue, so Back is correct there.)
      await context.close();
      const directContext = await browser.newContext({ viewport: { width, height: 844 } });
      const direct = await directContext.newPage();
      direct.setDefaultTimeout(15000);
      await direct.goto(base + before.href, { waitUntil: 'load' });
      await direct.getByRole('heading', { level: 1 }).first().waitFor();
      await settle(direct);
      const plain = direct.getByRole('link', { name: /Back to the catalogue/ }).first();
      check(`${width}: direct listing back href`, (await plain.getAttribute('href')) === '/#catalogue', await plain.getAttribute('href'));
      await plain.click();
      await direct.waitForURL((url) => url.pathname === '/' && url.hash === '#catalogue');
      await settle(direct);
      const cat = await direct.evaluate(() => document.getElementById('catalogue')?.getBoundingClientRect().top ?? null);
      check(`${width}: direct back link lands on #catalogue anchor`, cat !== null && Math.abs(cat) < 200, cat);
      await directContext.close();
    }

    // Account → listing starts at the top; hash links still land on their anchor.
    const context = await browser.newContext({ viewport: { width: 1280, height: 844 } });
    const page = await context.newPage();
    page.setDefaultTimeout(15000);
    const login = await context.request.post(base + '/api/market/auth/login', { headers: { Origin: new URL(base).origin, 'Content-Type': 'application/json' }, data: { email: 'anna@demo.example', password: 'Demo-Anna-2026!' } });
    check('account: demo sign-in', login.status() === 200, login.status());
    await page.goto(base + '/account');
    const listingLinks = page.locator('main a[href^="/listings/"]:not([href$="/edit"])');
    await listingLinks.first().waitFor();
    const target = await page.evaluate(() => {
      const links = [...document.querySelectorAll('main a[href^="/listings/"]')].filter((a) => !a.getAttribute('href').endsWith('/edit') && !a.getAttribute('href').includes('#'));
      const link = links[links.length - 1];
      link.scrollIntoView({ block: 'center', behavior: 'instant' });
      link.setAttribute('data-qa-target', '1');
      return { y: window.scrollY, href: link.getAttribute('href') };
    });
    check('account: scrolled before navigating', target.y > 200, target.y);
    await page.locator('[data-qa-target]').click();
    await page.waitForURL('**' + target.href);
    await page.locator('h1').waitFor();
    await settle(page);
    check('account→listing starts at top', (await page.evaluate(() => window.scrollY)) === 0, await page.evaluate(() => window.scrollY));
    const plainBack = await page.getByRole('link', { name: /Back to the catalogue/ }).first().getAttribute('href');
    check('account→listing back href is the catalogue', plainBack === '/#catalogue', plainBack);
    // Browser Back to the account page is left to native restoration; only the catalogue return is special-cased.
    await context.close();
  } finally {
    await browser.close();
  }
  if (failures.length) { console.log(`${failures.length} failed`); process.exit(1); }
  console.log('all passed');
})().catch((error) => { console.error(error); process.exit(1); });
