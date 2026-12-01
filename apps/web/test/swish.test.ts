import assert from "node:assert/strict";
import { test } from "node:test";
import { SWISH_MAX_AMOUNT_ORE, type SwishTransaction } from "@demo/contracts";
import { formatOre, parseSekToOre } from "../lib/swish-amount";
import { isPending, pollUntilSettled, rememberTransaction } from "../lib/swish-poll";
import { handleConfig, handleCreate, handleGet, type ProxyDeps } from "../lib/swish-proxy";

const ID = "1450b79c-66a4-42a7-9a7c-e31abc4be123";
const tx = (over: Partial<SwishTransaction> = {}): SwishTransaction => ({
  id: ID, environment: "mss", kind: "payment", amountOre: 1000, currency: "SEK", scenario: "success", status: "CREATED",
  upstreamId: "A".repeat(32), paymentReference: null, errorCode: null, errorMessage: null, callbackReceived: false,
  createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z", ...over,
});
const config = { environment: "mss", available: true, merchantAlias: "1234679304", testPayerAlias: "4671234768", testPayeeAlias: "46722334455", testPayeeSsn: "197501088327", maxAmountOre: SWISH_MAX_AMOUNT_ORE };

test("amount parsing is exact integer öre", () => {
  assert.deepEqual(parseSekToOre("0,01"), { ok: true, ore: 1 });
  assert.deepEqual(parseSekToOre("0.1"), { ok: true, ore: 10 });
  assert.deepEqual(parseSekToOre("19.99"), { ok: true, ore: 1999 });
  assert.deepEqual(parseSekToOre(" 1000 "), { ok: true, ore: 100000 });
  assert.deepEqual(parseSekToOre("1000,00"), { ok: true, ore: 100000 });
  for (const [text, ore] of [["1000.01", 100001], ["1001", 100100], ["99999", 9999900], ["21474836.47", SWISH_MAX_AMOUNT_ORE]] as const) assert.deepEqual(parseSekToOre(text), { ok: true, ore });
  for (const bad of ["", "0", "0.00", "21474836.48", "21474837", "999999999999.99", "9007199254740992", "1.234", "-5", "1e3", "abc", "1,2,3"]) assert.equal(parseSekToOre(bad).ok, false, bad);
  assert.equal(formatOre(1005), "10.05 SEK");
});

test("pending states", () => {
  assert.deepEqual(["CREATING", "CREATED", "UNKNOWN"].map((s) => isPending(s as never)), [true, true, true]);
  assert.deepEqual(["PAID", "DECLINED", "ERROR", "CANCELLED"].map((s) => isPending(s as never)), [false, false, false, false]);
});

test("polling stops at a terminal state", async () => {
  const seq = [tx({ status: "CREATED" }), tx({ status: "PAID" }), tx({ status: "ERROR" })];
  let calls = 0;
  const updates: string[] = [];
  const out = await pollUntilSettled({ initial: tx({ status: "CREATING" }), signal: new AbortController().signal, sleep: async () => {}, onUpdate: (t) => updates.push(t.status), fetchTx: async () => seq[calls++] });
  assert.equal(out.state, "settled");
  assert.equal(out.tx.status, "PAID");
  assert.equal(calls, 2);
  assert.deepEqual(updates, ["CREATED", "PAID"]);
});

test("polling times out without inventing success, and survives failed polls", async () => {
  let calls = 0;
  const out = await pollUntilSettled({ initial: tx({ status: "UNKNOWN" }), signal: new AbortController().signal, sleep: async () => {}, fetchTx: async () => { calls++; return null; } });
  assert.equal(out.state, "timeout");
  assert.equal(out.tx.status, "UNKNOWN");
  assert.equal(calls, 15);
});

test("polling stops on abort", async () => {
  const controller = new AbortController();
  let calls = 0;
  const out = await pollUntilSettled({ initial: tx(), signal: controller.signal, sleep: async () => { controller.abort(); }, fetchTx: async () => { calls++; return tx(); } });
  assert.equal(out.state, "aborted");
  assert.equal(calls, 0);
});

test("history keeps the newest eight, replacing by id", () => {
  let history: SwishTransaction[] = [];
  for (let i = 0; i < 10; i++) history = rememberTransaction(history, tx({ id: `1450b79c-66a4-42a7-9a7c-e31abc4be${String(i).padStart(3, "0")}` }));
  assert.equal(history.length, 8);
  history = rememberTransaction(history, tx({ id: history[3].id, status: "PAID" }));
  assert.equal(history.length, 8);
  assert.equal(history[0].status, "PAID");
});

const body = { requestId: ID, kind: "payment", amountOre: 1000, scenario: "success" };
const post = (payload: unknown, headers: Record<string, string> = {}, raw?: string) =>
  new Request("https://demo.example/api/swish/transactions", { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: raw ?? JSON.stringify(payload) });
const res = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status });
const deps = (fetcher: typeof fetch, ...rest: [apiKey?: string | null]): ProxyDeps => ({ baseUrl: "http://127.0.0.1:4000/", apiKey: rest.length ? rest[0] ?? undefined : "secret-key-123", fetcher });
const never: typeof fetch = async () => { throw new Error("must not be called"); };

test("create forwards a payment above 1000 SEK with the key, server-side", async () => {
  let seen: { url: string; init: RequestInit } | undefined;
  const larger = { ...body, amountOre: 250000 };
  const r = await handleCreate(post(larger), deps(async (url, init) => { seen = { url: String(url), init: init! }; return res(tx({ amountOre: larger.amountOre })); }));
  assert.equal(r.status, 200);
  assert.equal(r.headers.get("cache-control"), "no-store");
  assert.equal(seen!.url, "http://127.0.0.1:4000/v1/swish/transactions");
  assert.equal(new Headers(seen!.init.headers).get("x-demo-api-key"), "secret-key-123");
  assert.equal(seen!.init.redirect, "error");
  assert.equal(seen!.init.cache, "no-store");
  assert.deepEqual(JSON.parse(String(seen!.init.body)), larger);
  assert.doesNotMatch(await r.text(), /secret-key/);
});

test("create validates input before contacting upstream", async () => {
  for (const bad of [{ ...body, amountOre: SWISH_MAX_AMOUNT_ORE + 1 }, { ...body, amountOre: 0 }, { ...body, amountOre: 1.5 }, { ...body, kind: "refund" }, { ...body, requestId: "nope" }, { ...body, payer: "4670000000" }, {}]) {
    assert.equal((await handleCreate(post(bad), deps(never))).status, 400);
  }
  assert.equal((await handleCreate(post(null, {}, "{bad"), deps(never))).status, 400);
  assert.equal((await handleCreate(post(null, {}, "x".repeat(5000)), deps(never))).status, 413);
  assert.equal((await handleCreate(new Request("https://demo.example/x", { method: "POST", headers: { "Content-Type": "text/plain" }, body: "{}" }), deps(never))).status, 415);
});

test("cross-origin browser posts are refused; same-origin and non-browser are allowed", async () => {
  assert.equal((await handleCreate(post(body, { Origin: "https://evil.example" }), deps(never))).status, 403);
  assert.equal((await handleCreate(post(body, { Origin: "https://demo.example", "Sec-Fetch-Site": "cross-site" }), deps(async () => res(tx())))).status, 200);
  assert.equal((await handleCreate(post(body, { Origin: "https://demo.example:8443" }), deps(never))).status, 403);
  assert.equal((await handleCreate(post(body), deps(async () => res(tx())))).status, 200);
});

test("missing key disables creation, status and config availability", async () => {
  assert.equal((await handleCreate(post(body), deps(never, null))).status, 503);
  assert.equal((await handleGet(ID, deps(never, null))).status, 503);
  const r = await handleConfig(deps(async () => res(config), null));
  const data = await r.json();
  assert.equal(data.available, false);
  assert.match(data.reason, /DEMO_API_KEY/);
  assert.equal((await (await handleConfig(deps(async () => res(config)))).json()).available, true);
});

test("upstream errors are relayed safely without raw text or secrets", async () => {
  const rec = await handleCreate(post(body), deps(async () => res(tx({ status: "ERROR", errorCode: "RP03", errorMessage: "simulated" }), 200)));
  assert.equal((await rec.json()).status, "ERROR");
  const known = await handleCreate(post(body), deps(async () => res({ error: { code: "conflict", message: "Request id reused." } }, 409)));
  assert.equal(known.status, 409);
  assert.deepEqual(await known.json(), { error: { code: "conflict", message: "Request id reused." } });
  const leaky = await handleCreate(post(body), deps(async () => new Response("Error: ECONNREFUSED at /srv/app secret-key-123", { status: 500 })));
  assert.equal(leaky.status, 502);
  const text = await leaky.text();
  assert.doesNotMatch(text, /ECONNREFUSED|secret|srv/);
  const auth = await handleCreate(post(body), deps(async () => res({ error: { code: "unauthorized", message: "bad key secret-key-123" } }, 401)));
  assert.equal(auth.status, 502);
  assert.doesNotMatch(await auth.text(), /secret/);
});

test("network failure on create is reported as an ambiguous 504, never success", async () => {
  const r = await handleCreate(post(body), deps(async () => { throw new TypeError("fetch failed secret-key-123"); }));
  assert.equal(r.status, 504);
  const text = await r.text();
  assert.match(text, /upstream_unknown/);
  assert.doesNotMatch(text, /secret|fetch failed/);
});

test("status route validates ids and builds a fixed upstream path", async () => {
  for (const bad of ["x", "../config", `${ID}/../x`, `${ID}?a=b`, "%2e%2e", ""]) assert.equal((await handleGet(bad, deps(never))).status, 400, bad);
  let url = "";
  const r = await handleGet(ID.toUpperCase(), deps(async (u, init) => { url = String(u); assert.equal(new Headers(init!.headers).get("x-demo-api-key"), "secret-key-123"); return res(tx()); }));
  assert.equal(r.status, 200);
  assert.equal(url, `http://127.0.0.1:4000/v1/swish/transactions/${ID}`);
  assert.equal((await handleGet(ID, deps(async () => res({ error: { code: "not_found", message: "No such transaction." } }, 404)))).status, 404);
  assert.equal((await handleGet(ID, deps(async () => res({ nonsense: true })))).status, 502);
});
