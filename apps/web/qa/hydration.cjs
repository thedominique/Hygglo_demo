/* Read-only hydration-mismatch reproducer. All non-GET/HEAD /api requests are aborted.
 * QA_BASE=http://127.0.0.1:4334 PLAYWRIGHT_MODULE=/path/to/playwright-core CHROME_PATH=/path/to/chrome \
 *   QA_RUNS=5 node apps/web/qa/hydration.cjs
 * QA_LOCALE (default sv-SE) sets the browser locale; the Swedish collation exposed the city-order mismatch.
 * Against `next dev` the console shows React's full server/client text diff.
 */
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright-core');
const base = process.env.QA_BASE || 'http://127.0.0.1:4334';
const runs = Number(process.env.QA_RUNS || 3);
const routes = (process.env.QA_ROUTES || '/listings/7b1f3a52-0c1e-4a57-9a6e-1d1c0b2a0001,/,/about').split(',');
(async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH, headless: true });
  let failures = 0;
  try {
    for (let run = 0; run < runs; run++) for (const width of [390, 768, 1280]) {
      const context = await browser.newContext({ locale: process.env.QA_LOCALE || 'sv-SE', viewport: { width, height: 1000 }, isMobile: width < 640, hasTouch: width < 1024, reducedMotion: 'reduce' });
      await context.route('**/api/**', route => ['GET', 'HEAD'].includes(route.request().method()) ? route.continue() : route.abort('blockedbyclient'));
      const page = await context.newPage();
      for (const route of routes) {
        const errors = [];
        const onErr = e => errors.push('pageerror: ' + e.message);
        const onCon = m => { if (m.type() === 'error' && /hydrat|did not match|418/i.test(m.text())) errors.push('console: ' + m.text()); };
        page.on('pageerror', onErr); page.on('console', onCon);
        const response = await page.goto(base + route, { waitUntil: 'networkidle' });
        await page.waitForTimeout(500);
        page.off('pageerror', onErr); page.off('console', onCon);
        const hyd = errors.filter(e => /hydrat|did not match|418/i.test(e));
        let diff;
        if (hyd.length) {
          failures++;
          // Production omits React's diff: compare server-streamed text with the client-rendered DOM.
          const html = await response.text();
          diff = await page.evaluate(html => {
            const lines = root => root.innerText.split('\n').map(s => s.trim()).filter(Boolean);
            const doc = new DOMParser().parseFromString(html, 'text/html');
            const box = document.createElement('div'); box.style.cssText = 'position:absolute;left:-99999px;width:1280px';
            box.append(...[...doc.body.children].filter(el => !['SCRIPT', 'TEMPLATE'].includes(el.tagName)).map(el => document.importNode(el, true)));
            // Streamed boundaries arrive in hidden divs; reveal them for innerText.
            box.querySelectorAll('[hidden]').forEach(el => el.removeAttribute('hidden'));
            document.body.append(box);
            const server = lines(box); box.remove();
            const client = lines(document.body);
            return { serverOnly: server.filter(l => !client.includes(l)).slice(0, 20), clientOnly: client.filter(l => !server.includes(l)).slice(0, 20) };
          }, html);
        }
        console.log(JSON.stringify({ run, width, route, url: page.url(), status: hyd.length ? 'FAIL' : 'PASS', errors: hyd.map(e => e.slice(0, 4000)), diff }));
      }
      await context.close();
    }
  } finally { await browser.close(); }
  process.exitCode = failures ? 1 : 0;
})();
