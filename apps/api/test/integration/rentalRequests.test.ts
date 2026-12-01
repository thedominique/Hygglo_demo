import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import express from "express";
import request from "supertest";
import pg from "pg";
import { rentalRequestSchema, rentalRepliesResponseSchema, rentalInboxSchema, sessionResponseSchema } from "@demo/contracts";
import { createRentalRequestsRouter } from "../../src/rentalRequests.ts";
import { createMarketplaceRouter } from "../../src/marketplace.ts";
import { createPool } from "../../src/db/pool.ts";
import { runMigrations } from "../../src/db/migrate.ts";
import { seed, SEED_USERS, SEED_LISTINGS } from "../../src/db/seed.ts";
import { hashToken, verifyPassword } from "../../src/auth.ts";

const url = process.env.TEST_DATABASE_URL;
describe("rental requests postgres", { skip: url ? false : "TEST_DATABASE_URL not set" }, () => {
  const schema = `test_requests_${randomBytes(6).toString("hex")}`;
  let admin: pg.Pool; let pool: pg.Pool; let app: express.Express;
  let anna: string; let erik: string; let sara: string;
  const makeApp = () => {
    const result = express();
    result.use("/v1", createRentalRequestsRouter({ pool, secureCookies: true, corsOrigins: ["https://demo.example"] }));
    result.use("/v1", createMarketplaceRouter({ pool, secureCookies: true }));
    return result;
  };
  const date = (n: number) => new Date(Date.parse(new Date().toISOString().slice(0, 10)) + n * 86_400_000).toISOString().slice(0, 10);
  const login = async (n: number) => {
    const user = SEED_USERS[n]!;
    const result = await request(app).post("/v1/auth/login").send({ email: user.email, password: user.password });
    assert.equal(result.status, 200);
    return (result.headers["set-cookie"] as unknown as string[])[0]!.split(";")[0]!;
  };
  const input = () => ({ title: "Looking for a bike", description: "Fictional city bicycle for a demo trip.", city: "Stockholm", category: "transport", startDate: date(3), endDate: date(4), requestId: randomUUID() });
  before(async () => {
    admin = new pg.Pool({ connectionString: url!, max: 1 }); await admin.query(`CREATE SCHEMA "${schema}"`);
    pool = createPool({ connectionString: url!, options: `-c search_path=${schema}` });
    await runMigrations(pool); await seed(pool); app = makeApp();
    anna = await login(0); erik = await login(1); sara = await login(2);
  });
  after(async () => { await pool?.end(); await admin?.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`); await admin?.end(); });
  test("public browse, date/body/origin validation, auth ownership and persistent idempotency", async () => {
    const body = input();
    assert.equal((await request(app).post("/v1/rental-requests").send(body)).status, 401);
    assert.equal((await request(app).post("/v1/rental-requests").set("Cookie", anna).set("Origin", "https://bad.example").send(body)).status, 403);
    for (const patch of [{ startDate: date(-1) }, { endDate: date(2) }, { endDate: date(34) }, { endDate: date(366) }, { startDate: "2027-02-30" }, { ownerId: SEED_USERS[1]!.id }, { title: "x" }]) {
      assert.equal((await request(app).post("/v1/rental-requests").set("Cookie", anna).send({ ...body, ...patch })).status, 400, JSON.stringify(patch));
    }
    const posted = await Promise.all([1, 2].map(() => request(app).post("/v1/rental-requests").set("Cookie", anna).send(body)));
    assert.equal(posted[0]!.status, 200, JSON.stringify(posted[0]!.body)); assert.deepEqual(posted[0]!.body, posted[1]!.body);
    const item = rentalRequestSchema.parse(posted[0]!.body); assert.equal(item.owner.id, SEED_USERS[0]!.id); assert.equal("email" in item.owner, false);
    assert.equal((await request(app).post("/v1/rental-requests").set("Cookie", anna).send({ ...body, title: "Changed bike" })).status, 409);
    const publicResult = await request(makeApp()).get(`/v1/rental-requests/${item.id}`); assert.deepEqual(publicResult.body, item); assert.equal(publicResult.headers["cache-control"], "no-store");
    assert.equal((await request(app).get("/v1/rental-requests?q=bike&city=stockholm")).body.items.length, 1);
    assert.equal((await request(app).get("/v1/rental-requests?q=%25")).body.items.length, 0);
    assert.equal((await request(app).get("/v1/rental-requests?q[a]=x")).status, 400);
    assert.equal((await request(app).post("/v1/rental-requests").set("Cookie", anna).send({ ...body, description: "x".repeat(14000) })).status, 413);
  });
  test("private responder pairs, bidirectional replies, linked ownership, persistence and unread inbox", async () => {
    const wanted = rentalRequestSchema.parse((await request(app).post("/v1/rental-requests").set("Cookie", anna).send(input())).body);
    const path = `/v1/rental-requests/${wanted.id}/replies`;
    const message = { body: "I have a fictional demo bike.", requestId: randomUUID() };
    assert.equal((await request(app).get(path)).status, 401);
    assert.equal((await request(app).post(path).send(message)).status, 401);
    assert.equal((await request(app).post(path).set("Cookie", anna).send(message)).status, 400);
    assert.equal((await request(app).post(path).set("Cookie", erik).send({ ...message, listingId: SEED_LISTINGS[0].id })).status, 400);
    const sent = await Promise.all([1, 2].map(() => request(app).post(path).set("Cookie", erik).send(message)));
    assert.equal(sent[0]!.status, 200, JSON.stringify(sent[0]!.body)); assert.deepEqual(sent[0]!.body, sent[1]!.body);
    const threadId = sent[0]!.body.threadId as string;
    assert.equal((await request(app).post(path).set("Cookie", erik).send({ ...message, body: "Changed" })).status, 409);
    assert.equal((await request(app).post(path).set("Cookie", sara).send({ body: "Intruder", requestId: randomUUID(), threadId })).status, 403);
    assert.equal((await request(app).get(`${path}?threadId=${threadId}`).set("Cookie", sara)).status, 403);
    assert.deepEqual((await request(app).get(path).set("Cookie", sara)).body, { items: [], threads: [] });
    await request(app).post(path).set("Cookie", sara).send({ body: "A different private offer.", requestId: randomUUID() });
    const beforeRead = rentalInboxSchema.parse((await request(makeApp()).get("/v1/my-rental-requests").set("Cookie", anna)).body);
    assert.equal(beforeRead.items.find((item) => item.request.id === wanted.id)?.unread, 2);
    const ownerMessages = rentalRepliesResponseSchema.parse((await request(app).get(`${path}?threadId=${threadId}`).set("Cookie", anna)).body);
    assert.equal(ownerMessages.threads.length, 2); assert.equal(ownerMessages.items.length, 1);
    assert.equal((await request(app).post(path).set("Cookie", anna).send({ body: "Thanks! What time can we meet?", requestId: randomUUID(), threadId })).status, 200);
    const responderInbox = rentalInboxSchema.parse((await request(app).get("/v1/my-rental-requests").set("Cookie", erik)).body);
    assert.equal(responderInbox.items.find((item) => item.request.id === wanted.id)?.unread, 1);
    const messages = rentalRepliesResponseSchema.parse((await request(makeApp()).get(path).set("Cookie", erik)).body);
    assert.equal(messages.items.length, 2); assert.equal(messages.threads.length, 1); assert.equal(messages.items[1]!.sender.id, wanted.owner.id);
    assert.equal(JSON.stringify(messages).includes("A different private offer"), false);
    const afterRead = rentalInboxSchema.parse((await request(app).get("/v1/my-rental-requests").set("Cookie", erik)).body);
    assert.equal(afterRead.items.find((item) => item.request.id === wanted.id)?.unread, 0);
    assert.equal((await request(app).get("/v1/my-rental-requests")).status, 401);
  });
  test("registration creates hashed credentials and a real persisted session with duplicate/origin validation", async () => {
    const body = { name: "Fictional Demo", email: "new@demo.example", password: "fictional-password" };
    assert.equal((await request(app).post("/v1/auth/register").set("Origin", "https://bad.example").send(body)).status, 403);
    assert.equal((await request(app).post("/v1/auth/register").send({ ...body, password: "short" })).status, 400);
    const registered = await request(app).post("/v1/auth/register").send(body); assert.equal(registered.status, 201);
    const user = sessionResponseSchema.parse(registered.body).user!;
    const cookie = (registered.headers["set-cookie"] as unknown as string[])[0]!; assert.match(cookie, /HttpOnly; SameSite=Lax; Max-Age=604800; Secure/);
    assert.equal((await request(makeApp()).get("/v1/auth/session").set("Cookie", cookie.split(";")[0]!)).body.user.id, user.id);
    const stored = (await pool.query("SELECT password_hash FROM demo_users WHERE id=$1", [user.id])).rows[0].password_hash as string;
    assert.notEqual(stored, body.password); assert.equal(await verifyPassword(body.password, stored), true);
    assert.equal((await pool.query("SELECT 1 FROM demo_sessions WHERE token_hash=$1", [hashToken(cookie.split(";")[0]!.split("=")[1]!)])).rowCount, 1);
    assert.equal((await request(app).post("/v1/auth/register").send(body)).status, 409);
    assert.equal((await request(app).post("/v1/auth/login").send({ email: body.email, password: body.password })).status, 200);
  });
  test("persisted per-user request and reply caps survive router recreation without blocking idempotent retries", async () => {
    const fresh = makeApp(); let first: ReturnType<typeof input> | undefined;
    for (let n = 0; n < 10; n++) {
      const body = input(); first ??= body;
      assert.equal((await request(fresh).post("/v1/rental-requests").set("Cookie", sara).send(body)).status, 200);
    }
    assert.equal((await request(makeApp()).post("/v1/rental-requests").set("Cookie", sara).send(input())).status, 429);
    assert.equal((await request(makeApp()).post("/v1/rental-requests").set("Cookie", sara).send(first!)).status, 200);
    const wanted = rentalRequestSchema.parse((await request(makeApp()).post("/v1/rental-requests").set("Cookie", anna).send(input())).body);
    const path = `/v1/rental-requests/${wanted.id}/replies`; const message = { body: "A fictional offer", requestId: randomUUID() };
    const sent = await request(makeApp()).post(path).set("Cookie", erik).send(message); assert.equal(sent.status, 200);
    for (let n = 0; n < 100; n++) await pool.query("INSERT INTO demo_rental_replies(id,thread_id,sender_id,request_id,body) VALUES ($1,$2,$3,$4,'Fictional cap fixture')", [randomUUID(), sent.body.threadId, SEED_USERS[1]!.id, randomUUID()]);
    assert.equal((await request(makeApp()).post(path).set("Cookie", erik).send({ body: "Over cap", requestId: randomUUID() })).status, 429);
    assert.equal((await request(makeApp()).post(path).set("Cookie", erik).send(message)).status, 200);
  });
  test("expired sessions cannot post, body parsers skip unowned routes and IP caps are bounded", async () => {
    const temp = await login(0);
    await pool.query("UPDATE demo_sessions SET expires_at=now()-interval '1 second' WHERE token_hash=$1", [hashToken(temp.split("=")[1]!)]);
    assert.equal((await request(makeApp()).post("/v1/rental-requests").set("Cookie", temp).send(input())).status, 401);
    const isolated = express(); isolated.use("/v1", createRentalRequestsRouter({ pool }));
    isolated.post("/v1/photo-test", (req, res) => { res.json({ bodyWasParsed: req.body !== undefined }); });
    const passthrough = await request(isolated).post("/v1/photo-test").set("Content-Type", "application/json").send("not json");
    assert.equal(passthrough.status, 200); assert.equal(passthrough.body.bodyWasParsed, false);
    for (let n = 0; n < 30; n++) assert.equal((await request(isolated).post("/v1/auth/register").send({})).status, 400);
    const limited = await request(isolated).post("/v1/auth/register").send({});
    assert.equal(limited.status, 429); assert.equal(limited.headers["retry-after"], "60");
  });
});
