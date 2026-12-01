/* Isolated owner-edit browser QA: starts a local fixture API + Next server.
 * No database, AI, Swish or remote listing writes. Screenshots stay in .local/.
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { spawn } = require('node:child_process');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright-core');
const root = path.resolve(__dirname, '../../..');
const out = process.env.QA_OUTPUT || path.join(root, '.local/listing-edit-qa');
const port = Number(process.env.QA_PORT || 4416);
const base = `http://127.0.0.1:${port}`;
const owner = { id: '10000000-0000-4000-8000-000000000001', name: 'Fictional owner', email: 'owner@example.test' };
const other = { id: '10000000-0000-4000-8000-000000000002', name: 'Fictional renter', email: 'renter@example.test' };
const original = { id: '20000000-0000-4000-8000-000000000001', title: 'Owner drill', description: 'A fictional drill with two batteries.', category: 'tools', city: 'Stockholm', dailyPriceSek: 150, revision: 1, availableFrom: null, availableUntil: null, owner: { id: owner.id, name: owner.name }, hasPhoto: false, photoCount: 0 };
const categories = { items: [{ slug: 'tools', name: 'Tools' }, { slug: 'outdoor', name: 'Outdoor' }] };
let listing = { ...original };
const fixture = http.createServer((req, res) => {
  res.setHeader('Content-Type', 'application/json');
  const pathname = new URL(req.url, 'http://fixture').pathname;
  if (pathname === '/v1/categories') return res.end(JSON.stringify(categories));
  if (pathname === '/v1/listings') return res.end(JSON.stringify({ items: [listing], total: 1 }));
  if (pathname === `/v1/listings/${listing.id}`) return res.end(JSON.stringify(listing));
  res.statusCode = 404; res.end(JSON.stringify({ error: { code: 'not_found', message: 'Fixture route not found' } }));
});
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
(async () => {
  fs.mkdirSync(out, { recursive: true });
  await new Promise(resolve => fixture.listen(0, '127.0.0.1', resolve));
  const api = `http://127.0.0.1:${fixture.address().port}`;
  const log = fs.openSync(path.join(out, 'server.log'), 'w');
  const web = spawn(process.execPath, [path.join(root, 'node_modules/next/dist/bin/next'), 'dev', path.join(root, 'apps/web'), '--hostname', '127.0.0.1', '--port', String(port)], { cwd: root, env: { ...process.env, API_BASE_URL: api, NEXT_TELEMETRY_DISABLED: '1' }, stdio: ['ignore', log, log] });
  let browser, lastPage; const results = [], errors = [];
  try {
    let ready = false;
    for (let i = 0; i < 90; i++) {
      if (web.exitCode !== null) throw Error('Next server exited: ' + fs.readFileSync(path.join(out, 'server.log'), 'utf8'));
      try { if ((await fetch(base + '/listings/' + listing.id + '/edit')).ok) { ready = true; break; } } catch {}
      await sleep(500);
    }
    assert(ready, 'Local Next server did not become ready');
    browser = await chromium.launch({ executablePath: process.env.CHROME_PATH, headless: true });
    for (const width of [1280, 390]) {
      listing = { ...original };
      const context = await browser.newContext({ viewport: { width, height: 1000 }, reducedMotion: 'reduce' });
      const page = await context.newPage(); lastPage = page; page.setDefaultTimeout(15000);
      page.on('pageerror', error => errors.push(error.message));
      let user = owner, mode = 'save'; const saves = [];
      await context.route('**/api/market/**', async route => {
        const req = route.request(), endpoint = new URL(req.url()).pathname.replace('/api/market', '');
        const reply = (json, status = 200) => route.fulfill({ status, json });
        if (endpoint === '/auth/session') return reply({ user });
        if (endpoint === '/conversations' || endpoint === '/notifications' || endpoint === '/favorites') return reply({ items: [] });
        if (endpoint === `/listings/${listing.id}/edit`) {
          if (!user) return reply({ error: { code: 'unauthorized', message: 'Sign in to edit your listing.' } }, 401);
          if (user.id !== owner.id) return reply({ error: { code: 'not_owner', message: 'Only the owner can edit this listing.' } }, 403);
          if (req.method() === 'GET') return reply(listing);
          const body = req.postDataJSON(); saves.push(body);
          if (mode === 'ambiguous') { mode = 'save'; return reply({ error: { code: 'internal_error', message: 'Save could not be confirmed. Retry the same request safely.' } }, 503); }
          if (mode === 'stale') return reply({ error: { code: 'stale_listing', message: 'This listing changed in another session. Reload the latest listing before saving again.' } }, 409);
          assert.equal(body.expectedRevision, listing.revision);
          listing = { ...listing, ...body, revision: listing.revision + 1, ...(body.photoDataUrls ? { hasPhoto: true, photoCount: body.photoDataUrls.length } : {}) };
          return reply(listing);
        }
        if (endpoint === `/listings/${listing.id}/availability`) return reply({ listingId: listing.id, owner: listing.owner, blocked: [], today: new Date().toISOString().slice(0, 10), maxDate: '2027-11-28' });
        if (endpoint === '/wallet') return reply({ balanceOre: 0, availableOre: 0, reservedOre: 0, currency: 'SEK' });
        if (endpoint.endsWith('/owner')) return reply({ owner: listing.owner });
        if (endpoint.includes('/photos/') || endpoint.endsWith('/photo')) return route.fulfill({ status: 200, contentType: 'image/jpeg', body: fs.readFileSync(path.join(root, 'apps/web/public/demo-images/drill.jpg')) });
        return reply({ error: { code: 'fixture_unavailable', message: 'Not needed in owner edit fixture' } }, 404);
      });
      const screenshot = async name => {
        const dismiss = page.getByRole('button', { name: 'Dismiss tour invitation', exact: true });
        if (await dismiss.count()) await dismiss.click();
        await page.evaluate(() => { document.activeElement?.blur(); scrollTo(0, 0); });
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), 0, `${width} ${name} overflow`);
        const clipped = await page.locator('main button').evaluateAll(buttons => buttons.filter(button => button.scrollWidth > button.clientWidth + 1).map(button => button.textContent));
        assert.deepEqual(clipped, [], `${width} ${name} clipped controls`);
        const file = path.join(out, `${width}-${name}.png`); await page.screenshot({ path: file, fullPage: true });
        results.push({ width, name, screenshot: file });
      };
      const detail = base + '/listings/' + original.id;
      await page.goto(detail, { waitUntil: 'networkidle' });
      await page.evaluate(id => sessionStorage.setItem('demo:published-listing', id), listing.id);
      await page.goto(detail + '?published=1', { waitUntil: 'networkidle' });
      await page.getByText('Your listing was successfully published', { exact: false }).waitFor();
      await page.getByRole('link', { name: 'Edit listing', exact: true }).waitFor();
      assert(!page.url().includes('published=')); await screenshot('published-owner');
      await page.goto(detail + '?published=1', { waitUntil: 'networkidle' }); assert.equal(await page.getByText('Your listing was successfully published', { exact: false }).count(), 0);
      await page.getByRole('link', { name: 'Edit listing', exact: true }).click();
      await page.getByLabel('Title', { exact: true }).waitFor(); assert.equal(await page.getByLabel('Title', { exact: true }).inputValue(), original.title);
      await page.getByLabel('Title', { exact: true }).fill('Updated owner drill');
      await page.getByLabel('Description', { exact: true }).fill('Updated fictional drill description.');
      await page.getByLabel('City', { exact: true }).fill('Uppsala'); await page.getByLabel('Daily price (SEK)', { exact: true }).fill('230');
      await page.getByLabel('Category', { exact: true }).selectOption('outdoor');
      await page.getByRole('button', { name: 'Choose dates', exact: true }).click();
      const date = offset => new Date(Date.now() + offset * 86400000).toISOString().slice(0, 10);
      await page.getByLabel('Available from', { exact: true }).fill(date(2)); await page.getByLabel('Available until', { exact: true }).fill(date(8));
      await page.getByLabel('Choose replacement photos', { exact: true }).setInputFiles([path.join(root, 'apps/web/public/demo-images/drill.jpg'), path.join(root, 'apps/web/public/demo-images/camera.jpg')]);
      await page.getByAltText('Replacement listing photo 2').waitFor(); await screenshot('edit-ready');
      mode = 'ambiguous'; await page.getByRole('button', { name: 'Save changes', exact: true }).click();
      await page.getByRole('button', { name: 'Retry same save', exact: true }).waitFor();
      assert(await page.getByLabel('Title', { exact: true }).isDisabled()); await screenshot('retry-locked');
      await page.getByRole('button', { name: 'Retry same save', exact: true }).click();
      await page.waitForURL('**/listings/' + original.id + '*');
      await page.getByText('Your listing was successfully saved', { exact: false }).waitFor();
      assert.deepEqual(saves[0], saves[1]); assert.equal(saves[1].dailyPriceSek, 230); assert.equal(saves[1].photoDataUrls.length, 2); assert.equal(saves[1].availableFrom, date(2));
      await screenshot('saved-owner'); await page.reload({ waitUntil: 'networkidle' }); assert.equal(await page.getByText('Your listing was successfully saved', { exact: false }).count(), 0);
      await page.getByRole('link', { name: 'Edit listing', exact: true }).click(); await page.getByLabel('Title', { exact: true }).waitFor();
      mode = 'stale'; await page.getByLabel('Title', { exact: true }).fill('Stale draft'); await page.getByRole('button', { name: 'Save changes', exact: true }).click();
      await page.getByRole('button', { name: 'Reload latest listing', exact: true }).waitFor();
      assert(await page.getByRole('button', { name: 'Save changes', exact: true }).isDisabled());
      listing = { ...listing, title: 'Fresh change from another tab', revision: listing.revision + 1 };
      await screenshot('stale-conflict'); await page.getByRole('button', { name: 'Reload latest listing', exact: true }).click();
      await page.waitForFunction(() => document.querySelector('#edit-title')?.value === 'Fresh change from another tab');
      const saveCount = saves.length; await page.getByRole('link', { name: 'Cancel', exact: true }).click(); await page.waitForURL('**/listings/' + original.id); assert.equal(saves.length, saveCount);
      user = other; await page.evaluate(id => sessionStorage.setItem('demo:published-listing', id), listing.id); await page.goto(detail + '?published=1', { waitUntil: 'networkidle' }); assert.equal(await page.evaluate(() => sessionStorage.getItem('demo:published-listing')), listing.id);
      assert.equal(await page.getByRole('link', { name: 'Edit listing', exact: true }).count(), 0); assert.equal(await page.getByText('Your listing was successfully published', { exact: false }).count(), 0);
      await page.goto(detail + '/edit', { waitUntil: 'networkidle' }); await page.getByText('Only the owner can edit this listing.', { exact: true }).waitFor();
      assert.equal(await page.getByLabel('Title', { exact: true }).count(), 0); await screenshot('wrong-owner');
      user = null; await page.reload({ waitUntil: 'networkidle' }); await page.getByRole('link', { name: 'Sign in to continue →', exact: true }).waitFor();
      assert.equal(await page.getByLabel('Title', { exact: true }).count(), 0); await screenshot('signed-out');
      await context.close();
    }
    assert.deepEqual(errors, []); fs.writeFileSync(path.join(out, 'results.json'), JSON.stringify(results, null, 2));
    console.log(JSON.stringify({ status: 'PASS', scenarios: results.length, widths: [1280, 390], errors, output: out }, null, 2));
  } catch (error) { if (lastPage && !lastPage.isClosed()) { await lastPage.screenshot({ path: path.join(out, 'failure.png'), fullPage: true }); console.error(await lastPage.locator('body').innerText()); console.error('Page errors:', errors); } throw error; } finally { await browser?.close(); web.kill('SIGTERM'); fixture.close(); fs.closeSync(log); }
})().catch(error => { console.error(error); process.exitCode = 1; });
