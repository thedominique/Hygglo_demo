import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { randomBytes, randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import express from "express";
import pg from "pg";
import request from "supertest";
import sharp from "sharp";
import { budgetedListingSuggestion } from "../../src/listingAiBudget.ts";
import { suggestionSchema } from "../../src/listingCreationSuggestions.ts";
import { createListingCreationRouter } from "../../src/listingCreation.ts";
import { hashToken } from "../../src/auth.ts";
import { runMigrations } from "../../src/db/migrate.ts";

const url = process.env.TEST_DATABASE_URL;
const enabled = { skip: url ? false : "TEST_DATABASE_URL not set" };
const categories = [{ slug: "tools", name: "Tools" }];
const draft = { description: "A red rental drill.", category: "tools", dailyPriceSek: 150 };
const response = () => Response.json({ choices: [{ message: { content: JSON.stringify(draft) } }] });
const user = randomUUID();
async function fixture(t: TestContext) {
  const schema = `test_listing_ai_${randomBytes(6).toString("hex")}`;
  const admin = new pg.Pool({ connectionString: url!, max: 1 });
  await admin.query(`CREATE SCHEMA "${schema}"`);
  const pool = new pg.Pool({ connectionString: url!, max: 5, options: `-c search_path=${schema}`, connectionTimeoutMillis: 2000, statement_timeout: 3000 });
  t.after(async () => { await pool.end(); await admin.query(`DROP SCHEMA "${schema}" CASCADE`); await admin.end(); });
  await runMigrations(pool);
  const photo = await sharp({ create: { width: 900, height: 600, channels: 3, background: "red" } }).jpeg().toBuffer();
  let calls = 0;
  const fetch: typeof globalThis.fetch = async (_url, init) => {
    calls++;
    const body = JSON.parse(String(init?.body));
    assert.equal(body.max_tokens, 450); assert.equal(body.model, "gpt-4o-mini");
    const parts = body.messages[1].content;
    assert.equal(parts.filter((p: { type: string }) => p.type === "image_url").length, 1);
    assert.equal(parts[1].image_url.detail, "low");
    const sent = await sharp(Buffer.from(parts[1].image_url.url.split(",")[1], "base64")).metadata();
    assert.equal(sent.width, 512); assert.ok(sent.height! <= 512); assert.equal(sent.exif, undefined);
    return response();
  };
  const call = (title = "Drill", id = user, provider = fetch) => budgetedListingSuggestion(pool, id, title, photo, categories, { apiKey: "mock-only", fetch: provider });
  const count = async () => Number((await pool.query("SELECT count(*) AS n FROM listing_ai_attempts")).rows[0].n);
  const add = async (n: number, id = user, old = false) => pool.query(`INSERT INTO listing_ai_attempts(user_id,input_hash,reserved_at)
    SELECT $1,repeat('0',64),now()-CASE WHEN $3 THEN interval '2 days' ELSE interval '0 days' END FROM generate_series(1,$2::int)`, [id, n, old]);
  return { pool, schema, photo, call, count, add, calls: () => calls };
}

async function childResult(f: { schema: string; photo: Buffer }, title: string) {
  const script = `import pg from 'pg';
    import { budgetedListingSuggestion as suggest } from ${JSON.stringify(new URL("../../src/listingAiBudget.ts", import.meta.url).href)};
    const pool=new pg.Pool({connectionString:process.env.TEST_DATABASE_URL,options:'-c search_path=${f.schema}'});
    let calls=0;
    const result=await suggest(pool,'${user}',${JSON.stringify(title)},Buffer.from('${f.photo.toString("base64")}','base64'),${JSON.stringify(categories)},{apiKey:'mock-only',fetch:async()=>{calls++;throw Error('must not call')}});
    console.log(JSON.stringify({source:result.source,calls}));await pool.end();`;
  const child = await promisify(execFile)(process.execPath, ["--input-type=module", "-e", script], { cwd: process.cwd(), env: { PATH: process.env.PATH, TEST_DATABASE_URL: url }, timeout: 5000 });
  return JSON.parse(child.stdout);
}
test("exact lifetime boundary50 is durable across a new process; old days never restore lifetime", enabled, async (t) => {
  const f = await fixture(t); await f.add(49, user, true);
  const vision = await f.call(); assert.equal(vision.source, "vision"); assert.deepEqual(suggestionSchema.parse(draft), draft);
  assert.equal((await f.call("Other drill")).source, "title"); assert.equal(await f.count(), 50); assert.equal(f.calls(), 1);
  assert.deepEqual(await childResult(f, "Other drill"), { source: "title", calls: 0 });
});

test("exact global daily20 and user daily5 boundaries with UTC rollover", enabled, async (t) => {
  const f = await fixture(t); await f.add(19, randomUUID());
  assert.equal((await f.call()).source, "vision");
  assert.equal((await f.call("Next drill", randomUUID())).source, "title"); assert.equal(await f.count(), 20);
  await f.pool.query("UPDATE listing_ai_attempts SET reserved_at=now()-interval '2 days'");
  for (let n = 0; n < 5; n++) assert.equal((await f.call(`New drill ${n}`)).source, "vision");
  assert.equal((await f.call("User cap")).source, "title");
  assert.equal((await f.call("Other user", randomUUID())).source, "vision");
  assert.equal(await f.count(), 26); assert.equal(f.calls(), 7);
});

test("identical cache is persistent, user scoped, hashed and expires after24h", enabled, async (t) => {
  const f = await fixture(t);
  const first = await f.call(); assert.equal(first.source, "vision");
  assert.match(first.suggestionReceipt!, /^[0-9a-f-]{36}$/);
  assert.deepEqual(await f.call(), { ...draft, source: "vision", suggestionReceipt: first.suggestionReceipt });
  const fresh = new pg.Pool({ connectionString: url!, options: `-c search_path=${f.schema}` });
  try { assert.equal((await budgetedListingSuggestion(fresh, user, "Drill", f.photo, categories, { apiKey: "mock", fetch: async () => { throw Error("cache miss"); } })).source, "vision"); }
  finally { await fresh.end(); }
  assert.equal(f.calls(), 1); assert.equal(await f.count(), 1);
  assert.equal((await f.call("Drill", randomUUID())).source, "vision");
  const rows = (await f.pool.query("SELECT * FROM listing_ai_attempts")).rows;
  assert.match(rows[0].input_hash, /^[a-f0-9]{64}$/); assert.deepEqual(rows[0].suggestion, draft);
  assert.deepEqual(Object.keys(rows[0]).sort(), ["id", "input_hash", "reserved_at", "suggestion", "suggestion_receipt", "user_id"]);
  await f.pool.query("UPDATE listing_ai_attempts SET reserved_at=now()-interval '25 hours'");
  assert.equal((await f.call()).source, "vision"); assert.equal(f.calls(), 3); assert.equal(await f.count(), 3);
  assert.equal((await budgetedListingSuggestion(f.pool, user, "Drill", f.photo, [...categories, { slug: "home", name: "Home" }], { apiKey: "mock", fetch: async () => response() })).source, "vision");
  assert.equal(await f.count(), 4); // category/prompt inputs participate in the hash
});

test("identical concurrent requests reserve once; pending returns honest title fallback", enabled, async (t) => {
  const f = await fixture(t);
  let started!: () => void; const entered = new Promise<void>((resolve) => { started = resolve; });
  let release!: () => void; const hold = new Promise<void>((resolve) => { release = resolve; });
  let calls = 0;
  const provider: typeof fetch = async () => { calls++; started(); await hold; return response(); };
  const first = f.call("Same", user, provider); await entered;
  try {
    assert.equal((await f.call("Same", user, provider)).source, "title");
    assert.deepEqual(await childResult(f, "Same"), { source: "title", calls: 0 });
    assert.equal(calls, 1); assert.equal(await f.count(), 1);
  } finally { release(); }
  assert.equal((await first).source, "vision"); assert.equal((await f.call("Same", user, provider)).source, "vision"); assert.equal(calls, 1);
  assert.deepEqual(await childResult(f, "Same"), { source: "vision", calls: 0 });
});

test("only two process slots; concurrent distinct reservations cannot overrun final allowance", enabled, async (t) => {
  const f = await fixture(t); await f.add(48, user, true);
  let entered = 0; let ready!: () => void; const started = new Promise<void>((resolve) => { ready = resolve; });
  let release!: () => void; const hold = new Promise<void>((resolve) => { release = resolve; });
  const provider: typeof fetch = async () => { if (++entered === 2) ready(); await hold; return response(); };
  const first = f.call("A", user, provider); const second = f.call("B", user, provider); await started;
  try { assert.equal((await f.call("C", user, provider)).source, "title"); assert.equal(entered, 2); assert.equal(await f.count(), 50); }
  finally { release(); }
  assert.deepEqual((await Promise.all([first, second])).map((s) => s.source), ["vision", "vision"]);
  assert.equal((await f.call("D", user, provider)).source, "title"); assert.equal(entered, 2);
});

test("two simultaneous distinct requests racing the final lifetime slot reserve at most one", enabled, async (t) => {
  const f = await fixture(t); await f.add(49, user, true);
  const result = await Promise.all([f.call("Race A"), f.call("Race B")]);
  assert.deepEqual(result.map((s) => s.source).sort(), ["title", "vision"]);
  assert.equal(await f.count(), 50); assert.equal(f.calls(), 1);
});

test("failed and ambiguous calls consume once without retries; malformed provider output stays title", enabled, async (t) => {
  const f = await fixture(t); let calls = 0;
  for (const [n, provider] of [async () => { throw Error("private failure"); }, async () => new Response("private provider error", { status: 429 }), async () => Response.json({ choices: [{ message: { content: JSON.stringify({ ...draft, category: "unknown" }) } }] })].entries()) {
    const fetch: typeof globalThis.fetch = async () => { calls++; return provider(); };
    assert.equal((await f.call(`Failure ${n}`, user, fetch)).source, "title");
    assert.equal((await f.call(`Failure ${n}`, user, fetch)).source, "title");
  }
  assert.equal(calls, 3); assert.equal(await f.count(), 3);
  assert.equal((await f.pool.query("SELECT count(*)::int AS n FROM listing_ai_attempts WHERE suggestion IS NOT NULL")).rows[0].n, 0);
});

test("locked or broken budget DB fails closed without provider IO; bounded lock wait", enabled, async (t) => {
  const f = await fixture(t); const lock = await f.pool.connect();
  try {
    await lock.query("BEGIN"); await lock.query("SELECT id FROM listing_ai_budget_lock FOR UPDATE");
    const start = Date.now(); assert.equal((await f.call()).source, "title"); assert.ok(Date.now() - start < 2500);
  } finally { await lock.query("ROLLBACK"); lock.release(); }
  assert.equal(f.calls(), 0); assert.equal(await f.count(), 0);
  await f.pool.query("DROP TABLE listing_ai_budget_lock");
  for (let n = 0; n < 3; n++) assert.equal((await f.call()).source, "title");
  assert.equal(f.calls(), 0); assert.equal(await f.count(), 0);
});

test("auth and full photo validation precede quota: unauthorized/malformed consume none", enabled, async (t) => {
  const f = await fixture(t);
  const token = randomBytes(32).toString("hex");
  await f.pool.query("INSERT INTO demo_users(id,name,email,password_hash) VALUES($1,'Budget Tester','budget@example.test','unused')", [user]);
  await f.pool.query("INSERT INTO demo_sessions(token_hash,user_id,expires_at) VALUES($1,$2,now()+interval '1 day')", [hashToken(token), user]);
  await f.pool.query("INSERT INTO categories(slug,name) VALUES('tools','Tools')");
  const app = express(); let calls = 0;
  app.use("/v1", createListingCreationRouter({ pool: f.pool, aiApiKey: "mock-only", aiFetch: async () => { calls++; return response(); } }));
  const body = { title: "Drill", photoDataUrl: `data:image/jpeg;base64,${f.photo.toString("base64")}` };
  const cookie = `demo_session=${token}`;
  assert.equal((await request(app).post("/v1/listings/suggestions").send(body)).status, 401);
  assert.equal((await request(app).post("/v1/listings/suggestions").set("Cookie", "demo_session=invalid").send(body)).status, 401);
  for (const patch of [{ title: "" }, { photoDataUrl: "https://invalid.test/image.jpg" }, { photoDataUrl: "data:image/jpeg;base64,YWJj" }]) assert.equal((await request(app).post("/v1/listings/suggestions").set("Cookie", cookie).send({ ...body, ...patch })).status, 400);
  const { photoDataUrl, ...title } = body;
  assert.equal((await request(app).post("/v1/listings/suggestions").set("Cookie", cookie).send({ ...title, photoDataUrls: [photoDataUrl, "invalid"] })).status, 400);
  assert.equal(await f.count(), 0); assert.equal(calls, 0);
  const valid = await request(app).post("/v1/listings/suggestions").set("Cookie", cookie).send(body);
  assert.equal(valid.status, 200); assert.match(valid.body.suggestionReceipt, /^[0-9a-f-]{36}$/);
  assert.deepEqual(valid.body, { ...draft, source: "vision", suggestionReceipt: valid.body.suggestionReceipt }); assert.equal(calls, 1); assert.equal(await f.count(), 1);
});
