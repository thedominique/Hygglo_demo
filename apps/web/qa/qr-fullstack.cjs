const { tsImport } = require('tsx/esm/api');
(async () => {
"use strict";
/** Isolated real-stack QR QA. No routed booking responses and no external Swish/AI calls.
 * npm run build -w @demo/contracts
 * QA_ENV_FILE=/private/main/.env PLAYWRIGHT_MODULE=/path/to/playwright-core \
 * CHROME_PATH=/path/to/chrome node apps/web/qa/qr-fullstack.cjs
 * Reads ONLY TEST_DATABASE_URL (never DATABASE_URL) from QA_ENV_FILE if needed.
 * QA_PROD_START=1 serves an existing `next build --webpack` instead of the Turbopack dev server (needed for a symlinked node_modules; dev HMR also reloads open dialogs).
 * Requires jsqr/pngjs installed locally without a lockfile change. Owns ports 4980/4981.
 */
const assert = require("node:assert/strict");
const { randomBytes, randomUUID } = require("node:crypto");
const { mkdirSync, readFileSync, createWriteStream, writeFileSync } = require("node:fs");
const { resolve } = require("node:path");
const { spawn } = require("node:child_process");
const { once } = require("node:events");
const pg = require("pg");
const { createApp } = await tsImport("../../api/src/app.ts", __filename);
const { createPool } = await tsImport("../../api/src/db/pool.ts", __filename);
const { runMigrations } = await tsImport("../../api/src/db/migrate.ts", __filename);
const { SEED_LISTINGS, SEED_USERS, seed } = await tsImport("../../api/src/db/seed.ts", __filename);
const { createPgRepository } = await tsImport("../../api/src/pgRepository.ts", __filename);
const { hashToken } = await tsImport("../../api/src/auth.ts", __filename);
const { bookingTransaction } = await tsImport("../../api/src/bookingPayments.ts", __filename);
const { postWalletEntry } = await tsImport("../../api/src/wallet.ts", __filename);
const { createSwishRepository } = await tsImport("../../api/src/swishRepository.ts", __filename);
const { SwishService } = await tsImport("../../api/src/swish.ts", __filename);
const { configuration, created, paid } = await tsImport("../../api/test/swishFixtures.ts", __filename);
const { unknownResult } = await tsImport("../../api/src/swishProvider.ts", __filename);
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright-core');
const jsQR = require('jsqr');
const { PNG } = require('pngjs');
const base = 'http://127.0.0.1:4981';
const apiBase = 'http://127.0.0.1:4980';
const root = resolve(__dirname, '../../..');
const out = resolve(root, process.env.QA_OUTPUT || 'apps/web/qa/output/qr-fullstack');
mkdirSync(out, { recursive: true });
let databaseUrl = process.env.TEST_DATABASE_URL;
if (!databaseUrl && process.env.QA_ENV_FILE) {
    // Do not load dotenv: no production URL, API key, AI key or certificate is imported.
    const match = readFileSync(process.env.QA_ENV_FILE, 'utf8').match(/^TEST_DATABASE_URL\s*=\s*(.*?)\s*$/m);
    databaseUrl = match?.[1]?.replace(/^(['"])(.*)\1$/, '$2');
}
assert(databaseUrl, 'Explicit TEST_DATABASE_URL or QA_ENV_FILE containing TEST_DATABASE_URL is required');
const schema = `test_qr_browser_${randomBytes(8).toString('hex')}`;
assert(/^test_qr_browser_[a-f0-9]{16}$/.test(schema));
const admin = new pg.Pool({ connectionString: databaseUrl, max: 1 });
const pool = createPool({ connectionString: databaseUrl, options: `-c search_path=${schema}` });
const listing = SEED_LISTINGS[0];
const renter = SEED_USERS[1];
const cookie = '2'.repeat(64);
const phoneNumber = '0701234567';
const note = 'PRIVATE_QR_FIXTURE_NOTE';
const creates = [];
const providerGets = [];
const ownedBookingIds = new Set();
const upstream = new Map();
let unknown = false;
let web;
let server;
let browser;
let schemaCreated = false;
const results = [];
const network = [];
const apiTrace = [];
const check = async (name, fn) => {
    try {
        const details = await fn();
        results.push({ name, status: 'PASS', details });
        console.log(JSON.stringify(results.at(-1)));
    } catch (error) {
        results.push({ name, status: 'FAIL', details: error.message });
        for (const [i, page] of (browser?.contexts().flatMap(c => c.pages()) || []).entries())
            await page.screenshot({ path: resolve(out, `failure-${i}.png`), fullPage: true }).catch(() => {});
        throw error;
    }
};
const shot = (page, name) => page.screenshot({ path: resolve(out, `${name}.png`), fullPage: true });
async function json(context, path, body) {
    const response = body === undefined
        ? await context.request.get(base + '/api/market' + path)
        : await context.request.post(base + '/api/market' + path, { data: body, headers: { Origin: base, ...(path.startsWith('/bookings') ? { 'X-Demo-Expected-User': renter.id } : {}) } });
    return { status: response.status(), body: await response.json() };
}
async function context(authenticated) {
    const c = await browser.newContext({ viewport: { width: authenticated ? 1280 : 390, height: 900 }, isMobile: !authenticated, hasTouch: !authenticated, serviceWorkers: 'block', reducedMotion: 'reduce' });
    if (authenticated)
        await c.addCookies([{ name: 'demo_session', value: cookie, url: base }]);
    await c.route('**/*', (route) => {
        const url = new URL(route.request().url());
        // Local real requests continue unmodified; external images/analytics/fonts are never fetched.
        return url.origin === base ? route.continue() : route.abort('blockedbyclient');
    });
    c.on('request', (req) => network.push({ method: req.method(), url: req.url(), body: req.postData() || '' }));
    return c;
}
async function accelerate(id) {
    await pool.query("UPDATE demo_bookings SET next_reconcile_at=now()-interval '1 minute' WHERE id=$1", [id]);
    await pool.query("UPDATE swish_transactions SET last_refresh_at=NULL,created_at=now()-interval '20 seconds'");
}
async function bookingRows() { return Number((await pool.query('SELECT count(*) AS n FROM demo_bookings WHERE renter_id=$1 AND request_id IS NOT NULL', [renter.id])).rows[0].n); }
async function main() {
    try {
        await admin.query(`CREATE SCHEMA "${schema}"`);
        schemaCreated = true;
        await runMigrations(pool);
        await seed(pool);
        await pool.query('INSERT INTO demo_sessions(token_hash,user_id,expires_at) VALUES($1,$2,now()+interval \'1 day\')', [hashToken(cookie), renter.id]);
        await pool.query('UPDATE listings SET daily_price_sek=150 WHERE id=$1', [listing.id]);
        const swish = new SwishService(configuration, createSwishRepository(pool), {
            create: async (input, id) => { creates.push({ ...input }); upstream.set(id, { ...input }); return created; },
            get: async (_kind, id, amountOre) => {
                providerGets.push(id);
                const input = upstream.get(id);
                assert(input);
                assert.equal(input.amountOre, amountOre);
                if (unknown)
                    return unknownResult();
                return input.scenario === 'success' ? paid : { status: 'ERROR', paymentReference: null, errorCode: 'RF07', errorMessage: 'Fictional unsuccessful test payment' };
            },
        });
        const app = createApp({ repository: createPgRepository(pool), swish, corsOrigins: [base], marketplace: { pool, secureCookies: false }, logError: e => console.error('API fixture error', e) });
        server = app.listen(4980, '127.0.0.1');
        // Observe only: Express routes and all response bodies stay real.
        server.prependListener('request', req => apiTrace.push({ method: req.method, path: req.url }));
        await once(server, 'listening');
        const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => /^(PATH|HOME|TMPDIR|USER|LOGNAME|SHELL|LANG|LC_.*|NODE_OPTIONS)$/.test(key)));
        Object.assign(env, { API_BASE_URL: apiBase, WEB_ORIGIN: base, NEXT_TELEMETRY_DISABLED: '1', DEMO_API_KEY: configuration.settings.apiKey });
        web = spawn(process.execPath, [resolve(root, 'node_modules/next/dist/bin/next'), process.env.QA_PROD_START ? 'start' : 'dev', '--hostname', '127.0.0.1', '--port', '4981'], { cwd: resolve(root, 'apps/web'), env, stdio: ['ignore', 'pipe', 'pipe'] });
        const log = createWriteStream(resolve(out, 'next.log'));
        web.stdout.pipe(log);
        web.stderr.pipe(log);
        await new Promise((done, reject) => {
            const deadline = setTimeout(() => reject(new Error('Next startup timeout')), 120000);
            const data = (chunk) => { if (/Ready in/.test(chunk.toString())) {
                clearTimeout(deadline);
                done();
            } };
            web.stdout.on('data', data);
            web.once('exit', code => { clearTimeout(deadline); reject(new Error(`Next exited ${code}`)); });
        });
        browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: true });
        await scenarios();
    }
    finally {
        await browser?.close();
        if (web && web.exitCode === null) {
            web.kill('SIGTERM');
            await once(web, 'exit');
        }
        if (server) {
            server.closeAllConnections();
            await new Promise(done => server.close(() => done()));
        }
        const finalBookingStates = schemaCreated ? (await pool.query('SELECT status,payment_status,count(*)::int AS count FROM demo_bookings WHERE id=ANY($1::uuid[]) GROUP BY status,payment_status ORDER BY status,payment_status', [[...ownedBookingIds]]).catch(() => ({ rows: [] }))).rows : [];
        await pool.end();
        let schemaRemoved = false;
        if (schemaCreated) {
            await admin.query(`DROP SCHEMA "${schema}" CASCADE`);
            schemaRemoved = (await admin.query('SELECT to_regnamespace($1) IS NULL AS gone', [schema])).rows[0].gone;
            assert(schemaRemoved, 'owned random schema removed');
        }
        await admin.end();
        const summary = { results, ownedBookings: ownedBookingIds.size, finalBookingStates, providerCreates: creates.length, providerGets: providerGets.length, schemaRemoved, apiTrace };
        writeFileSync(resolve(out, 'results.json'), JSON.stringify(summary, null, 2));
        console.log(JSON.stringify({ ownedBookings: summary.ownedBookings, finalBookingStates, providerCreates: creates.length, providerGets: providerGets.length, schemaRemoved }));
    }
}
async function scenarios() {
    const total = 15000;
    const safeKeys = ['amountOre', 'expiresAt', 'scenario', 'status'];
    async function begin(balance) {
        const desktop = await context(true), phone = await context(false);
        const page = await desktop.newPage(), handset = await phone.newPage();
        page.setDefaultTimeout(20000);
        handset.setDefaultTimeout(20000);
        await page.goto(base + '/listings/' + listing.id, { waitUntil: 'networkidle' });
        const dates = page.getByRole('button', { name: /, available$/ }).filter({ visible: true });
        for (let month = 0; month < 3 && !(await dates.count()); month++)
            await page.getByRole('button', { name: 'Next month', exact: true }).filter({ visible: true }).click();
        const day = dates.first(); await day.waitFor();
        // Keep the same DOM button: its accessible name changes after choosing the start.
        const fixedDay = await day.elementHandle();
        await fixedDay.click(); await fixedDay.click();
        await page.getByRole('button', { name: 'Request to rent', exact: true }).filter({ visible: true }).click();
        const dialog = page.getByRole('dialog');
        const next = dialog.getByRole('button', { name: 'Continue to payment', exact: true });
        if (await next.isVisible())
            await next.click();
        await dialog.getByRole('button', { name: 'Swish', exact: true }).waitFor();
        const wallet = dialog.getByRole('button', { name: 'Wallet', exact: true });
        if (balance === 0)
            assert.equal(await wallet.count(), 0, 'zero wallet not offered');
        else {
            assert.equal(await wallet.isEnabled(), true, 'wallet choice is available for partial and full balances');
            if (balance < total) {
                const hint = (await dialog.locator('#wallet-insufficient').innerText()).replace(/\s+/g, ' ');
                assert.match(hint, /Choose Wallet to use .* and pay the remaining/, 'partial wallet explains remaining Swish amount');
            }
        }
        return { desktop, phone, page, handset, dialog };
    }
    async function payQr(s, wallet = 0) {
        const swishOre = total - wallet;
        const before = creates.length, getsBefore = providerGets.length;
        await s.dialog.getByRole('button', { name: wallet ? 'Wallet' : 'Swish', exact: true }).click();
        const mobile = s.dialog.locator('input[name="demo-mobile"]');
        assert.equal(await mobile.count(), 0, 'desktop QR checkout has no phone-number field');
        await s.dialog.getByLabel('Message to the owner (optional)', { exact: true }).fill(note);
        const response = s.page.waitForResponse((r) => r.url() === base + '/api/market/bookings' && r.request().method() === 'POST');
        await s.dialog.getByRole('button', { name: wallet ? 'Pay with wallet + Swish' : 'Pay with Swish', exact: true }).click();
        const bookingResponse = await response;
        assert.equal(bookingResponse.status(), 200);
        const booking = await bookingResponse.json();
        ownedBookingIds.add(booking.id);
        assert.equal(booking.paymentFlow, 'qr');
        assert.equal(booking.paymentStatus, 'pending');
        assert.equal(booking.walletAppliedOre, wallet);
        assert.equal(booking.swishAmountOre, swishOre);
        assert.equal(booking.totalOre, total);
        assert.equal(booking.fundingSource, wallet ? 'mixed' : 'swish');
        assert.equal(booking.note, note);
        assert.equal(booking.paymentChoice, null);
        const img = s.dialog.locator('[data-payment-qr="true"]');
        await img.waitFor();
        const png = PNG.sync.read(await img.screenshot());
        const decoded = jsQR(new Uint8ClampedArray(png.data), png.width, png.height);
        assert(decoded, 'actual displayed QR screenshot decodes');
        const url = new URL(decoded.data);
        assert.equal(url.origin, base);
        assert.equal(url.pathname, '/pay');
        assert.equal(url.search, '');
        const token = new URLSearchParams(url.hash.slice(1)).get('token');
        assert.match(token, /^[a-f0-9]{64}$/);
        assert.equal(creates.length, before, 'mint and desktop polling never create provider payment');
        assert.equal(providerGets.length, getsBefore, 'mint never calls provider GET');
        const imgText = await s.dialog.innerText();
        assert.match(imgText.replace(/\s+/g, ' '), new RegExp('Total SEK ' + swishOre / 100 + '(?!\\d)'), 'QR dialog total is the Swish remainder');
        return { booking, url: url.href, token, before, getsBefore, amountOre: swishOre };
    }
    async function inspect(s, q) {
        await s.handset.goto(q.url, { waitUntil: 'networkidle' });
        await s.handset.getByRole('button', { name: 'Successful payment', exact: true }).waitFor();
        assert.equal((await s.phone.cookies()).length, 0, 'anonymous phone has no session');
        const body = (await json(s.phone, '/booking-payment-challenges/inspect', { token: q.token })).body;
        assert.deepEqual(Object.keys(body).sort(), safeKeys);
        assert.equal(body.amountOre, q.amountOre, 'challenge/QR amount is the Swish remainder');
        assert.equal(body.status, 'waiting');
        const text = await s.handset.locator('body').innerText();
        for (const secret of [renter.name, renter.email, listing.title, listing.id, q.booking.id, note, phoneNumber])
            assert(!text.includes(secret), `phone omits private fixture value ${secret}`);
        assert.equal(creates.length, q.before, 'phone GET and inspect cannot pay');
        assert.equal(providerGets.length, q.getsBefore, 'phone GET and inspect never call provider GET');
        const getResolve = await s.phone.request.get(base + '/api/market/booking-payment-challenges/resolve');
        assert(getResolve.status() >= 400);
        assert.equal(creates.length, q.before);
    }
    async function close(s) { await s.desktop.close(); await s.phone.close(); }
    await check('zero-wallet genuine QR, anonymous inspect, verified success and one winning choice', async () => {
        const s = await begin(0);
        const q = await payQr(s);
        await inspect(s, q);
        await shot(s.page, 'desktop-qr');
        await shot(s.handset, 'phone-choice');
        await s.handset.getByRole('button', { name: 'Successful payment', exact: true }).click(); await s.handset.locator("[data-bankid-simulator]").waitFor(); await s.handset.getByRole("button", { name: "Simulate verification", exact: true }).click();
        await s.handset.getByRole('heading', { name: 'Test payment verified', exact: true }).waitFor();
        await s.dialog.getByRole('heading', { name: 'Payment received', exact: true }).waitFor({ timeout: 45000 });
        assert.equal(creates.length, q.before + 1);
        assert(providerGets.length > 0, 'receipt came after authoritative provider GET');
        assert.equal(creates.at(-1).amountOre, total);
        const repeat = await json(s.phone, '/booking-payment-challenges/resolve', { token: q.token, scenario: 'success' });
        assert.equal(repeat.status, 200);
        assert.equal(repeat.body.status, 'paid');
        const conflict = await json(s.phone, '/booking-payment-challenges/resolve', { token: q.token, scenario: 'error' });
        assert.equal(conflict.status, 409);
        const row = (await json(s.desktop, '/bookings/' + q.booking.id)).body;
        assert.equal(row.id, q.booking.id);
        assert.equal(row.paymentStatus, 'paid');
        assert.equal(row.status, 'pending_approval');
        assert.equal(row.totalOre, total);
        const n = await bookingRows();
        await s.page.reload({ waitUntil: 'networkidle' });
        assert.equal(await bookingRows(), n);
        assert.equal(creates.length, q.before + 1);
        await shot(s.handset, 'phone-verified');
        await close(s);
        return { bookingId: q.booking.id, amountOre: total };
    });
    await bookingTransaction(pool, tx => postWalletEntry(tx, { userId: renter.id, amountOre: 5000, operationKey: 'fixture:' + randomUUID(), kind: 'fixture' }));
    await check('partial wallet choice: QR carries remainder; failed mixed payment restores reserved wallet, no receipt, one operation', async () => {
        const walletBefore = async () => Number((await pool.query('SELECT balance_ore FROM demo_wallets WHERE user_id=$1', [renter.id])).rows[0].balance_ore);
        const rowsBefore = await bookingRows();
        const s = await begin(5000), q = await payQr(s, 5000);
        assert.equal(await bookingRows(), rowsBefore + 1, 'exactly one booking created');
        assert.equal(await walletBefore(), 0, 'wallet portion reserved while pending');
        await inspect(s, q);
        await s.handset.getByRole('button', { name: 'Failed payment', exact: true }).click(); await s.handset.locator("[data-bankid-simulator]").waitFor(); await s.handset.getByRole("button", { name: "Simulate verification", exact: true }).click();
        await s.handset.getByRole('heading', { name: 'Payment failed', exact: true }).waitFor();
        await s.dialog.getByRole('heading', { name: 'Payment failed', exact: true }).waitFor({ timeout: 45000 });
        assert.equal(await s.dialog.locator('[data-receipt-badge]').count(), 0);
        assert.equal(creates.length, q.before + 1);
        assert.equal(creates.at(-1).amountOre, total - 5000, 'provider charged only the remainder');
        const booking = (await json(s.desktop, '/bookings/' + q.booking.id)).body;
        assert.equal(booking.paymentStatus, 'failed');
        assert.equal(booking.status, 'payment_failed');
        assert.equal(booking.walletAppliedOre + booking.walletReturnedOre >= 5000, true);
        assert.equal(booking.walletReturnedOre, 5000, 'reserved wallet restored');
        assert.equal(await walletBefore(), 5000, 'wallet balance restored');
        assert.equal(await bookingRows(), rowsBefore + 1, 'no duplicate booking');
        assert.equal(creates.length, q.before + 1, 'one provider operation');
        await shot(s.page, 'desktop-failure');
        await close(s);
    });
    await check('pure Swish choice with wallet balance: full-amount QR, failure leaves wallet untouched, no receipt', async () => {
        const bal = async () => Number((await pool.query('SELECT balance_ore FROM demo_wallets WHERE user_id=$1', [renter.id])).rows[0].balance_ore);
        const before = await bal(), s = await begin(before), q = await payQr(s, 0);
        await inspect(s, q);
        await s.handset.getByRole('button', { name: 'Failed payment', exact: true }).click(); await s.handset.locator("[data-bankid-simulator]").waitFor(); await s.handset.getByRole("button", { name: "Simulate verification", exact: true }).click();
        await s.handset.getByRole('heading', { name: 'Payment failed', exact: true }).waitFor();
        await s.dialog.getByRole('heading', { name: 'Payment failed', exact: true }).waitFor({ timeout: 45000 });
        assert.equal(await s.dialog.locator('[data-receipt-badge]').count(), 0);
        assert.equal(creates.length, q.before + 1);
        assert.equal(creates.at(-1).amountOre, total);
        const booking = (await json(s.desktop, '/bookings/' + q.booking.id)).body;
        assert.equal(booking.paymentStatus, 'failed'); assert.equal(booking.walletAppliedOre, 0);
        assert.equal(await bal(), before);
        await close(s);
    });
    await bookingTransaction(pool, tx => postWalletEntry(tx, { userId: renter.id, amountOre: 10000, operationKey: 'fixture:' + randomUUID(), kind: 'fixture' }));
    await check('full wallet funds one request without QR or provider calls', async () => {
        const s = await begin(total), n = creates.length;
        await s.dialog.getByRole('button', { name: 'Wallet', exact: true }).click();
        assert.equal(await s.dialog.locator('input[name="demo-mobile"]').count(), 0, 'desktop has no phone-number field');
        const booked = s.page.waitForResponse(r => r.url() === base + '/api/market/bookings' && r.request().method() === 'POST');
        await s.dialog.getByRole('button', { name: 'Pay with wallet', exact: true }).click();
        const walletBooking = await (await booked).json(); ownedBookingIds.add(walletBooking.id);
        assert.equal(walletBooking.walletAppliedOre, total); assert.equal(walletBooking.swishAmountOre, 0);
        await s.dialog.getByRole('heading', { name: 'Payment received', exact: true }).waitFor();
        assert.equal(creates.length, n);
        assert.equal(await s.dialog.locator('[data-payment-qr]').count(), 0);
        assert.equal(Number((await pool.query('SELECT balance_ore FROM demo_wallets WHERE user_id=$1', [renter.id])).rows[0].balance_ore), 0);
        await shot(s.page, 'desktop-wallet');
        await close(s);
    });
    await check('real mint409 race recovers chosen unknown; reload and retry never create another QR or payment', async () => {
        const s = await begin(0), q = await payQr(s);
        unknown = true; await inspect(s, q);
        // Delay only the real outgoing mint. No request/response body is mocked or fulfilled.
        const blocked = Promise.withResolvers(), release = Promise.withResolvers();
        const mintPath = base + '/api/market/bookings/' + q.booking.id + '/payment-challenge';
        await s.desktop.route(mintPath, async route => { blocked.resolve(); await release.promise; await route.continue(); }, { times: 1 });
        const mintResult = s.page.waitForResponse(r => r.url() === mintPath && r.request().method() === 'POST');
        const refresh = s.dialog.getByRole('button', { name: 'Refresh QR code', exact: true }).click();
        await Promise.race([blocked.promise, new Promise((_, fail) => setTimeout(() => fail(new Error('Mint race barrier not reached')), 20000).unref())]);
        await s.handset.getByRole('button', { name: 'Successful payment', exact: true }).click(); await s.handset.locator("[data-bankid-simulator]").waitFor(); await s.handset.getByRole("button", { name: "Simulate verification", exact: true }).click();
        await s.handset.getByRole('heading', { name: /Payment outcome unknown|Verifying test payment/ }).waitFor();
        const recovered = s.page.waitForResponse(r => r.url() === base + '/api/market/bookings/' + q.booking.id && r.request().method() === 'GET');
        release.resolve(); await refresh; assert.equal((await mintResult).status(), 409);
        assert.equal((await recovered).status(), 200, 'mint409 triggers authoritative booking recovery');
        await s.dialog.getByText('Payment outcome unknown', { exact: true }).waitFor();
        assert.equal(await s.dialog.locator('[data-payment-qr]').count(), 0);
        const n = await bookingRows();
        const requestOffset = network.length;
        await s.page.reload({ waitUntil: 'networkidle' });
        const trigger = s.page.getByRole('button', { name: /Check payment status|Recover saved request/ }).filter({ visible: true });
        if (await trigger.count()) await trigger.first().click();
        await s.page.getByRole('dialog').getByText('Payment outcome unknown', { exact: true }).waitFor();
        assert(!network.slice(requestOffset).some(r => r.method === 'POST' && r.url === mintPath), 'chosen reload does not mint');
        assert.equal(await s.page.locator('[data-payment-qr]').count(), 0, 'chosen attempt cannot mint a new QR');
        assert.equal(await s.page.locator('[data-receipt-badge]').count(), 0);
        await accelerate(q.booking.id);
        const retry = await json(s.phone, '/booking-payment-challenges/resolve', { token: q.token, scenario: 'success' });
        assert.equal(retry.status, 200);
        assert.equal(creates.length, q.before + 1);
        assert.equal(await bookingRows(), n);
        await shot(s.page, 'desktop-unknown-reloaded');
        unknown = false;
        await accelerate(q.booking.id);
        const verified = (await json(s.desktop, '/bookings/' + q.booking.id)).body;
        assert.equal(verified.paymentStatus, 'paid');
        assert.equal(verified.id, q.booking.id);
        await s.handset.getByRole('button', { name: 'Check again', exact: true }).click();
        await s.handset.getByRole('heading', { name: 'Test payment verified', exact: true }).waitFor();
        assert.equal(creates.length, q.before + 1);
        await close(s);
    });
    await check('expired unchosen token cannot pay; refresh retains same booking and amount', async () => {
        const s = await begin(0), q = await payQr(s);
        await pool.query("UPDATE demo_bookings SET payment_challenge_expires_at=now()-interval '1 second' WHERE id=$1", [q.booking.id]);
        await s.handset.goto(q.url, { waitUntil: 'networkidle' });
        await s.handset.getByRole('alert').filter({ hasText: /invalid or expired/ }).waitFor();
        const denied = await json(s.phone, '/booking-payment-challenges/resolve', { token: q.token, scenario: 'success' });
        assert([404, 410].includes(denied.status));
        assert.equal(creates.length, q.before);
        const n = await bookingRows();
        const refreshed = await json(s.desktop, '/bookings/' + q.booking.id + '/payment-challenge', {});
        assert.equal(refreshed.status, 200);
        assert.notEqual(refreshed.body.token, q.token);
        assert.equal(refreshed.body.amountOre, total);
        assert.equal(await bookingRows(), n);
        await json(s.desktop, '/bookings/' + q.booking.id + '/cancel', {});
        await shot(s.handset, 'phone-expired');
        await close(s);
    });
    await check('off-checkout UI logout and same-account login revoke old link and recover same booking with fresh QR', async () => {
        const s = await begin(0), q = await payQr(s), n = await bookingRows();
        await s.page.evaluate(() => { window.__qrFullstackDocument = 'alive'; });
        // Simulate client-side navigation, not Close: pending payments now require cancellation confirmation.
        // Keep the QR module cache alive while checkout is unmounted.
        await s.page.evaluate(() => document.querySelector('a[href="/about"]').click()); await s.page.waitForURL(base + '/about');
        await s.page.locator('summary[aria-label="Account menu for Erik Berg"]').click();
        await s.page.getByRole('button', { name: 'Log out', exact: true }).click();
        await s.page.getByRole('link', { name: 'Log in', exact: true }).waitFor();
        const denied = await json(s.phone, '/booking-payment-challenges/resolve', { token: q.token, scenario: 'success' });
        assert([404, 410].includes(denied.status)); assert.equal(creates.length, q.before);
        await s.page.getByRole('link', { name: 'Log in', exact: true }).click();
        await s.page.getByRole('button', { name: /Erik Berg.*erik@demo/ }).click();
        await s.page.waitForURL(base + '/about');
        // Existing Next links preserve the live module cache; browser Back is not a reliable
        // history contract because auth replaces entries. No goto/reload is allowed here.
        await s.page.locator('a[href="/account"]').first().click(); await s.page.waitForURL(base + '/account');
        await s.page.locator(`a[href="/listings/${listing.id}"]`).filter({ visible: true }).first().click();
        await s.page.waitForURL(base + '/listings/' + listing.id);
        assert.equal(await s.page.evaluate(() => window.__qrFullstackDocument), 'alive', 'same document keeps cache alive across auth transition');
        await s.page.getByRole('button', { name: /Check payment status|Recover saved request/ }).filter({ visible: true }).first().click();
        const qr = s.page.getByRole('dialog').locator('[data-payment-qr="true"]'); await qr.waitFor();
        const png = PNG.sync.read(await qr.screenshot()); const decoded = jsQR(new Uint8ClampedArray(png.data), png.width, png.height); assert(decoded);
        const freshToken = new URLSearchParams(new URL(decoded.data).hash.slice(1)).get('token');
        assert.notEqual(freshToken, q.token);
        const fresh = await json(s.phone, '/booking-payment-challenges/inspect', { token: freshToken });
        assert.equal(fresh.status, 200); assert.equal(fresh.body.amountOre, total); assert.equal(fresh.body.status, 'waiting');
        assert.equal((await json(s.desktop, '/bookings/' + q.booking.id)).body.id, q.booking.id);
        assert.equal(await bookingRows(), n); assert.equal(creates.length, q.before);
        await shot(s.page, 'desktop-relogin-fresh-qr'); await close(s);
    });
    await check('network contains no demo phone number or capability in paths or queries', async () => {
        assert(!network.some(r => r.url.includes(phoneNumber) || r.body.includes(phoneNumber)));
        for (const req of network) {
            const url = new URL(req.url);
            assert(!/[a-f0-9]{64}/.test(url.pathname + url.search), 'token travels only in fragment/POST body');
        }
        return { requests: network.length, providerCreates: creates.length, providerGets: providerGets.length };
    });
}
main().catch(error => { console.error(error); process.exitCode = 1; });

})().catch(error => { console.error(error); process.exitCode = 1; });
