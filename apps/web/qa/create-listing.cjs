/* Three-step listing QA. Browser API routes are isolated fixtures: no database writes,
 * real uploads, OpenAI requests or real publishes. Run against a local web server.
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright-core');
const base = process.env.QA_BASE || 'http://127.0.0.1:4362';
const out = process.env.QA_OUTPUT || '/tmp/dominique-create-listing-qa';
const photo = path.resolve(__dirname, '../public/demo-images/drill.jpg');
const secondPhoto = path.resolve(__dirname, '../public/demo-images/camera.jpg');
fs.mkdirSync(out, { recursive: true });
(async () => {
  // Reuse a public detail page as the rendered destination; publishing and identity
  // remain browser fixtures, so this never creates or edits a real listing.
  const api = process.env.QA_CATALOGUE_API || 'https://dominique-hygglo-demo-api.fly.dev';
  const catalogue = await (await fetch(api + '/v1/listings')).json();
  const publishedListing = await (await fetch(api + '/v1/listings/' + catalogue.items[0].id)).json();
  assert(publishedListing.id && publishedListing.owner?.id, 'public destination has an owner');
  const user = { id: publishedListing.owner.id, name: 'Fictional QA', email: 'qa@example.test' };
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH, headless: true });
  const results = [], errors = [];
  try {
    for (const width of [1280, 390]) for (const theme of ['light', 'dark']) {
      const context = await browser.newContext({ viewport: { width, height: 1000 }, reducedMotion: 'reduce', locale: 'sv-SE' });
      const page = await context.newPage();
      page.setDefaultTimeout(15000);
      page.on('pageerror', error => errors.push(error.message));
      let signedIn = true, suggestMode = 'title', publishMode = 200, suggestionCalls = 0; const suggestionBodies = [];
      const publishes = [];
      await context.route('**/api/market/**', async route => {
        const request = route.request(), endpoint = new URL(request.url()).pathname.replace('/api/market', '');
        const reply = (json, status = 200) => route.fulfill({ status, json });
        if (endpoint === '/auth/session') return reply({ user: signedIn ? user : null });
        if (endpoint === '/conversations' || endpoint === '/notifications') return reply({ items: [] });
        if (endpoint === '/listings/suggestions') {
          suggestionCalls++;
          const body = request.postDataJSON();
          assert.equal(body.title, 'Fictional cordless drill');
          assert(body.photoDataUrls[0].startsWith('data:image/jpeg;base64,'));
          if (suggestMode === 'error') return reply({ error: { code: 'unavailable', message: 'Suggestion fixture unavailable. Try again.' } }, 503);
          return reply({ description: 'Fictional cordless drill with two batteries. Demo item only.', category: suggestMode === 'invalid' ? 'not-a-category' : 'tools', dailyPriceSek: 150, source: suggestMode === 'vision' ? 'vision' : 'title' });
        }
        if (endpoint === '/listings' && request.method() === 'POST') {
          const body = request.postDataJSON(); publishes.push(body);
          if (publishMode !== 200) return reply({ error: { code: 'fixture_error', message: `Publish fixture ${publishMode}` } }, publishMode);
          return reply({ id: publishedListing.id, title: body.title, description: body.description, category: body.category, dailyPriceSek: body.dailyPriceSek, city: body.city, photoCount: body.photoDataUrls.length, hasPhoto: true });
        }
        return reply({ error: { code: 'fixture_unexpected', message: `Unexpected mocked endpoint: ${endpoint}` } }, 404);
      });
      const screenshot = async name => {
        await page.evaluate(t => { document.documentElement.dataset.theme = t; }, theme);
        const invite = page.getByRole('button', { name: 'Dismiss tour invitation', exact: true });
        if (await invite.count()) await invite.click();
        await page.evaluate(() => { document.activeElement?.blur(); scrollTo(0, 0); });
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
        assert.equal(overflow, 0, `${width} ${theme} ${name} overflow`);
        for (const logo of await page.locator('img[data-brand-logo]').all()) {
          await logo.evaluate(img => img.decode());
          const info = await logo.evaluate(img => ({ ok: img.complete && img.naturalWidth > 0, alt: img.getAttribute('alt'), w: img.width, h: img.height, provider: img.parentElement.dataset.providerLogo, bg: getComputedStyle(img.parentElement).backgroundColor, button: img.closest('button')?.id }));
          assert(info.ok && info.alt === '' && info.w > 0 && info.h > 0 && info.provider === 'openai' && info.button === 'regenerate-suggestions' && info.bg === 'rgb(255, 255, 255)', `${width} ${theme} ${name} OpenAI logo ${JSON.stringify(info)}`);
        }
        const clipped = await page.locator('main button').evaluateAll(buttons => buttons.filter(button => button.scrollWidth > button.clientWidth + 1).map(button => button.textContent));
        assert.deepEqual(clipped, [], `${width} ${theme} ${name}: button labels must not clip`);
        assert(!/Välj fil|Ingen fil är vald/.test(await page.locator('main').innerText()));
        const screenshotPath = path.join(out, `${width}-${theme}-${name}.png`);
        await page.screenshot({ path: screenshotPath, fullPage: true });
        results.push({ width, theme, name, overflow, screenshot: screenshotPath });
      };
      await page.goto(base + '/create', { waitUntil: 'networkidle' });
      await page.getByRole('textbox', { name: 'Title', exact: true }).waitFor();
      assert.equal(await page.locator('[aria-label="Listing progress"] li').count(), 3);
      assert(await page.getByRole('button', { name: 'Next step →', exact: true }).isDisabled());
      for (const input of await page.locator('main input[type=file]').all()) {
        assert.equal(await input.evaluate(el => getComputedStyle(el).clipPath), 'inset(50%)');
        assert.equal(await input.evaluate(el => el.getBoundingClientRect().width), 1);
      }
      const tile = page.getByRole('button', { name: 'Choose a photo', exact: true });
      const tileStyle = await tile.evaluate(el => ({ radius: getComputedStyle(el).borderRadius, ratio: el.getBoundingClientRect().width / el.getBoundingClientRect().height }));
      assert.equal(tileStyle.radius, '18px');
      assert(Math.abs(tileStyle.ratio - 4 / 3) < 0.01);
      assert.equal(await page.locator('h1').evaluate(el => getComputedStyle(el.parentElement).animationName), 'none');
      await page.emulateMedia({ reducedMotion: 'no-preference' });
      assert.equal(await page.locator('h1').evaluate(el => getComputedStyle(el.parentElement).animationDuration), '0.25s');
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await screenshot('step-1-empty');
      // Photo details are an InfoTip (hover, focus, tap), not an accordion.
      assert.equal(await page.locator('main details').count(), 0, 'no photo details accordion');
      const photoTip = page.getByRole('button', { name: 'About photos and suggestions', exact: true });
      const tipBox = page.locator('[role=tooltip]').first();
      await photoTip.focus();
      await tipBox.waitFor({ state: 'visible' });
      const photoTipText = await tipBox.innerText();
      assert.match(photoTipText, /JPEG, PNG and WebP/); assert.match(photoTipText, /optimized JPEG/); assert.match(photoTipText, /Only the cover photo and title are sent to OpenAI.*Next step or Regenerate/);
      await page.keyboard.press('Escape');
      await tipBox.waitFor({ state: 'hidden' });
      if (width === 1280) { await photoTip.hover(); await tipBox.waitFor({ state: 'visible' }); await page.mouse.move(5, 5); await tipBox.waitFor({ state: 'hidden' }); }
      else { await photoTip.click(); await tipBox.waitFor({ state: 'visible' }); await page.mouse.click(5, 400); await tipBox.waitFor({ state: 'hidden' }); }
      await page.getByLabel('Title', { exact: true }).fill('Fictional cordless drill');
      const chooserPromise = page.waitForEvent('filechooser');
      await page.getByRole('button', { name: 'Choose a photo', exact: true }).press('Enter');
      await (await chooserPromise).setFiles(photo);
      await page.getByRole('button', { name: 'Change photo 1', exact: true }).waitFor();
      // Space activates the preview tile to replace, rather than append, its image.
      const changePromise = page.waitForEvent('filechooser');
      await page.getByRole('button', { name: 'Change photo 1', exact: true }).press('Space');
      await (await changePromise).setFiles(secondPhoto);
      await page.getByRole('button', { name: 'Next step →', exact: true }).waitFor({ state: 'visible' });
      await page.waitForFunction(() => !document.querySelector('fieldset').disabled);
      assert.equal(await page.locator('main img:not([data-brand-logo])').count(), 1);
      // The same validation applies to picker and drag/drop.
      await page.locator('#listing-photos').setInputFiles({ name: 'invalid.txt', mimeType: 'text/plain', buffer: Buffer.from('not an image') });
      await page.getByRole('alert').filter({ hasText: 'Choose an image' }).waitFor();
      assert.equal(await page.locator('main img:not([data-brand-logo])').count(), 1);
      const imageBytes = fs.readFileSync(photo).toString('base64');
      await page.getByRole('button', { name: 'Add another photo', exact: true }).evaluate((el, bytes) => {
        const data = new DataTransfer();
        data.items.add(new File([Uint8Array.from(atob(bytes), c => c.charCodeAt(0))], 'fictional.jpg', { type: 'image/jpeg' }));
        el.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: data }));
        el.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: data }));
      }, imageBytes);
      await page.getByRole('button', { name: 'Remove photo 2', exact: true }).waitFor();
      await page.getByRole('button', { name: 'Remove photo 1', exact: true }).click();
      await screenshot('step-1');
      await page.locator('#listing-photos').setInputFiles([photo, photo, photo, photo, photo]);
      await page.getByRole('alert').filter({ hasText: 'up to 5 photos' }).waitFor();
      assert.equal(await page.locator('main img:not([data-brand-logo])').count(), 1);
      await page.locator('#listing-photos').setInputFiles([photo, photo, photo, photo]);
      await page.getByRole('button', { name: 'Remove photo 5', exact: true }).waitFor();
      assert.equal(await page.getByRole('button', { name: 'Add another photo', exact: true }).count(), 0);
      assert(await page.getByRole('button', { name: 'Take a photo', exact: true }).isDisabled());
      for (let index = 0; index < 4; index++) await page.getByRole('button', { name: 'Remove photo 2', exact: true }).click();
      suggestMode = 'error';
      await page.getByRole('button', { name: 'Next step →', exact: true }).click();
      await page.getByRole('alert').filter({ hasText: 'Suggestion fixture unavailable' }).waitFor();
      suggestMode = 'invalid';
      await page.getByRole('button', { name: 'Next step →', exact: true }).click();
      await page.getByRole('alert').filter({ hasText: 'suggestion could not be read' }).waitFor();
      suggestMode = 'title';
      await page.getByRole('button', { name: 'Next step →', exact: true }).click();
      await page.getByLabel('Description', { exact: true }).waitFor().catch(async error => { console.error(await page.locator('main').innerText()); throw error; });
      assert.doesNotMatch(await page.locator('main').innerText(), /Title-based suggestions|OpenAI|AI-generated/, 'no source banner outside the info tip');
      await page.getByRole('button', { name: 'About these suggestions' }).click();
      const titleTip = await page.locator('[role=tooltip]').first().innerText();
      assert.match(titleTip, /Drafted from your title only/); assert.doesNotMatch(titleTip, /AI-generated|written by AI/);
      assert.match(titleTip, /[Cc]over photo and title are sent to OpenAI when you ask/);
      assert.equal(await page.locator('img[data-brand-logo]').count(), 0, 'no OpenAI logo before a provider-backed (vision) suggestion; Next step carries none');
      await page.keyboard.press('Escape');
      await page.getByLabel('Daily price (SEK)', { exact: true }).fill('10001');
      await page.getByRole('button', { name: 'Next step →', exact: true }).click();
      assert(await page.getByLabel('Description', { exact: true }).isVisible());
      await page.getByLabel('Daily price (SEK)', { exact: true }).fill('175');
      await page.getByLabel('Description', { exact: true }).fill('Edited fictional drill description.');
      await page.getByRole('button', { name: 'Back', exact: true }).click();
      const beforeBack = suggestionCalls;
      await page.getByRole('button', { name: 'Next step →', exact: true }).click();
      assert.equal(suggestionCalls, beforeBack, 'back/next must preserve edits without regenerating');
      assert.equal(await page.getByLabel('Description', { exact: true }).inputValue(), 'Edited fictional drill description.');
      suggestMode = 'vision';
      const beforeRegen = suggestionCalls;
      await page.getByRole('button', { name: 'Regenerate suggestions', exact: true }).dblclick();
      await page.getByRole('button', { name: 'Regenerate suggestions', exact: true }).waitFor();
      assert.equal(suggestionCalls, beforeRegen + 1, 'double click sends exactly one suggestion request');
      assert.equal(await page.locator('#regenerate-suggestions img[data-brand-logo][alt=""]').count(), 1, 'OpenAI logo on Regenerate after vision source'); assert.equal(await page.getByRole('button', { name: 'Regenerate suggestions', exact: true }).count(), 1, 'accessible name unchanged');
      assert(suggestionBodies.every(b => b.photoDataUrls.length === 1), 'only the cover photo is sent');
      await page.getByRole('button', { name: 'About these suggestions' }).click();
      assert.match(await page.locator('[role=tooltip]').first().innerText(), /Drafted from your title and cover photo\. Cover photo and title are sent to OpenAI when you ask\. Price is an estimate\./);
      await page.keyboard.press('Escape');
      assert.equal(await page.getByLabel('Description', { exact: true }).inputValue(), 'Fictional cordless drill with two batteries. Demo item only.', 'vision draft visible and editable');
      await page.getByLabel('Description', { exact: true }).fill('Edited vision draft.');
      await screenshot('step-2');
      await page.getByRole('button', { name: 'Next step →', exact: true }).click();
      await page.getByLabel('Pickup city', { exact: true }).waitFor();
      await page.getByLabel('Pickup city', { exact: true }).fill('');
      await page.getByRole('button', { name: 'Next step →', exact: true }).click();
      assert.equal(publishes.length, 0, 'city is required');
      await page.getByLabel('Pickup city', { exact: true }).fill('Stockholm');
      await page.getByRole('button', { name: 'Next step →', exact: true }).click();
      await page.getByRole('button', { name: 'Publish listing →', exact: true }).waitFor();
      const callsBeforePublish = suggestionCalls;
      await screenshot('step-3');
      publishMode = 400;
      await page.getByRole('button', { name: 'Publish listing →', exact: true }).click();
      await page.getByRole('alert').filter({ hasText: 'Publish fixture 400' }).waitFor();
      assert(await page.getByRole('button', { name: 'Back', exact: true }).isEnabled());
      publishMode = 500;
      await page.getByRole('button', { name: 'Publish listing →', exact: true }).click();
      await page.getByRole('alert').filter({ hasText: 'Publish fixture 500' }).waitFor();
      assert(await page.getByRole('button', { name: 'Back', exact: true }).isDisabled());
      publishMode = 200;
      await page.clock.install();
      await page.clock.pauseAt(new Date(Date.now() + 1000));
      await page.getByRole('button', { name: 'Retry publish →', exact: true }).click();
      await page.waitForURL(url => url.pathname === `/listings/${publishedListing.id}`);
      const toast = page.locator('[data-toast="top"]').filter({ hasText: 'Your listing was successfully published' });
      await toast.waitFor();
      assert.equal(new URL(page.url()).searchParams.has('published'), false, 'consumed publish flag is removed');
      assert.equal(await page.evaluate(() => sessionStorage.getItem('demo:published-listing')), null, 'publish marker consumed once');
      await page.clock.runFor(2999);
      assert(await toast.isVisible(), 'publish confirmation remains for three seconds');
      await page.clock.runFor(1);
      await toast.waitFor({ state: 'hidden' });
      assert.equal(publishes.length, 3, 'success redirects after exactly the rejected, interrupted and recovered requests');
      assert.equal(suggestionCalls, callsBeforePublish, 'publish never requests suggestions');
      assert.deepEqual(publishes[1], publishes[2], 'interrupted publish must retry identical payload and requestId');
      assert.notEqual(publishes[0].requestId, publishes[1].requestId, 'rejected request unlocks a new attempt');
      await page.clock.resume();
      signedIn = false;
      await page.goto(base + '/create', { waitUntil: 'networkidle' });
      await page.getByRole('link', { name: 'Sign in to continue →', exact: true }).waitFor();
      assert.equal(await page.locator('main form').count(), 0);
      await context.close();
      console.log(`PASS ${width} ${theme}: keyboard, preview/change/remove, drop, validation, suggestions, navigation, publish retry, auth`);
    }
    assert.deepEqual(errors, [], 'browser runtime errors');
  } finally {
    fs.writeFileSync(path.join(out, 'results.json'), JSON.stringify({ results, errors, apiMode: 'mocked; no real publish' }, null, 2));
    await browser.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
