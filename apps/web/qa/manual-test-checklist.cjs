/* Manual checklist browser QA. Isolated production preview on 4544 (API_BASE_URL points at unused 4545);
 * every /api request and external request is blocked. Needs a prior `next build`, playwright-core and Chrome. */
const assert = require('node:assert/strict');
const path = require('node:path');
const { spawn } = require('node:child_process');
const root = path.resolve(__dirname, '../../..');
const port = process.env.QA_PORT || 4544, base = `http://127.0.0.1:${port}`;
const pw = require(process.env.PLAYWRIGHT_MODULE || 'playwright-core');
const KEY = 'demo-manual-checklist:v1';
const delay = ms => new Promise(r => setTimeout(r, ms));
(async () => {
  let logs = '';
  const preview = spawn(process.execPath, [path.join(root, 'node_modules/next/dist/bin/next'), 'start', '--hostname', '127.0.0.1', '--port', port], { cwd: path.resolve(__dirname, '..'), env: { ...process.env, API_BASE_URL: 'http://127.0.0.1:' + (process.env.QA_API_PORT || 4545) } });
  preview.stdout.on('data', d => logs += d); preview.stderr.on('data', d => logs += d);
  const browser = await pw.chromium.launch({ executablePath: process.env.CHROME_PATH, headless: true });
  let failed = 0;
  const ok = (c, m) => { try { assert.ok(c, m); console.log('ok  ' + m); } catch { failed++; console.log('FAIL ' + m); } };
  try {
    for (let i = 0; i < 150 && !/Ready in/.test(logs); i++) await delay(100);
    const violations = [];
    for (const width of [390, 1280]) {
      const ctx = await browser.newContext({ viewport: { width, height: 900 }, reducedMotion: 'reduce', serviceWorkers: 'block' });
      await ctx.route('**/*', r => { const u = new URL(r.request().url()); if (u.origin === base && !u.pathname.startsWith('/api/')) return r.continue(); if (u.hostname.startsWith('fonts.g')) return r.fulfill({ contentType: 'text/css', body: '' }); if (u.pathname !== '/api/market/auth/session') violations.push(u.href); return r.abort('blockedbyclient'); });
      const p = await ctx.newPage(); p.setDefaultTimeout(10000);
      await p.goto(base + '/about/tests?tab=manual', { waitUntil: 'networkidle' });
      const counts = () => p.getByTestId('mtc-counts').innerText();
      ok(/Not run 2\d of 2\d/.test(await counts()), width + ': all cases start Not run');
      ok((await p.locator('body').innerText()).includes('Saved in this browser, not sent to the server'), width + ': local-only notice');
      ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), width + ': no horizontal overflow');
      // keyboard: tab to first radio group and choose Fail with arrow keys
      const first = p.locator('[data-case]').first();
      await first.getByLabel('Pass').focus(); await p.keyboard.press('ArrowRight');
      ok(await first.getAttribute('data-status') === 'fail', width + ': keyboard sets Fail');
      await first.locator('textarea').fill('<img src=x onerror="window.__xss=1"> ' + 'a'.repeat(1100));
      ok((await first.locator('textarea').inputValue()).length === 1000, width + ': note capped at 1000');
      ok(!(await p.evaluate(() => window.__xss)) && (await p.locator('[data-case] img').count()) === 0, width + ': note is inert text');
      ok(/Saved in this browser at/.test(await p.locator('body').innerText()), width + ': saved message after change');
      await p.reload({ waitUntil: 'networkidle' });
      ok(/Fail 1/.test(await counts()) && (await p.locator('[data-case]').first().locator('textarea').inputValue()).startsWith('<img'), width + ': refresh keeps status and note');
      // reset with Escape then confirm
      await p.getByRole('button', { name: 'Reset run' }).click(); await p.keyboard.press('Escape');
      ok(await p.getByRole('group', { name: 'Confirm reset' }).count() === 0 && await p.evaluate(() => document.activeElement?.textContent === 'Reset run'), width + ': Escape cancels and returns focus');
      await p.getByRole('button', { name: 'Reset run' }).click(); await p.getByRole('button', { name: 'Archive and start new run' }).click();
      ok(/Fail 0/.test(await counts()) && /Archived runs: 1/.test(await p.getByTestId('mtc-history').innerText()), width + ': reset archives and clears');
      ok((await p.getByTestId('mtc-failures').innerText()).includes('failed in 1 run'), width + ': failure history kept');
      await p.locator('[data-case]').first().getByLabel('Fail').check();
      ok((await p.getByTestId('mtc-failures').innerText()).includes('Recurring'), width + ': recurring flagged after 2 runs');
      // malformed storage
      await p.evaluate(k => localStorage.setItem(k, '{bad'), KEY); await p.reload({ waitUntil: 'networkidle' });
      ok(/unreadable/.test(await p.locator('body').innerText()) && /Not run 2/.test(await counts()), width + ': malformed storage recovered with notice');
      // save failure honesty
      await p.evaluate(() => { Storage.prototype.setItem = () => { throw new Error('quota'); }; });
      await p.locator('[data-case]').first().getByLabel('Pass').check();
      const body = await p.locator('body').innerText();
      ok(/Could not save/.test(body) && !/Saved in this browser at/.test(body), width + ': no false Saved on storage failure');
      // export is a download
      const [dl] = await Promise.all([p.waitForEvent('download'), p.getByRole('button', { name: 'Export JSON' }).click()]);
      ok(/\.json$/.test(dl.suggestedFilename()), width + ': export downloads a JSON file');
      // automated tab still works
      await p.goto(base + '/about/tests', { waitUntil: 'networkidle' });
      ok((await p.locator('body').innerText()).includes('Automated tests'), width + ': automated tab still renders');
      await p.screenshot({ path: `/tmp/mtc-${width}.png`, fullPage: false });
      await ctx.close();
    }
    ok(violations.length === 0, 'no external or API requests: ' + violations.join(','));
  } catch (e) { failed++; console.log('ERROR', e.message, logs.slice(-500)); }
  await browser.close(); preview.kill();
  process.exit(failed ? 1 : 0);
})();
