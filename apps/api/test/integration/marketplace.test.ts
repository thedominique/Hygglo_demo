import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import request from "supertest";
import pg from "pg";
import { availabilitySchema, bookingSchema, conversationSchema, messageSchema, sessionResponseSchema } from "@demo/contracts";
import { createApp } from "../../src/app.ts";
import { createPool } from "../../src/db/pool.ts";
import { runMigrations } from "../../src/db/migrate.ts";
import { seed, SEED_USERS, SEED_LISTINGS } from "../../src/db/seed.ts";
import { createPgRepository } from "../../src/pgRepository.ts";
import { hashToken } from "../../src/auth.ts";

const url = process.env.TEST_DATABASE_URL;
describe("marketplace postgres", { skip: url ? false : "TEST_DATABASE_URL not set" }, () => {
  const schema = `test_marketplace_${randomBytes(6).toString("hex")}`;
  let admin: pg.Pool; let pool: pg.Pool; let app: ReturnType<typeof createApp>;
  let anna: string; let erik: string; let sara: string;
  const tools = SEED_LISTINGS[0].id; const outdoors = SEED_LISTINGS[2].id;
  const date = (offset: number) => new Date(Date.parse(new Date().toISOString().slice(0, 10)) + offset * 86_400_000).toISOString().slice(0, 10);
  const makeApp = () => createApp({ repository: createPgRepository(pool), marketplace: { pool, secureCookies: true }, corsOrigins: ["https://demo.example"], logError: () => {} });
  const login = async (index: number) => {
    const user = SEED_USERS[index]!;
    const response = await request(app).post("/v1/auth/login").send({ email: user.email, password: user.password });
    assert.equal(response.status, 200, JSON.stringify(response.body));
    assert.equal(sessionResponseSchema.parse(response.body).user?.id, user.id);
    const cookie = (response.headers["set-cookie"] as unknown as string[])[0]!;
    assert.match(cookie, /HttpOnly; SameSite=Lax; Max-Age=604800; Secure/);
    return cookie.split(";")[0]!;
  };
  before(async () => {
    admin = new pg.Pool({ connectionString: url!, max: 1 }); await admin.query(`CREATE SCHEMA "${schema}"`);
    pool = createPool({ connectionString: url!, options: `-c search_path=${schema}` });
    await runMigrations(pool); await seed(pool); app = makeApp();
    anna = await login(0); erik = await login(1); sara = await login(2);
  });
  after(async () => { await pool?.end(); await admin?.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`); await admin?.end(); });

  test("sessions survive app recreation, hash tokens, expire and revoke", async () => {
    const persisted = await request(makeApp()).get("/v1/auth/session").set("Cookie", anna);
    assert.equal(persisted.body.user.name, "Anna Lind"); assert.equal(persisted.headers["cache-control"], "no-store");
    const token = anna.split("=")[1]!;
    assert.equal((await pool.query("SELECT 1 FROM demo_sessions WHERE token_hash=$1", [hashToken(token)])).rowCount, 1);
    assert.equal((await pool.query("SELECT 1 FROM demo_sessions WHERE token_hash=$1", [token])).rowCount, 0);
    for (const email of ["missing@demo.example", "anna@demo.example"]) {
      const bad = await request(app).post("/v1/auth/login").send({ email, password: "wrong" });
      assert.equal(bad.status, 401); assert.equal(bad.body.error.code, "invalid_credentials");
    }
    const temp = await login(0);
    await pool.query("UPDATE demo_sessions SET expires_at=now()-interval '1 second' WHERE token_hash=$1", [hashToken(temp.split("=")[1]!)]);
    assert.deepEqual((await request(app).get("/v1/auth/session").set("Cookie", temp)).body, { user: null });
    const toRevoke = await login(0);
    const logout = await request(app).post("/v1/auth/logout").set("Cookie", toRevoke).send({});
    assert.deepEqual(logout.body, { ok: true }); assert.match((logout.headers["set-cookie"] as unknown as string[])[0]!, /Max-Age=0/);
    assert.equal((await request(app).get("/v1/bookings").set("Cookie", toRevoke)).status, 401);
    assert.equal((await request(app).post("/v1/auth/logout").set("Origin", "https://untrusted.example").send({})).status, 403);
  });
  // Funding/approval, concurrency and cancellation are covered in bookingPayments.test.ts.
  test("availability is public but unconfigured checkout cannot fabricate an unpaid confirmation", async () => {
    const available = await request(app).get(`/v1/listings/${tools}/availability`);
    assert.equal(available.status, 200); assert.equal(available.headers["cache-control"], "no-store");
    assert.equal(availabilitySchema.parse(available.body).owner.name, "Anna Lind");
    assert.equal(available.body.checkoutAvailable, false);
    const input = { listingId: tools, startDate: date(0), endDate: date(1), requestId: randomUUID() };
    assert.equal((await request(app).post("/v1/bookings").send(input)).status, 401);
    assert.equal((await request(app).post("/v1/bookings").set("Cookie", anna).send(input)).status, 403);
    assert.equal((await request(app).post("/v1/bookings").set("Cookie", erik).send(input)).status, 503);
    const bookings = (await request(app).get("/v1/bookings").set("Cookie", erik)).body.items;
    assert.ok(bookings.length > 0);
    assert.ok(bookings.every((item: unknown) => bookingSchema.parse(item).paymentStatus === "not_paid"));
  });
  test("retired favorite routes return404 and preserve historical rows, listings and bookings", async () => {
    await pool.query("INSERT INTO demo_favorites(user_id,listing_id) VALUES($1,$2)", [SEED_USERS[0]!.id, outdoors]);
    const snapshot = async () => (await pool.query(`SELECT
      (SELECT jsonb_agg(to_jsonb(f) ORDER BY user_id,listing_id) FROM demo_favorites f) AS favorites,
      (SELECT jsonb_agg(to_jsonb(l) ORDER BY id) FROM listings l) AS listings,
      (SELECT jsonb_agg(to_jsonb(b) ORDER BY id) FROM demo_bookings b) AS bookings`)).rows;
    const before = await snapshot();
    for (const cookie of [undefined, anna, erik]) {
      for (const [method, path] of [["get", "/v1/favorites"], ["put", `/v1/favorites/${tools}`], ["delete", `/v1/favorites/${outdoors}`]] as const) {
        const req = request(makeApp())[method](path);
        if (cookie) req.set("Cookie", cookie);
        const response = await req.send({});
        assert.equal(response.status, 404);
        assert.deepEqual(response.body, { error: { code: "not_found", message: "Resource not found." } });
      }
    }
    assert.deepEqual(await snapshot(), before);
  });
  test("conversations deduplicate, authorize both members, and preserve message idempotency and data on seed", async () => {
    assert.equal((await request(app).post("/v1/conversations").set("Cookie", anna).send({ listingId: tools })).status, 403);
    const start = () => request(app).post("/v1/conversations").set("Cookie", erik).send({ listingId: tools });
    const results = await Promise.all([start(), start()]); assert.equal(results[0]!.status, 200);
    const conversation = conversationSchema.parse(results[0]!.body); assert.deepEqual(results[0]!.body, results[1]!.body);
    assert.equal(conversation.otherUser.name, "Anna Lind");
    const path = `/v1/conversations/${conversation.id}/messages`;
    assert.equal((await request(app).get(path).set("Cookie", sara)).status, 403);
    assert.equal((await request(app).post(path).set("Cookie", sara).send({ body: "No", requestId: randomUUID() })).status, 403);
    assert.equal((await request(app).post(path).set("Cookie", erik).send({ body: " ", requestId: randomUUID() })).status, 400);
    const input = { body: "Hello! Fictional demo rental.", requestId: randomUUID() };
    const sent = await Promise.all([1, 2].map(() => request(app).post(path).set("Cookie", erik).send(input)));
    assert.equal(sent[0]!.status, 200); assert.deepEqual(sent[0]!.body, sent[1]!.body);
    assert.equal(messageSchema.parse(sent[0]!.body).sender.name, "Erik Berg");
    assert.equal((await request(app).post(path).set("Cookie", erik).send({ ...input, body: "changed" })).status, 409);
    const reply = await request(app).post(path).set("Cookie", anna).send({ body: "Available, welcome!", requestId: randomUUID() });
    assert.equal(messageSchema.parse(reply.body).sender.name, "Anna Lind");
    const unread = async (cookie: string) => conversationSchema.parse((await request(makeApp()).get("/v1/conversations").set("Cookie", cookie)).body.items[0]).unreadCount;
    assert.equal(await unread(anna), 1); assert.equal(await unread(erik), 1);
    // Preview and fetching a thread do not mark anything read without acknowledging a fetched incoming message.
    await request(app).get(path).set("Cookie", anna);
    assert.equal(await unread(anna), 1);
    const readPath = `/v1/conversations/${conversation.id}/read`;
    assert.equal((await request(app).post(readPath).send({ lastMessageId: sent[0]!.body.id })).status, 401);
    assert.equal((await request(app).post(readPath).set("Cookie", anna).send({ lastMessageId: "bad" })).status, 400);
    assert.equal((await request(app).post(readPath).set("Cookie", sara).send({ lastMessageId: sent[0]!.body.id })).status, 403);
    assert.equal((await request(app).post(readPath).set("Cookie", anna).send({ lastMessageId: reply.body.id })).status, 400);
    assert.equal((await request(app).post(readPath).set("Cookie", anna).send({ lastMessageId: randomUUID() })).status, 400);
    // A new incoming message between fetching and acknowledging must remain unread.
    const later = await request(app).post(path).set("Cookie", erik).send({ body: "Another fictional question", requestId: randomUUID() });
    assert.equal((await request(app).post(readPath).set("Cookie", anna).send({ lastMessageId: sent[0]!.body.id })).status, 200);
    assert.equal(await unread(anna), 1); assert.equal(await unread(erik), 1);
    const receipts = (await request(app).get(path).set("Cookie", erik)).body.items;
    assert.ok(messageSchema.parse(receipts[0]).readAt); assert.equal(messageSchema.parse(receipts[2]).readAt, null);
    assert.equal((await request(app).post(readPath).set("Cookie", anna).send({ lastMessageId: later.body.id })).status, 200);
    assert.equal(await unread(anna), 0);
    await request(app).post(readPath).set("Cookie", anna).send({ lastMessageId: sent[0]!.body.id });
    assert.equal(await unread(anna), 0); // an older tab cannot regress the watermark
    assert.equal(await unread(erik), 1); // read state belongs to the other user
    const preview = conversationSchema.parse((await request(app).get("/v1/conversations").set("Cookie", anna)).body.items[0]);
    assert.equal(preview.lastMessageSender?.name, "Erik Berg"); assert.equal(preview.lastMessage, later.body.body); assert.ok(preview.lastMessageAt);
    await seed(pool);
    assert.equal((await pool.query("SELECT count(*)::int AS n FROM demo_users")).rows[0].n, SEED_USERS.length);
    const messages = await request(makeApp()).get(path).set("Cookie", erik); assert.equal(messages.body.items.length, 3);
    assert.equal((await request(app).get("/v1/conversations").set("Cookie", anna)).body.items[0].otherUser.name, "Erik Berg");
    assert.equal((await request(app).get("/v1/conversations").set("Cookie", sara)).body.items.length, 0);
    assert.ok((await request(app).get("/v1/bookings").set("Cookie", sara)).body.items.every((item: unknown) => bookingSchema.parse(item).paymentStatus === "not_paid"));
  });
});
