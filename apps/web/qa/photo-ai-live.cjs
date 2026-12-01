/* Explicitly opt-in paid smoke test. At most one new analysis, then exact-body
 * cache reuse; no listing is published, no booking/payment is created.
 * QA_ALLOW_PAID_AI=1 QA_BASE=https://... node apps/web/qa/photo-ai-live.cjs
 * Keep cookies and image payloads out of logs. Backend budget must be deployed.
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const sharp = require('sharp');

(async () => {
  assert.equal(process.env.QA_ALLOW_PAID_AI, '1', 'Requires explicit QA_ALLOW_PAID_AI=1');
  const base = process.env.QA_BASE || 'https://dominique-hygglo-demo.fly.dev';
  const origin = new URL(base).origin;
  const headers = { Origin: origin, 'Content-Type': 'application/json' };
  const login = await fetch(`${base}/api/market/auth/login`, {
    method: 'POST', headers, body: JSON.stringify({ email: 'erik@demo.example', password: 'Demo-Erik-2026!' }), signal: AbortSignal.timeout(15000),
  });
  assert.equal(login.status, 200, 'demo login succeeds');
  const cookie = login.headers.getSetCookie().map(c => c.split(';')[0]).join('; ');
  assert(cookie.includes('demo_session='), 'private session cookie received');
  const privateHeaders = { ...headers, Cookie: cookie };
  try {
    const photo = await sharp(fs.readFileSync(path.resolve(__dirname, '../public/demo-images/drill.jpg')))
      .resize({ width: 512, height: 512, fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 75 }).toBuffer();
    const body = JSON.stringify({ title: 'Item for rent', photoDataUrls: [`data:image/jpeg;base64,${photo.toString('base64')}`] });
    const request = async () => {
      const response = await fetch(`${base}/api/market/listings/suggestions`, { method: 'POST', headers: privateHeaders, body, signal: AbortSignal.timeout(20000) });
      assert.equal(response.status, 200, 'suggestion endpoint succeeds');
      const result = await response.json();
      assert.equal(result.source, 'vision', 'real image analysis, not title fallback');
      assert.equal(result.category, 'tools', 'neutral title + drill image classified as tools');
      assert(result.description.length > 20 && result.description.length <= 2000, 'editable description');
      assert(Number.isInteger(result.dailyPriceSek) && result.dailyPriceSek > 0 && result.dailyPriceSek <= 10000, 'bounded editable price');
      return result;
    };
    const first = await request();
    const second = await request();
    assert.deepEqual(second, first, 'identical input returns the cached draft');
    console.log(JSON.stringify({ passed: true, requests: 2, source: first.source, category: first.category, description: first.description, dailyPriceSek: first.dailyPriceSek, identicalRepeat: true, published: false }));
    console.log('Confirm the durable attempt counter increased by one, not two, separately on the API.');
  } finally {
    const logout = await fetch(`${base}/api/market/auth/logout`, { method: 'POST', headers: privateHeaders, body: '{}', signal: AbortSignal.timeout(15000) });
    assert.equal(logout.status, 200, 'test session closed');
  }
})().catch(error => { console.error(error.name + ': ' + error.message); process.exitCode = 1; });
