import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { randomBytes, randomUUID } from "node:crypto";
import pg from "pg";
import request from "supertest";
import { createApp } from "../../src/app.ts";
import { createPool } from "../../src/db/pool.ts";
import { runMigrations } from "../../src/db/migrate.ts";
import { seed, SEED_USERS, SEED_LISTINGS } from "../../src/db/seed.ts";
import { createPgRepository } from "../../src/pgRepository.ts";
import { hashPassword, hashToken } from "../../src/auth.ts";
import { bookingTransaction } from "../../src/bookingPayments.ts";
import { postWalletEntry } from "../../src/wallet.ts";

const url = process.env.TEST_DATABASE_URL;
describe("atomic listing removal and account tombstones (isolated PostgreSQL only)", { skip: url ? false : "TEST_DATABASE_URL not set" }, () => {
  const schema = `test_removal_${randomBytes(6).toString("hex")}`;
  let admin: pg.Pool; let pool: pg.Pool; let app: ReturnType<typeof createApp>;
  const date = (n = 2) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
  type User = { id: string; cookie: string; email: string };
  const person = async (): Promise<User> => {
    const id = randomUUID(), token = randomBytes(32).toString("hex"), email = `${id}@demo.example`;
    await pool.query("INSERT INTO demo_users(id,name,email,password_hash) VALUES($1,'Fictional test user',$2,$3)", [id, email, await hashPassword("Demo-Removal-2026!")]);
    await pool.query("INSERT INTO demo_sessions(token_hash,user_id,expires_at) VALUES($1,$2,now()+interval '1 day')", [hashToken(token), id]);
    return { id, cookie: `demo_session=${token}`, email };
  };
  const listing = async (user: User) => {
    const id = randomUUID();
    await pool.query("INSERT INTO listings(id,title,description,category_id,city,daily_price_sek,owner_id) VALUES($1,$2,'Fictional test listing',(SELECT id FROM categories LIMIT 1),'Test city',100,$3)", [id, `Removal ${id}`, user.id]);
    return id;
  };
  const credit = async (user: User, ore: number) => bookingTransaction(pool, (tx) => postWalletEntry(tx, { userId: user.id, amountOre: ore, kind: "fixture", operationKey: randomUUID() }));
  const balance = async (user: User) => Number((await pool.query("SELECT balance_ore FROM demo_wallets WHERE user_id=$1", [user.id])).rows[0]?.balance_ore ?? 0);
  const funded = async (owner: User, renter: User, listingId: string, options: { preference?: string; wallet?: number; status?: string; started?: boolean; completed?: boolean } = {}) => {
    const id = randomUUID(), wallet = options.wallet ?? 0, status = options.status ?? "pending_approval";
    if (wallet) await credit(renter, wallet);
    await bookingTransaction(pool, async (tx) => {
      await tx.query(`INSERT INTO demo_bookings(id,request_id,listing_id,renter_id,owner_id,start_date,end_date,days,daily_price_sek,total_price_sek,
        status,payment_status,payment_environment,wallet_applied_ore,swish_amount_ore,payment_request_id,hold_expires_at,financial_policy_version,refund_preference,
        approved_at,payment_started_at,owner_credited_at,completed_at)
        VALUES($1,$1,$2,$3,$4,$5,$5,1,100,100,$6,$7,'mss',$8,$9,$10,now()+interval '24 hours','original-source-v1',$11,
          CASE WHEN $6='confirmed' THEN now() END,CASE WHEN $12 THEN now() END,CASE WHEN $13 THEN now() END,CASE WHEN $13 THEN now() END)`,
      [id, listingId, renter.id, owner.id, date(), status, status === "pending_payment" ? "unknown" : "paid", wallet, 10000 - wallet,
        wallet < 10000 ? randomUUID() : null, options.preference ?? "original", options.started ?? false, options.completed ?? false]);
      if (wallet) await postWalletEntry(tx, { userId: renter.id, amountOre: -wallet, kind: "booking_reserve", operationKey: `booking:${id}:reserve`, bookingId: id });
    });
    return id;
  };
  const remove = (user: User, id: string) => request(app).delete(`/v1/listings/${id}`).set("Cookie", user.cookie);
  const erase = (user: User) => request(app).delete("/v1/auth/account").set("Cookie", user.cookie).set("X-Demo-Expected-User", user.id);
  const row = async (id: string) => (await pool.query("SELECT * FROM demo_bookings WHERE id=$1", [id])).rows[0];
  before(async () => {
    admin = new pg.Pool({ connectionString: url!, max: 1 }); await admin.query(`CREATE SCHEMA "${schema}"`);
    pool = createPool({ connectionString: url!, options: `-c search_path=${schema}` });
    await runMigrations(pool); await seed(pool);
    app = createApp({ repository: createPgRepository(pool), marketplace: { pool, secureCookies: false }, logError: () => {} });
  });
  after(async () => { await pool?.end(); await admin?.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`); await admin?.end(); });
  test("owner-only, origin guarded, idempotent removal refunds according to each immutable funding snapshot", async () => {
    const owner = await person(), renter = await person(), other = await person(), id = await listing(owner);
    const originals = await funded(owner, renter, id, { wallet: 2500 });
    const wallet = await funded(owner, other, id, { wallet: 1000, preference: "wallet" });
    assert.equal((await request(app).delete(`/v1/listings/${id}`)).status, 401);
    assert.equal((await remove(other, id)).status, 403);
    assert.equal((await remove(owner, id).set("Origin", "https://evil.example")).status, 403);
    const result = await remove(owner, id); assert.equal(result.status, 200, JSON.stringify(result.body)); assert.deepEqual(result.body, { ok: true });
    assert.equal((await row(originals)).status, "declined"); assert.equal((await row(originals)).original_refund_ore, 7500);
    assert.equal((await row(originals)).wallet_returned_ore, 2500); assert.equal(await balance(renter), 2500);
    assert.equal((await row(wallet)).original_refund_ore, 0); assert.equal(await balance(other), 10000);
    assert.equal((await remove(owner, id)).status, 200); assert.equal(await balance(other), 10000);
    assert.equal((await pool.query("SELECT count(*)::int AS n FROM demo_notifications WHERE booking_id=ANY($1::uuid[]) AND kind='request_declined'", [[originals, wallet]])).rows[0].n, 2);
    assert.equal((await pool.query("SELECT count(*)::int AS n FROM swish_transactions")).rows[0].n, 0);
  });
  test("removed listings are absent from browse/search/detail/photos/edit/recommendations/checkout", async () => {
    const owner = await person(), renter = await person(), id = await listing(owner);
    await pool.query("INSERT INTO listing_photos(listing_id,user_id,request_id,request_hash,mime_type,photo) VALUES($1,$2,$3,'fixture','image/jpeg',$4)", [id, owner.id, randomUUID(), Buffer.from("fixture")]);
    assert.equal((await remove(owner, id)).status, 200);
    for (const path of [`/v1/listings/${id}`, `/v1/listings/${id}/photo`, `/v1/listings/${id}/photos/1`, `/v1/listings/${id}/edit`, `/v1/listings/${id}/availability`]) {
      assert.equal((await request(app).get(path).set("Cookie", owner.cookie)).status, 404, path);
    }
    for (const path of ["/v1/listings", "/v1/catalogue", "/v1/my-listings"]) {
      const response = await request(app).get(path).set("Cookie", owner.cookie);
      assert.equal(response.status, 200, JSON.stringify(response.body)); assert.ok(!response.body.items.some((item: { id: string }) => item.id === id));
    }
    assert.equal((await request(app).get(`/v1/listings?q=${id}`)).body.total, 0);
    assert.equal((await request(app).put(`/v1/listings/${id}/edit`).set("Cookie", owner.cookie).send({})).status, 404);
    assert.equal((await request(app).post("/v1/bookings").set("Cookie", renter.cookie).send({ listingId: id, startDate: date(), endDate: date(), requestId: randomUUID() })).status, 404);
    assert.ok(!(await request(app).get("/v1/recommendations").set("Cookie", renter.cookie)).body.items.some((item: { listingId: string }) => item.listingId === id));
  });
  test("UNKNOWN/in-flight payment or active confirmed rental blocks all changes, while unsent funding safely releases", async () => {
    for (const status of ["pending_payment", "confirmed"]) {
      const owner = await person(), renter = await person(), id = await listing(owner);
      const pending = await funded(owner, renter, id, { wallet: 1000 });
      const blocker = await funded(owner, renter, id, { status, started: true });
      const before = await row(blocker), walletBefore = await balance(renter);
      const result = await remove(owner, id); assert.equal(result.status, 409);
      assert.equal(result.body.error.code, status === "confirmed" ? "active_rentals" : "payment_unresolved");
      assert.deepEqual(await row(blocker), before); assert.equal((await row(pending)).status, "pending_approval"); assert.equal(await balance(renter), walletBefore);
      assert.equal((await pool.query("SELECT removed_at FROM listings WHERE id=$1", [id])).rows[0].removed_at, null);
    }
    const owner = await person(), renter = await person(), id = await listing(owner);
    const unsent = await funded(owner, renter, id, { status: "pending_payment", wallet: 4000 });
    assert.equal((await remove(owner, id)).status, 200); assert.equal((await row(unsent)).status, "cancelled"); assert.equal(await balance(renter), 4000);
  });
  test("account deletion binds confirmation identity, rejects stale tab intent and never changes another account", async () => {
    const a = await person(), b = await person(), renter = await person(), listingA = await listing(a), listingB = await listing(b);
    const pendingB = await funded(b, renter, listingB, { wallet: 2500 });
    const beforeB = await row(pendingB);
    const sessionCounts = async () => (await pool.query("SELECT user_id,count(*)::int AS n FROM demo_sessions WHERE user_id=ANY($1::uuid[]) GROUP BY user_id ORDER BY user_id", [[a.id, b.id]])).rows;
    const beforeSessions = await sessionCounts();
    for (const expected of [undefined, "not-a-uuid", `${a.id},${b.id}`]) {
      const call = request(app).delete("/v1/auth/account").set("Cookie", b.cookie);
      if (expected !== undefined) call.set("X-Demo-Expected-User", expected);
      const response = await call;
      assert.equal(response.status, 400); assert.equal(response.body.error.code, "invalid_expected_user"); assert.equal(response.headers["set-cookie"], undefined);
    }
    // Tab A confirmed A, but another tab replaced the shared browser cookie with B.
    const stale = await request(app).delete("/v1/auth/account").set("Cookie", b.cookie).set("X-Demo-Expected-User", a.id);
    assert.equal(stale.status, 409); assert.equal(stale.body.error.code, "account_changed"); assert.equal(stale.headers["set-cookie"], undefined);
    assert.deepEqual(await row(pendingB), beforeB); assert.equal(await balance(renter), 0); assert.deepEqual(await sessionCounts(), beforeSessions);
    for (const id of [listingA, listingB]) assert.equal((await pool.query("SELECT removed_at FROM listings WHERE id=$1", [id])).rows[0].removed_at, null);
    for (const user of [a, b]) assert.equal((await pool.query("SELECT deleted_at FROM demo_users WHERE id=$1", [user.id])).rows[0].deleted_at, null);
    assert.equal((await pool.query("SELECT count(*)::int AS n FROM demo_notifications WHERE booking_id=$1", [pendingB])).rows[0].n, 0);
    // A response arriving after B signs in must not carry a cookie expiry for B.
    const removedA = await request(app).delete("/v1/auth/account").set("Cookie", a.cookie).set("X-Demo-Expected-User", a.id.toUpperCase());
    assert.equal(removedA.status, 200); assert.deepEqual(removedA.body, { ok: true }); assert.equal(removedA.headers["set-cookie"], undefined);
    assert.equal((await request(app).get("/v1/auth/session").set("Cookie", a.cookie)).body.user, null);
    assert.equal((await request(app).get("/v1/auth/session").set("Cookie", b.cookie)).body.user.id, b.id);
    assert.deepEqual(await row(pendingB), beforeB); assert.equal(await balance(renter), 0);
  });
  test("expected account identity is rechecked inside the transaction after listing locks", async () => {
    const a = await person(), b = await person(), id = await listing(a);
    const gate = await pool.connect();
    await gate.query("BEGIN"); await gate.query("SELECT id FROM listings WHERE id=$1 FOR NO KEY UPDATE", [id]);
    const pid = (await gate.query("SELECT pg_backend_pid() AS pid")).rows[0].pid;
    const pending = erase(a).then((response) => response);
    try {
      const deadline = Date.now() + 5000;
      let blocked = false;
      while (Date.now() < deadline) {
        if ((await pool.query("SELECT pid FROM pg_stat_activity WHERE datname=current_database() AND $1=ANY(pg_blocking_pids(pid))", [pid])).rowCount) { blocked = true; break; }
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
      assert.ok(blocked, "Account deletion must reach the listing-lock barrier");
      // An isolated fixture changes the stored identity only after the initial
      // authentication passed, proving that the in-transaction guard is real.
      await pool.query("UPDATE demo_sessions SET user_id=$2 WHERE token_hash=$1", [hashToken(a.cookie.slice("demo_session=".length)), b.id]);
      await gate.query("COMMIT");
      const response = await pending;
      assert.equal(response.status, 409); assert.equal(response.body.error.code, "account_changed"); assert.equal(response.headers["set-cookie"], undefined);
      assert.equal((await pool.query("SELECT removed_at FROM listings WHERE id=$1", [id])).rows[0].removed_at, null);
      for (const user of [a, b]) assert.equal((await pool.query("SELECT deleted_at FROM demo_users WHERE id=$1", [user.id])).rows[0].deleted_at, null);
    } finally { await gate.query("ROLLBACK"); gate.release(); }
  });
  test("account cascade across listings refunds once, revokes all cookies, prevents login and preserves participant history", async () => {
    const owner = await person(), renter = await person(), a = await listing(owner), b = await listing(owner);
    const history = await funded(owner, renter, a, { status: "confirmed", completed: true });
    const first = await funded(owner, renter, a, { wallet: 3000 });
    const second = await funded(owner, renter, b, { preference: "wallet" });
    const oldHistory = await row(history);
    await pool.query("INSERT INTO demo_profile_locations(user_id,manual_city,device_city) VALUES($1,'Stockholm','Göteborg')", [owner.id]);
    const another = randomBytes(32).toString("hex"); await pool.query("INSERT INTO demo_sessions(token_hash,user_id,expires_at) VALUES($1,$2,now()+interval '1 day')", [hashToken(another), owner.id]);
    const response = await erase(owner); assert.equal(response.status, 200, JSON.stringify(response.body)); assert.deepEqual(response.body, { ok: true });
    assert.equal(response.headers["set-cookie"], undefined);
    assert.equal((await row(first)).status, "declined"); assert.equal((await row(second)).status, "declined"); assert.equal(await balance(renter), 13000);
    assert.deepEqual(await row(history), oldHistory);
    assert.equal((await pool.query("SELECT count(*)::int AS n FROM listings WHERE owner_id=$1 AND removed_at IS NULL", [owner.id])).rows[0].n, 0);
    assert.equal((await pool.query("SELECT count(*)::int AS n FROM demo_sessions WHERE user_id=$1", [owner.id])).rows[0].n, 0);
    assert.equal((await pool.query("SELECT count(*)::int AS n FROM demo_profile_locations WHERE user_id=$1", [owner.id])).rows[0].n, 0);
    for (const cookie of [owner.cookie, `demo_session=${another}`]) {
      assert.equal((await request(app).get("/v1/auth/session").set("Cookie", cookie)).body.user, null);
      for (const path of ["/v1/bookings", "/v1/wallet", "/v1/my-rental-requests", "/v1/my-listings", "/v1/recommendations"]) assert.equal((await request(app).get(path).set("Cookie", cookie)).status, 401, path);
    }
    assert.equal((await request(app).post("/v1/auth/login").send({ email: owner.email, password: "Demo-Removal-2026!" })).status, 401);
    assert.equal((await erase(owner)).status, 401); assert.equal(await balance(renter), 13000);
    const surviving = await request(app).get(`/v1/bookings/${first}`).set("Cookie", renter.cookie); assert.equal(surviving.status, 200); assert.equal(surviving.body.status, "declined");
  });
  test("account deletion blocks available balance, unresolved payouts, renter requests and pending earnings without partial cascade", async () => {
    for (const blocker of ["balance", "payout", "renter", "earnings"]) {
      const owner = await person(), other = await person(), id = await listing(owner);
      const pending = await funded(owner, other, id);
      if (blocker === "balance") await credit(owner, 100);
      if (blocker === "payout") { await credit(owner, 100); await bookingTransaction(pool, async (tx) => {
        await postWalletEntry(tx, { userId: owner.id, amountOre: -100, operationKey: randomUUID(), kind: "fixture_payout_reserve" });
        await tx.query("INSERT INTO demo_wallet_payouts(id,user_id,request_id,amount_ore,swish_id,status) VALUES($1,$2,$3,100,$4,'UNKNOWN')", [randomUUID(), owner.id, randomUUID(), randomUUID()]);
      }); }
      if (blocker === "renter") await funded(other, owner, await listing(other));
      if (blocker === "earnings") await funded(owner, other, id, { status: "confirmed" });
      const response = await erase(owner); assert.equal(response.status, 409, blocker);
      assert.equal(response.body.error.code, { balance: "balance_remaining", payout: "payout_unresolved", renter: "renter_requests_pending", earnings: "pending_earnings" }[blocker]);
      assert.equal((await row(pending)).status, "pending_approval"); assert.equal((await pool.query("SELECT deleted_at FROM demo_users WHERE id=$1", [owner.id])).rows[0].deleted_at, null);
    }
  });
  test("database failure rolls back all refunds, notifications, removal flags and session revocations", async () => {
    const owner = await person(), renter = await person(), a = await listing(owner), b = await listing(owner);
    const ids = [await funded(owner, renter, a, { wallet: 1000 }), await funded(owner, renter, b, { preference: "wallet" })];
    await pool.query(`CREATE FUNCTION reject_tombstone() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'isolated test failure'; END $$`);
    await pool.query("CREATE TRIGGER reject_tombstone BEFORE UPDATE OF deleted_at ON demo_users FOR EACH ROW EXECUTE FUNCTION reject_tombstone()");
    try {
      assert.equal((await erase(owner)).status, 500); assert.equal(await balance(renter), 0);
      for (const id of ids) assert.equal((await row(id)).status, "pending_approval");
      assert.equal((await pool.query("SELECT count(*)::int AS n FROM demo_notifications WHERE booking_id=ANY($1::uuid[])", [ids])).rows[0].n, 0);
      assert.equal((await pool.query("SELECT count(*)::int AS n FROM listings WHERE id=ANY($1::uuid[]) AND removed_at IS NULL", [[a, b]])).rows[0].n, 2);
      assert.equal((await request(app).get("/v1/auth/session").set("Cookie", owner.cookie)).body.user.id, owner.id);
    } finally { await pool.query("DROP TRIGGER reject_tombstone ON demo_users"); }
  });
  test("concurrent approval/removal and checkout/removal serialize without double refunds or public resurrection", async () => {
    const owner = await person(), renter = await person(), id = await listing(owner);
    const booking = await funded(owner, renter, id, { wallet: 10000 });
    const [approval, removal] = await Promise.all([request(app).post(`/v1/bookings/${booking}/approve`).set("Cookie", owner.cookie).send({}), remove(owner, id)]);
    assert.ok([200, 409].includes(approval.status)); assert.ok([200, 409].includes(removal.status));
    if (removal.status === 200) { assert.equal((await row(booking)).status, "declined"); assert.equal(await balance(renter), 10000); }
    else { assert.equal(approval.status, 200); assert.equal((await row(booking)).status, "confirmed"); assert.equal(await balance(renter), 0); }
    const second = await listing(owner); await credit(renter, 10000);
    const [checkout, removed] = await Promise.all([request(app).post("/v1/bookings").set("Cookie", renter.cookie).send({ listingId: second, startDate: date(), endDate: date(), requestId: randomUUID(), useBalance: true, expectedWalletAppliedOre: 10000 }), remove(owner, second)]);
    assert.equal(removed.status, 200, JSON.stringify(removed.body)); assert.ok([200, 404].includes(checkout.status), JSON.stringify(checkout.body));
    const bookings = (await pool.query("SELECT status FROM demo_bookings WHERE listing_id=$1", [second])).rows;
    assert.ok(bookings.every((booking) => booking.status === "declined"));
  });
  test("cross-listing concurrent removals lock shared renters' wallets in stable order", async () => {
    const owner = await person(), r1 = await person(), r2 = await person(), a = await listing(owner), b = await listing(owner);
    await funded(owner, r1, a, { preference: "wallet" }); await funded(owner, r2, a, { preference: "wallet" });
    await funded(owner, r2, b, { preference: "wallet" }); await funded(owner, r1, b, { preference: "wallet" });
    const results = await Promise.all([remove(owner, a), remove(owner, b)]);
    for (const response of results) assert.equal(response.status, 200, JSON.stringify(response.body));
    assert.equal(await balance(r1), 20000); assert.equal(await balance(r2), 20000);
  });
  test("deletion queued before an edit wins without resurrecting listing metadata or photos", async () => {
    const owner = await person(), id = await listing(owner);
    const original = (await pool.query("SELECT * FROM listings WHERE id=$1", [id])).rows[0];
    const gate = await pool.connect();
    await gate.query("BEGIN"); await gate.query("SELECT id FROM listings WHERE id=$1 FOR NO KEY UPDATE", [id]);
    const pid = (await gate.query("SELECT pg_backend_pid() AS pid")).rows[0].pid;
    const waitFor = async (count: number) => {
      const deadline = Date.now() + 5000;
      while (Date.now() < deadline) {
        const blocked = await pool.query("SELECT pid FROM pg_stat_activity WHERE datname=current_database() AND cardinality(pg_blocking_pids(pid))>0 AND query LIKE '%FROM listings WHERE id=%FOR NO KEY UPDATE%'");
        if (blocked.rowCount! >= count) return;
        // This is an isolated database lock barrier, not a timing guess.
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
      assert.fail(`Did not reach listing lock barrier ${pid}`);
    };
    const removal = remove(owner, id).then((result) => result);
    try {
      await waitFor(1);
      const edit = request(app).put(`/v1/listings/${id}/edit`).set("Cookie", owner.cookie).send({
        title: "Must not resurrect", description: original.description, category: (await pool.query("SELECT slug FROM categories WHERE id=$1", [original.category_id])).rows[0].slug,
        city: original.city, dailyPriceSek: original.daily_price_sek, expectedRevision: 1, requestId: randomUUID(),
      }).then((result) => result);
      await waitFor(2); await gate.query("COMMIT");
      assert.equal((await removal).status, 200); assert.equal((await edit).status, 404);
      const after = (await pool.query("SELECT * FROM listings WHERE id=$1", [id])).rows[0];
      assert.equal(after.title, original.title); assert.equal(after.edit_revision, 1); assert.ok(after.removed_at);
    } finally { await gate.query("ROLLBACK"); gate.release(); }
  });
  test("removed listings leave an otherwise positive collaborative recommendation snapshot", async () => {
    const owner = await person(), target = await person(), peer1 = await person(), peer2 = await person();
    const a = await listing(owner), b = await listing(owner), candidate = await listing(owner);
    const completed = async (user: User, listingId: string, offset: number) => {
      const day = date(offset);
      await pool.query(`INSERT INTO demo_bookings(id,request_id,listing_id,renter_id,owner_id,start_date,end_date,days,daily_price_sek,total_price_sek,status,payment_status)
        VALUES($1,$2,$3,$4,$5,$6,$6,1,100,100,'confirmed','paid')`, [randomUUID(), randomUUID(), listingId, user.id, owner.id, day]);
    };
    for (const [index, user] of [target, peer1, peer2].entries()) for (const id of [a, b]) await completed(user, id, -index - 1);
    for (const [index, user] of [peer1, peer2].entries()) await completed(user, candidate, -index - 1);
    const recommendations = () => request(app).get("/v1/recommendations").set("Cookie", target.cookie);
    assert.ok((await recommendations()).body.items.some((item: { listingId: string }) => item.listingId === candidate));
    assert.equal((await remove(owner, candidate)).status, 200);
    assert.ok(!(await recommendations()).body.items.some((item: { listingId: string }) => item.listingId === candidate));
    const browse = await request(app).get("/v1/catalogue").set("Cookie", target.cookie);
    assert.ok(!browse.body.items.some((item: { id: string }) => item.id === candidate));
  });
  test("every independent router rejects a tombstoned identity even if a stale session row exists", async () => {
    const owner = await person(); assert.equal((await erase(owner)).status, 200);
    const token = randomBytes(32).toString("hex"), cookie = `demo_session=${token}`;
    await pool.query("INSERT INTO demo_sessions(token_hash,user_id,expires_at) VALUES($1,$2,now()+interval '1 day')", [hashToken(token), owner.id]);
    assert.equal((await request(app).get("/v1/auth/session").set("Cookie", cookie)).body.user, null);
    for (const path of ["/v1/bookings", "/v1/wallet", "/v1/my-rental-requests", "/v1/my-listings", "/v1/recommendations", `/v1/listings/${randomUUID()}/edit`]) {
      assert.equal((await request(app).get(path).set("Cookie", cookie)).status, 401, path);
    }
    assert.equal((await request(app).post("/v1/listings").set("Cookie", cookie).send({})).status, 401);
    assert.equal((await request(app).post("/v1/rental-requests").set("Cookie", cookie).send({})).status, 401);
    assert.equal((await request(app).delete("/v1/auth/account").set("Cookie", cookie)).status, 401);
  });
  test("legacy confirmed rental removal uses Stockholm day, independent of database session timezone", async () => {
    let crossedMidnight = false;
    // The two session dates span 26 hours: at least one differs from Stockholm
    // at every real instant. No server clock mutation or production test hook.
    for (const timezone of ["Etc/GMT+12", "Pacific/Kiritimati"]) {
      const shiftedPool = createPool({ connectionString: url!, options: `-c search_path=${schema} -c TimeZone=${timezone}` });
      try {
        const days = (await shiftedPool.query<{ stockholm: string; previous: string; session: string }>(`SELECT
          (transaction_timestamp() AT TIME ZONE 'Europe/Stockholm')::date::text AS stockholm,
          ((transaction_timestamp() AT TIME ZONE 'Europe/Stockholm')::date-1)::text AS previous,
          CURRENT_DATE::text AS session`)).rows[0]!;
        crossedMidnight ||= days.stockholm !== days.session;
        const shiftedApp = createApp({ repository: createPgRepository(shiftedPool), marketplace: { pool: shiftedPool }, logError: () => {} });
        for (const [endDate, expected] of [[days.stockholm, 409], [days.previous, 200]] as const) {
          const owner = await person(), renter = await person(), id = await listing(owner), bookingId = randomUUID();
          await pool.query(`INSERT INTO demo_bookings(id,request_id,listing_id,renter_id,owner_id,start_date,end_date,days,daily_price_sek,total_price_sek,status,payment_status)
            VALUES($1,$1,$2,$3,$4,$5,$5,1,100,100,'confirmed','not_paid')`, [bookingId, id, renter.id, owner.id, endDate]);
          const before = await row(bookingId);
          const response = await request(shiftedApp).delete(`/v1/listings/${id}`).set("Cookie", owner.cookie);
          assert.equal(response.status, expected, `${timezone} session=${days.session} Stockholm=${days.stockholm} rental end=${endDate}: ${JSON.stringify(response.body)}`);
          if (expected === 409) assert.equal(response.body.error.code, "active_rentals");
          assert.deepEqual(await row(bookingId), before);
        }
      } finally { await shiftedPool.end(); }
    }
    assert.ok(crossedMidnight, "At least one database session day must differ from Stockholm");
  });
  test("seed never restores tombstoned seed listings/users", async () => {
    const user = SEED_USERS[4]!, id = SEED_LISTINGS[1]!.id;
    await pool.query("UPDATE demo_users SET deleted_at=now() WHERE id=$1", [user.id]);
    await pool.query("UPDATE listings SET removed_at=now() WHERE id=$1", [id]);
    await seed(pool);
    assert.ok((await pool.query("SELECT deleted_at FROM demo_users WHERE id=$1", [user.id])).rows[0].deleted_at);
    assert.ok((await pool.query("SELECT removed_at FROM listings WHERE id=$1", [id])).rows[0].removed_at);
  });
});
