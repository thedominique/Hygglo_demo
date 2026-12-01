/* Production-server browser QA. All API data are fictional local fixtures; no external API calls.
 * Build web/contracts first, then PLAYWRIGHT_MODULE=/path/to/playwright-core CHROME_PATH=/path/to/chrome node apps/web/qa/form-validation.cjs
 */
const assert = require('node:assert/strict');
const http = require('node:http');
const path = require('node:path');
require('node:fs').mkdirSync(path.resolve(__dirname, '../../../test-results'), { recursive: true });
const { spawn } = require('node:child_process');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright-core');
const webPort = Number(process.env.QA_WEB_PORT || 4534), apiPort = Number(process.env.QA_API_PORT || 4535);
const base = `http://127.0.0.1:${webPort}`;
const user = { id: '10000000-0000-4000-8000-000000000001', name: 'Fictional QA', email: 'qa@example.test' };
let suggestionCalls = 0, failSuggestions = false;
const api = http.createServer((q, s) => {
  const endpoint = new URL(q.url, 'http://fixture').pathname;
  const reply = (body, status = 200) => { s.writeHead(status, { 'Content-Type': 'application/json' }); s.end(JSON.stringify(body)); };
  if (endpoint === '/v1/categories') return reply({ items: [{ slug: 'tools', name: 'Tools' }] });
  if (endpoint === '/v1/auth/session') return reply({ user });
  if (endpoint === '/v1/listings') return reply({ items: [], total: 0 });
  if (endpoint === '/v1/bookings' || endpoint === '/v1/conversations' || endpoint === '/v1/notifications') return reply({ items: [] });
  if (endpoint === '/v1/listings/suggestions') {
    suggestionCalls++;
    if (failSuggestions) return reply({ error: { code: 'fixture', message: 'Suggestion fixture unavailable. Try again.' } }, 503);
    return reply({ description: 'Fictional drill for testing.', category: 'tools', dailyPriceSek: 150, source: 'title' });
  }
  return reply({ error: { code: 'fixture_missing', message: 'Fixture not found.' } }, 404);
});
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
(async () => {
  await new Promise(resolve => api.listen(apiPort, '127.0.0.1', resolve));
  const server = spawn(process.execPath, [require.resolve('next/dist/bin/next'), 'start', '--hostname', '127.0.0.1', '--port', String(webPort)], {
    cwd: path.resolve(__dirname, '..'), env: { ...process.env, API_BASE_URL: `http://127.0.0.1:${apiPort}`, WEB_ORIGIN: base }, stdio: ['ignore', 'pipe', 'pipe'],
  });
  let logs = ''; server.stdout.on('data', b => { logs += b; }); server.stderr.on('data', b => { logs += b; });
  let browser;
  try {
    for (let i = 0; i < 100; i++) {
      try { if ((await fetch(base + '/healthz')).ok) break; } catch {}
      if (i === 99 || server.exitCode !== null) throw new Error('Server unavailable: ' + logs);
      await sleep(100);
    }
    browser = await chromium.launch({ executablePath: process.env.CHROME_PATH, headless: true });
    for (const width of [390, 1280]) {
      const context = await browser.newContext({ viewport: { width, height: 900 }, locale: 'sv-SE', isMobile: width === 390, hasTouch: width === 390 });
      const page = await context.newPage();
      const errors = []; page.on('pageerror', e => errors.push(e.message));
      await page.goto(base + '/create');
      const title = page.locator('#listing-title'), warning = page.locator('[data-form-validation-warning]');
      const expectWarning = async text => {
        await page.waitForFunction(expected => { const node = document.querySelector('[data-form-validation-warning]'); return node && !node.hidden && node.textContent === expected; }, text);
      };
      await title.waitFor();
      await page.locator('#listing-photos').setInputFiles(path.resolve(__dirname, '../public/demo-images/drill.jpg'));
      await page.getByRole('button', { name: 'Remove photo 1', exact: true }).waitFor();
      const before = suggestionCalls;
      // Existing step-1 empty-title disabled gate is not bypassed in product code.
      await title.evaluate(el => el.form.requestSubmit());
      await warning.waitFor({ state: 'visible' });
      assert.equal(await warning.innerText(), 'Please complete this required field.');
      assert.equal(await title.evaluate(el => el === document.activeElement), true);
      assert.equal(suggestionCalls, before, 'invalid submission must not POST suggestions');
      const errorId = await title.getAttribute('aria-describedby');
      assert.equal(await title.getAttribute('aria-invalid'), 'true');
      const geometry = await warning.evaluate(el => { const r = el.getBoundingClientRect(), field = document.querySelector('#listing-title').getBoundingClientRect(), css = getComputedStyle(el); return { left: r.left, right: r.right, top: r.top, fieldBottom: field.bottom, radius: css.borderRadius, background: css.backgroundColor }; });
      assert(geometry.left >= 0 && geometry.right <= width, JSON.stringify(geometry));
      assert(geometry.top >= geometry.fieldBottom, 'warning anchors below title');
      assert.equal(geometry.radius, '16px'); assert.equal(geometry.background, 'rgb(255, 241, 220)');
      await page.screenshot({ path: path.resolve(__dirname, '../../../test-results', `form-validation-${width}.png`) });
      await warning.waitFor({ state: 'hidden', timeout: 5500 });
      assert.equal(await title.getAttribute('aria-describedby'), errorId, 'association survives timeout');
      assert.equal(await page.locator(`[id="${errorId}"]`).innerText(), 'Please complete this required field.');
      await title.evaluate(el => el.form.requestSubmit());
      await warning.waitFor({ state: 'visible' });
      await title.fill('Fictional drill');
      assert.equal(await title.getAttribute('aria-invalid'), null);
      assert.equal(await title.getAttribute('aria-describedby'), null);
      await warning.waitFor({ state: 'hidden' });
      failSuggestions = true;
      await page.getByRole('button', { name: 'Next step →', exact: true }).click();
      const apiError = page.getByRole('alert').filter({ hasText: 'Suggestion fixture unavailable' });
      await apiError.waitFor();
      await sleep(4200);
      assert(await apiError.isVisible(), 'API failure must never auto-dismiss');
      failSuggestions = false;
      await title.press('Enter');
      await page.locator('#listing-description').waitFor();
      await page.locator('#listing-description').fill('');
      await page.locator('#listing-price').fill('10001');
      await page.getByRole('button', { name: 'Next step →', exact: true }).click();
      await warning.waitFor({ state: 'visible' });
      assert.equal(await page.locator('#listing-description').evaluate(el => el === document.activeElement), true, 'first of multiple invalid fields receives focus');
      assert.equal(await page.locator('#listing-price').getAttribute('aria-invalid'), 'true');
      await page.locator('#listing-description').fill('Fictional description.');
      await page.getByRole('button', { name: 'Next step →', exact: true }).click();
      await warning.waitFor({ state: 'visible' });
      assert.equal(await warning.innerText(), 'Please enter a value at or below the maximum.');
      // Browser-generated constraint cases, through real keyboard/submit behavior.
      await page.evaluate(() => {
        const form = document.createElement('form'); form.id = 'qa-constraints';
        form.innerHTML = '<label>Email<input id="qa-email" type="email" required aria-describedby="qa-help"></label><span id="qa-help">Fictional data only</span><label>Quantity<input id="qa-number" type="number" min="2" max="10" step="2" required></label><label>Code<input id="qa-code" minlength="5" pattern="[a-z]+" required></label><button>Validate</button>';
        form.addEventListener('submit', e => { e.preventDefault(); window.qaValidSubmits = (window.qaValidSubmits || 0) + 1; });
        document.querySelector('main').append(form);
      });
      const email = page.locator('#qa-email'), number = page.locator('#qa-number'), code = page.locator('#qa-code');
      await email.fill('invalid'); await email.press('Enter');
      await expectWarning('Please enter a valid email address.');
      await email.fill('fixture@example.test'); assert.equal(await email.getAttribute('aria-describedby'), 'qa-help');
      await number.fill('3'); await page.locator('#qa-constraints button').click();
      await expectWarning('Please enter a value that matches the allowed increment.');
      await number.fill('1'); await page.locator('#qa-constraints button').click();
      await expectWarning('Please enter a value at or above the minimum.');
      await number.fill('4'); await code.fill('ab'); await page.locator('#qa-constraints button').click();
      await expectWarning('Please enter more characters to meet the minimum length.');
      await code.fill('ABCDE'); await page.locator('#qa-constraints button').click();
      await expectWarning('Please use the requested format.');
      assert.equal(await page.evaluate(() => window.qaValidSubmits || 0), 0, 'no invalid submit callback');
      await code.fill('abcde'); await code.press('Enter');
      assert.equal(await page.evaluate(() => window.qaValidSubmits), 1, 'valid form still submits normally');
      assert.equal(await page.locator('#qa-constraints').evaluate(el => el.noValidate), false);
      assert.deepEqual(errors, []);
      console.log(`PASS ${width}px sv-SE: constraints, Enter/Next, first-invalid focus, timeout/retry, persistent aria, bounds, API errors, submit gate`);
      await context.close();
    }
  } finally {
    await browser?.close(); server.kill('SIGTERM'); await new Promise(resolve => api.close(resolve));
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
