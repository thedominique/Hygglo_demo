/* Cover-photo choice QA: Make cover (keyboard) and desktop drag reorder. Mocked API only. */
const assert = require('node:assert/strict');
const path = require('node:path');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright-core');
const base = process.env.QA_BASE || 'http://127.0.0.1:4530';
const dir = path.resolve(__dirname, '../public/demo-images');
const files = ['drill.jpg', 'camera.jpg', 'bike.jpg'].map(f => path.join(dir, f));
const user = { id: '10000000-0000-4000-8000-000000000001', name: 'Fictional QA', email: 'qa@example.test' };
(async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH, headless: true });
  try {
    for (const width of [390, 1280]) {
      const page = await (await browser.newContext({ viewport: { width, height: 1000 }, reducedMotion: 'reduce' })).newPage();
      page.setDefaultTimeout(15000);
      const errors = []; page.on('pageerror', e => errors.push(e.message));
      let calls = 0; const bodies = [], publishes = [];
      await page.context().route('**/api/market/**', async route => {
        const req = route.request(), ep = new URL(req.url()).pathname.replace('/api/market', ''), reply = (json, status = 200) => route.fulfill({ status, json });
        if (ep === '/auth/session') return reply({ user });
        if (ep === '/conversations' || ep === '/notifications') return reply({ items: [] });
        if (ep === '/listings/suggestions') { calls++; bodies.push(req.postDataJSON()); return reply({ description: 'Fictional drill. Demo item only.', category: 'tools', dailyPriceSek: 150, source: 'vision' }); }
        if (ep === '/listings' && req.method() === 'POST') { const b = req.postDataJSON(); publishes.push(b); return reply({ id: '20000000-0000-4000-8000-000000000001', title: b.title, description: b.description, category: b.category, dailyPriceSek: b.dailyPriceSek, city: b.city, photoUrls: [] }); }
        return reply({ error: { code: 'x', message: ep } }, 404);
      });
      await page.goto(base + '/create', { waitUntil: 'networkidle' });
      await page.getByRole('textbox', { name: 'Title', exact: true }).fill('Fictional cordless drill');
      await page.locator('#listing-photos').setInputFiles(files);
      await page.getByRole('img', { name: /Your listing photo 3/ }).waitFor();
      const srcs = () => page.locator('img[alt^="Your listing photo"]').evaluateAll(l => l.map(i => i.src));
      const [a, b, c] = await srcs();
      assert.equal(await page.getByRole('button', { name: /^Make cover/ }).count(), 2, 'one per non-cover photo');
      assert.equal(await page.locator('[aria-current=true]').count(), 1);
      await page.getByRole('button', { name: 'Next step →', exact: true }).click();
      await page.getByLabel('Description', { exact: true }).waitFor();
      assert.equal(calls, 1); assert.equal(bodies[0].photoDataUrls.length, 1); assert.equal(bodies[0].photoDataUrls[0], a);
      await page.getByRole('button', { name: 'Back', exact: true }).click();
      // keyboard Make cover on photo 3
      const mc = page.getByRole('button', { name: 'Make cover, photo 3' });
      await mc.focus(); await page.keyboard.press('Enter');
      assert.deepEqual(await srcs(), [c, a, b]);
      assert.equal(await page.locator('[aria-current=true]').count(), 1);
      assert.match(await page.locator('[aria-current=true]').innerText(), /Cover/);
      if (width === 1280) {
        await page.locator('button[aria-label="Change photo 3"]').dragTo(page.locator('button[aria-label="Change photo 1"]'));
        assert.deepEqual(await srcs(), [b, c, a], 'drag thumbnail to first');
      }
      const expected = await srcs();
      await page.getByRole('button', { name: 'Next step →', exact: true }).click();
      await page.getByLabel('Description', { exact: true }).waitFor();
      assert.equal(calls, 1, 'reorder triggers no AI call');
      assert.equal(await page.getByLabel('Description', { exact: true }).inputValue(), 'Fictional drill. Demo item only.');
      await page.getByRole('button', { name: 'Regenerate suggestions', exact: true }).click();
      await page.getByRole('button', { name: 'Regenerate suggestions', exact: true }).waitFor();
      assert.equal(calls, 2); assert.equal(bodies[1].photoDataUrls.length, 1); assert.equal(bodies[1].photoDataUrls[0], expected[0].replace(/^/, ''), 'regenerate uses new cover');
      await page.getByRole('button', { name: 'Next step →', exact: true }).click();
      await page.getByLabel('Pickup city', { exact: true }).fill('Stockholm');
      await page.getByRole('button', { name: 'Next step →', exact: true }).click();
      await page.getByRole('button', { name: 'Publish listing →', exact: true }).click();
      await page.waitForURL(u => u.pathname === '/listings/20000000-0000-4000-8000-000000000001');
      assert.deepEqual(publishes[0].photoDataUrls, expected, 'publish array in chosen order');
      assert.equal(calls, 2); assert.deepEqual(errors, []);
      console.log(`PASS ${width}`);
    }
  } finally { await browser.close(); }
})().catch(e => { console.error(e); process.exit(1); });
