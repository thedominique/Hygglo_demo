/* Isolated removal-controls browser QA: local fixture API + Next dev server; every
 * /api/market request is intercepted in the browser, so nothing reaches a live API
 * and no real account or listing is removed. Screenshots stay in .local/.
 * PLAYWRIGHT_MODULE=/path/playwright-core CHROME_PATH=/path/chrome QA_PORT=4462 node apps/web/qa/removal-controls.cjs
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { spawn } = require('node:child_process');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright-core');
const root = path.resolve(__dirname, '../../..');
const out = process.env.QA_OUTPUT || path.join(root, '.local/removal-controls-qa');
const port = Number(process.env.QA_PORT || 4462);
const base = `http://127.0.0.1:${port}`;
const owner = { id: '10000000-0000-4000-8000-000000000001', name: 'Fictional owner', email: 'owner@example.test' };
const other = { id: '10000000-0000-4000-8000-000000000002', name: 'Fictional renter', email: 'renter@example.test' };
const listing = { id: '20000000-0000-4000-8000-000000000001', title: 'Owner drill', description: 'A fictional drill with two batteries.', category: 'tools', city: 'Stockholm', dailyPriceSek: 150, revision: 1, availableFrom: null, availableUntil: null, owner: { id: owner.id, name: owner.name }, hasPhoto: false, photoCount: 0 };
const categories = { items: [{ slug: 'tools', name: 'Tools' }] };
const upstream = [];
let current = null; // per-viewport browser state; DELETEs travel the real Next proxy to this fixture
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const tokenA = 'a'.repeat(40), tokenB = 'b'.repeat(40);
const tokenUsers = { [tokenA]: owner, [tokenB]: other };
const fixture = http.createServer(async (req, res) => {
  res.setHeader('Content-Type', 'application/json');
  const url = new URL(req.url, 'http://fixture');
  const reply = (json, status = 200, headers = {}) => { res.writeHead(status, headers); res.end(JSON.stringify(json)); };
  if (req.method === 'DELETE' && current && (url.pathname === `/v1/listings/${listing.id}` || url.pathname === '/v1/auth/account')) {
    const account = url.pathname.endsWith('/auth/account'), mode = account ? current.accountMode : current.listingMode;
    const token = /(?:^|; )demo_session=([A-Za-z0-9_-]+)/.exec(req.headers.cookie ?? '')?.[1];
    const expected = req.headers['x-demo-expected-user'] ?? null;
    current.deletes.push({ path: url.pathname.replace('/v1', ''), query: url.search, type: req.headers['content-type'] ?? null, length: req.headers['content-length'] ?? null, expected, cookieUser: tokenUsers[token]?.id ?? null });
    // Mirrors the API: account deletion is refused unless the cookie's user is the confirmed one; never sets a cookie.
    if (account && !expected) return reply({ error: { code: 'invalid_expected_user', message: 'Confirm the current account before deleting it.' } }, 400);
    if (account && tokenUsers[token]?.id !== expected) return reply({ error: { code: 'account_changed', message: 'The signed-in account changed. Review the current account before deleting it.' } }, 409);
    if (mode === '409') return reply({ error: account ? blocked : listingBlocked }, 409);
    if (mode === 'retry') return reply({ error: { code: 'removal_retry', message: 'Your listings changed. Retry deleting your account.' } }, 409);
    if (mode === 'slow') { await sleep(6000); current.answered = (current.answered ?? 0) + 1; if (account) current.deleted.push(expected); return reply({ ok: true }); }
    if (mode === '401') return reply({ error: { code: 'unauthorized', message: 'Sign in first.' } }, 401);
    await sleep(400);
    if (account) { current.user = null; current.deleted.push(expected); }
    return reply({ ok: true });
  }
  if (req.method !== 'GET') upstream.push(`${req.method} ${url.pathname}`);
  if (url.pathname === '/v1/categories') return res.end(JSON.stringify(categories));
  if (url.pathname === '/v1/listings') return res.end(JSON.stringify({ items: [listing], total: 1 }));
  if (url.pathname === '/v1/catalogue') return res.end(JSON.stringify({ items: [listing], total: 1, nextOffset: null, cities: ['Stockholm'], nextAvailable: {}, ranking: { source: 'none', completedRentals: 0 } }));
  if (url.pathname === `/v1/listings/${listing.id}`) return res.end(JSON.stringify(listing));
  res.statusCode = 404; res.end(JSON.stringify({ error: { code: 'not_found', message: 'Fixture route not found' } }));
});
const blocked = { code: 'balance_remaining', message: 'Your demo wallet still has available credit. Settle the balance before deleting your account.' };
const listingBlocked = { code: 'active_rentals', message: 'Complete or settle confirmed demo rentals before removing this listing.' };

(async () => {
  fs.mkdirSync(out, { recursive: true });
  await new Promise(resolve => fixture.listen(0, '127.0.0.1', resolve));
  const api = `http://127.0.0.1:${fixture.address().port}`;
  const log = fs.openSync(path.join(out, 'server.log'), 'w');
  const web = spawn(process.execPath, [path.join(root, 'node_modules/next/dist/bin/next'), 'dev', path.join(root, 'apps/web'), '--hostname', '127.0.0.1', '--port', String(port)], { cwd: root, env: { ...process.env, API_BASE_URL: api, WEB_ORIGIN: base, NEXT_TELEMETRY_DISABLED: '1' }, stdio: ['ignore', log, log] });
  let browser, lastPage; const results = [], errors = [];
  try {
    let ready = false;
    for (let i = 0; i < 120; i++) {
      if (web.exitCode !== null) throw Error('Next server exited: ' + fs.readFileSync(path.join(out, 'server.log'), 'utf8'));
      try { if ((await fetch(base + '/listings/' + listing.id)).ok) { ready = true; break; } } catch {}
      await sleep(500);
    }
    assert(ready, 'Local Next server did not become ready');
    browser = await chromium.launch({ executablePath: process.env.CHROME_PATH, headless: true });
    for (const width of [1280, 390]) {
      const context = await browser.newContext({ viewport: { width, height: 900 }, reducedMotion: 'reduce' });
      const page = await context.newPage(); lastPage = page; page.setDefaultTimeout(15000);
      page.on('pageerror', error => errors.push(`${width}: ${error.message}`));
      const state = { user: owner, listingMode: 'ok', accountMode: 'ok', deletes: [], logouts: 0 };
      state.deleted = [];
      current = state;
      const setCookie = value => context.addCookies([{ name: 'demo_session', value, url: base }]);
      const cookie = async () => (await context.cookies(base)).find(c => c.name === 'demo_session')?.value ?? null;
      await setCookie(tokenA);
      await context.route('**/*', async route => {
        const req = route.request(), url = new URL(req.url());
        if (url.origin !== base) return route.abort('blockedbyclient');
        if (!url.pathname.startsWith('/api/')) return route.continue();
        const endpoint = url.pathname.replace('/api/market', ''), method = req.method();
        const reply = (json, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(json) });
        if (endpoint === '/auth/session') return reply({ user: state.user });
        if (endpoint === '/auth/login' && method === 'POST') { state.user = other; return route.fulfill({ status: 200, contentType: 'application/json', headers: { 'Set-Cookie': `demo_session=${tokenB}; Path=/; HttpOnly; SameSite=Lax` }, body: JSON.stringify({ user: other }) }); }
        if (endpoint === '/auth/logout') { state.logouts += 1; state.user = null; return route.fulfill({ status: 200, contentType: 'application/json', headers: { 'Set-Cookie': 'demo_session=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax' }, body: JSON.stringify({ ok: true }) }); }
        // The two removal routes go through the real Next proxy (/api/market) to the local fixture.
        if (method === 'DELETE' && (endpoint === `/listings/${listing.id}` || endpoint === '/auth/account')) return route.continue();
        if (method !== 'GET' && method !== 'HEAD') return reply({ error: { code: 'fixture_write', message: 'Unexpected write in fixture' } }, 500);
        if (endpoint === '/catalogue') return reply({ items: [listing], total: 1, nextOffset: null, cities: ['Stockholm'], nextAvailable: {}, ranking: { source: 'none', completedRentals: 0 } });
        if (endpoint === '/wallet') return reply({ balanceOre: 0, availableOre: 0, reservedOre: 0, pendingOre: 0, currency: 'SEK', payouts: [], entries: [], payoutAvailable: false, maxPayoutOre: 100000 });
        if (endpoint === `/listings/${listing.id}/availability`) return reply({ listingId: listing.id, owner: listing.owner, blocked: [], today: new Date().toISOString().slice(0, 10), maxDate: '2027-11-28' });
        if (endpoint === '/search/config') return reply({ aiAvailable: false });
        if (['/conversations', '/notifications', '/favorites', '/bookings', '/my-listings', '/rental-requests', '/recommendations'].includes(endpoint)) return reply({ items: [] });
        return reply({ error: { code: 'fixture_unavailable', message: 'Not needed in removal fixture' } }, 404);
      });
      const screenshot = async name => {
        const dismiss = page.getByRole('button', { name: 'Dismiss tour invitation', exact: true });
        if (await dismiss.count()) await dismiss.click();
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), 0, `${width} ${name} overflow`);
        const clipped = await page.locator('dialog[open] button, main button').evaluateAll(buttons => buttons.filter(b => b.offsetParent && b.scrollWidth > b.clientWidth + 1).map(b => b.textContent));
        assert.deepEqual(clipped, [], `${width} ${name} clipped controls`);
        const file = path.join(out, `${width}-${name}.png`); await page.screenshot({ path: file, fullPage: !(await page.locator('dialog[open]').count()) });
        results.push({ width, name, screenshot: file });
      };
      const inDialog = () => page.evaluate(() => !!document.activeElement?.closest('dialog[open]'));
      const detail = `${base}/listings/${listing.id}`;

      // Non-owner never sees the control.
      state.user = other; await page.goto(detail, { waitUntil: 'networkidle' });
      assert.equal(await page.getByRole('button', { name: 'Remove listing', exact: true }).count(), 0, 'non-owner sees no Remove');
      state.user = owner; await page.reload({ waitUntil: 'networkidle' });
      const trigger = page.getByRole('button', { name: 'Remove listing', exact: true });
      await trigger.waitFor(); await page.getByRole('link', { name: 'Edit listing', exact: true }).waitFor();
      await screenshot('owner-actions');

      // Escape, Cancel and the backdrop close without any request; focus stays trapped while open.
      await trigger.click();
      const dialog = page.getByRole('dialog', { name: 'Remove this listing?' }); await dialog.waitFor();
      assert.equal(await page.evaluate(() => document.activeElement?.textContent), 'Cancel', 'initial focus is Cancel');
      assert.match(await dialog.innerText(), /pending requests for it are declined, and renters get their money back/i);
      await screenshot('listing-confirm');
      for (let i = 0; i < 6; i++) { await page.keyboard.press(i % 2 ? 'Shift+Tab' : 'Tab'); await page.keyboard.press('Tab'); assert(await inDialog(), 'focus stays in dialog'); }
      await page.keyboard.press('Escape'); await dialog.waitFor({ state: 'hidden' });
      assert.equal(await page.evaluate(() => document.activeElement?.textContent), 'Remove listing', 'focus returns to trigger');
      await trigger.click(); await dialog.getByRole('button', { name: 'Cancel', exact: true }).click(); await dialog.waitFor({ state: 'hidden' });
      await trigger.click(); await page.mouse.click(4, 4); await dialog.waitFor({ state: 'hidden' });
      assert.equal(state.deletes.length, 0, 'cancel paths never DELETE');

      // 409: clear reason, nothing removed locally, retry disabled.
      state.listingMode = '409'; await trigger.click();
      await dialog.getByRole('button', { name: 'Remove listing', exact: true }).click();
      await dialog.getByRole('alert').getByText(listingBlocked.message, { exact: false }).waitFor();
      assert(await dialog.getByRole('button', { name: 'Remove listing', exact: true }).isDisabled(), '409 disables confirm');
      assert.equal(new URL(page.url()).pathname, `/listings/${listing.id}`); assert.equal(state.deletes.length, 1);
      await screenshot('listing-409');
      await page.keyboard.press('Escape'); await dialog.waitFor({ state: 'hidden' });
      await page.getByRole('heading', { name: listing.title }).first().waitFor();

      // 401: asks to sign in again, no navigation.
      state.listingMode = '401'; await trigger.click();
      await dialog.getByRole('button', { name: 'Remove listing', exact: true }).click();
      await dialog.getByRole('link', { name: 'Sign in again', exact: true }).waitFor();
      assert.equal(new URL(page.url()).pathname, `/listings/${listing.id}`);
      await page.keyboard.press('Escape'); await dialog.waitFor({ state: 'hidden' });

      // Identity switch while the DELETE is in flight (desktop header menu): the late 200 must not redirect or leave a notice.
      if (width === 1280) {
        state.deletes.length = 0; state.listingMode = 'slow'; await trigger.click();
        await dialog.getByRole('button', { name: 'Remove listing', exact: true }).click();
        await dialog.getByRole('button', { name: 'Removing…', exact: true }).waitFor();
        await page.evaluate(() => [...document.querySelectorAll('button')].find(b => b.textContent === 'Log out').click());
        await page.waitForFunction(() => !document.querySelector('dialog[open]'));
        await page.getByRole('link', { name: 'Log in', exact: true }).waitFor();
        for (let i = 0; i < 100 && !state.answered; i++) await sleep(100);
        assert.equal(state.answered, 1, 'slow DELETE answered'); state.answered = 0; await sleep(800);
        assert.equal(state.deletes.length, 1); assert.equal(state.logouts, 1);
        assert.equal(new URL(page.url()).pathname, `/listings/${listing.id}`, 'late answer never redirects');
        assert.equal(await page.evaluate(() => sessionStorage.getItem('demo:removal-notice')), null, 'late answer leaves no notice');
        await screenshot('listing-late-switch');
        state.user = owner; state.logouts = 0; await setCookie(tokenA); await page.reload({ waitUntil: 'networkidle' }); await trigger.waitFor();
      }

      // Success: one DELETE despite a double click, then catalogue with a one-shot notice.
      state.deletes.length = 0; state.listingMode = 'ok'; await trigger.click();
      const confirm = dialog.getByRole('button', { name: 'Remove listing', exact: true });
      await confirm.dblclick();
      await dialog.getByRole('button', { name: 'Removing…', exact: true }).waitFor();
      await page.keyboard.press('Escape'); assert(await dialog.isVisible(), 'Escape ignored while removing');
      await page.waitForURL(url => new URL(url).pathname === '/');
      const notice = page.getByRole('status').filter({ hasText: '“Owner drill” was removed' }); await notice.waitFor();
      assert.equal(state.deletes.length, 1, 'duplicate DELETE prevented');
      await screenshot('catalogue-notice');
      await page.reload({ waitUntil: 'networkidle' }); assert.equal(await notice.count(), 0, 'notice is one-shot');

      // Account: quiet settings row, explicit checkbox, 409 keeps the session.
      state.deletes.length = 0; state.accountMode = '409';
      await page.evaluate(() => sessionStorage.setItem('demo-checkout:abc', '{}'));
      await page.goto(base + '/account', { waitUntil: 'networkidle' });
      const del = page.getByRole('button', { name: 'Delete account…', exact: true }); await del.scrollIntoViewIfNeeded();
      await screenshot('account-settings');

      // Late account answer after switching to user B: B is neither logged out nor redirected; no stores wiped.
      if (width === 1280) {
        state.accountMode = 'slow';
        await page.evaluate(() => sessionStorage.setItem('demo-checkout:b', '{}'));
        await del.click();
        await page.getByRole('dialog', { name: 'Delete your demo account?' }).getByRole('checkbox').check();
        await page.getByRole('dialog', { name: 'Delete your demo account?' }).getByRole('button', { name: 'Delete account', exact: true }).click();
        await page.getByRole('button', { name: 'Deleting…', exact: true }).waitFor();
        await page.evaluate(() => [...document.querySelectorAll('button')].find(b => b.textContent === 'Log out').click());
        await page.getByRole('link', { name: 'Sign in', exact: true }).click();
        await page.getByLabel('Email').fill(other.email); await page.getByLabel('Password').fill('fixture-password');
        await page.getByRole('button', { name: 'Sign in', exact: true }).click();
        await page.locator('main').getByText(other.name, { exact: true }).first().waitFor();
        for (let i = 0; i < 100 && !state.answered; i++) await sleep(100);
        assert.equal(state.answered, 1, 'slow DELETE answered'); state.answered = 0; await sleep(800);
        assert.equal(state.deletes.length, 1); assert.equal(state.logouts, 1, 'late answer issues no logout for B'); assert.equal(state.user, other);
        assert.equal(new URL(page.url()).pathname, '/account', 'late answer never redirects B (after sign-in returns to /account)');
        assert.equal(await page.evaluate(() => sessionStorage.getItem('demo-checkout:b')), '{}', 'B tab state kept');
        assert.equal(await cookie(), tokenB, 'late A answer leaves B\'s cookie in place');
        assert.deepEqual(state.deleted, [owner.id], 'only A (the confirmed, cookie-matching user) was deleted');
        assert.equal(await page.evaluate(() => sessionStorage.getItem('demo:removal-notice')), null);
        await page.locator('main').getByText(other.name, { exact: true }).first().waitFor();
        await screenshot('account-late-switch');
        state.user = owner; state.logouts = 0; state.deletes.length = 0; state.deleted.length = 0; await setCookie(tokenA); await page.reload({ waitUntil: 'networkidle' }); await del.waitFor();

        // Another tab signs in as B (cookie B) while A's dialog is open: confirming sends expected=A with cookie B -> 409, B untouched.
        state.accountMode = 'ok'; await del.click();
        const dlg = page.getByRole('dialog', { name: 'Delete your demo account?' });
        await dlg.getByRole('checkbox').check();
        await setCookie(tokenB); state.user = other;
        await dlg.getByRole('button', { name: 'Delete account', exact: true }).click();
        await dlg.getByRole('alert').getByText('Nothing was deleted. The signed-in account changed.', { exact: false }).waitFor();
        assert.deepEqual(state.deletes.map(d => [d.expected, d.cookieUser]), [[owner.id, other.id]], 'expected A sent with cookie B');
        assert.deepEqual(state.deleted, [], 'B is never deleted'); assert.equal(state.logouts, 0); assert.equal(await cookie(), tokenB);
        assert(await dlg.getByRole('button', { name: 'Delete account', exact: true }).isDisabled(), 'no retry as the wrong account');
        await screenshot('account-changed');
        await dlg.getByRole('button', { name: 'Cancel', exact: true }).click();
        await page.locator('main').getByText(other.name, { exact: true }).first().waitFor();
        assert.equal(new URL(page.url()).pathname, '/account');
        state.user = owner; state.deletes.length = 0; await setCookie(tokenA); state.accountMode = '409'; await page.reload({ waitUntil: 'networkidle' }); await del.waitFor();
      }
      await del.click();
      const acct = page.getByRole('dialog', { name: 'Delete your demo account?' }); await acct.waitFor();
      const go = acct.getByRole('button', { name: 'Delete account', exact: true });
      assert(await go.isDisabled(), 'confirm disabled until acknowledged');
      await page.keyboard.press('Escape'); await acct.waitFor({ state: 'hidden' }); assert.equal(state.deletes.length, 0);
      await del.click(); assert.equal(await acct.getByRole('checkbox').isChecked(), false, 'acknowledgement resets');
      await acct.getByRole('checkbox', { name: 'I understand my account and listings will be removed.' }).check();
      await screenshot('account-confirm');
      await go.click(); await acct.getByRole('alert').getByText(blocked.message, { exact: false }).waitFor();
      assert(await go.isDisabled()); assert.equal(state.logouts, 0, '409 never logs out'); assert.equal(state.user, owner);
      assert.equal(new URL(page.url()).pathname, '/account');
      await screenshot('account-409');
      await acct.getByRole('button', { name: 'Cancel', exact: true }).click(); await acct.waitFor({ state: 'hidden' });
      await page.getByRole('heading', { name: 'Delete account', exact: true }).waitFor();

      // removal_retry: the reason is shown and the same dialog may try again.
      state.deletes.length = 0; state.accountMode = 'retry'; await del.click();
      await acct.getByRole('checkbox').check(); await go.click();
      await acct.getByRole('alert').getByText('Your listings changed. Retry deleting your account.', { exact: true }).waitFor();
      assert.equal(await go.isEnabled(), true, 'retry stays possible'); assert.equal(state.logouts, 0); assert.equal(new URL(page.url()).pathname, '/account');
      await screenshot('account-retry');

      // Success: single DELETE, logout, stores cleared, home with confirmation.
      state.deletes.length = 0; state.accountMode = 'ok';
      await go.dblclick();
      await acct.getByRole('button', { name: 'Deleting…', exact: true }).waitFor();
      await page.waitForURL(url => new URL(url).pathname === '/');
      await page.getByRole('status').filter({ hasText: 'account was deleted and you are signed out' }).waitFor();
      assert.deepEqual(state.deletes, [{ path: '/auth/account', query: '', type: null, length: null, expected: owner.id, cookieUser: owner.id }], 'one bodiless account DELETE through the proxy, naming the confirmed user');
      assert.deepEqual(state.deleted, [owner.id]); assert.equal(state.logouts, 0, 'session re-read, no logout POST'); assert.equal(state.user, null);
      assert.equal(await page.evaluate(() => sessionStorage.getItem('demo-checkout:abc')), null, 'checkout draft cleared');
      assert.equal(await page.getByRole('button', { name: 'Delete account…' }).count(), 0);
      await screenshot('account-deleted-home');
      await context.close();
    }
    assert.deepEqual(upstream, [], 'no upstream writes');
    assert.deepEqual(errors, []); fs.writeFileSync(path.join(out, 'results.json'), JSON.stringify(results, null, 2));
    console.log(JSON.stringify({ status: 'PASS', scenarios: results.length, widths: [1280, 390], errors, output: out }, null, 2));
  } catch (error) { if (lastPage && !lastPage.isClosed()) { await lastPage.screenshot({ path: path.join(out, 'failure.png'), fullPage: true }); console.error((await lastPage.locator('body').innerText()).slice(0, 3000)); console.error('Page errors:', errors); } throw error; } finally { await browser?.close(); web.kill('SIGTERM'); fixture.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
