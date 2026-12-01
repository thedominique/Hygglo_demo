import assert from "node:assert/strict";
import test from "node:test";
import { checkoutIdentity } from "../lib/checkout-identity";
import { parseSavedCheckout } from "../components/listing-booking-flow";
import { parseSavedReplacement } from "../lib/request-replacement";
import { handleMarketProxy, marketPathAllowed } from "../lib/market-proxy";
const origin = "https://demo.example", token = "a".repeat(64), nonce = "b".repeat(64), binding = `__Host-demo_bankid=${"c".repeat(64)}`;
const id = "10000000-0000-4000-8000-000000000001", userId = "10000000-0000-4000-8000-000000000002", listingId = "10000000-0000-4000-8000-000000000003";
const config = { baseUrl: "https://api.example", publicOrigin: origin, apiKey: "server-secret-".repeat(4), trustFlyClientIp: true, flyAppName: "demo-web" };
const identity = { mode: "bankid-test", status: "pending", hint: "open_app", expiresAt: "2030-01-01T00:10:00.000Z" };
const challenge = { amountOre: 10000, status: "waiting", scenario: null, expiresAt: "2030-01-01T00:10:00.000Z", identity };
const start = { ...challenge, autoStartUrl: "https://app.bankid.com/?autostarttoken=1234-abc" };
function req(path: string, body: unknown, headers: Record<string, string> = {}) {
  return new Request(`${origin}/api/market/${path}`, { method: "POST", headers: { Origin: origin, "Content-Type": "application/json", "Fly-Client-IP": "192.0.2.1", ...headers }, body: JSON.stringify(body) });
}
const request = { listingId, requestId: id, startDate: "2030-01-01", endDate: "2030-01-02", useBalance: false, expectedWalletAppliedOre: 0, paymentFlow: "qr", paymentIdentity: "bankid-test", refundPreference: "original" };
test("verification is explicit, Swish-only and never silently downgraded", () => {
  assert.deepEqual(checkoutIdentity(false, false, true), {});
  assert.deepEqual(checkoutIdentity(false, true, false), {});
  assert.deepEqual(checkoutIdentity(true, false, true), { paymentIdentity: "bankid-test" });
  assert.throws(() => checkoutIdentity(true, false, false), /no longer available/);
  assert.throws(() => checkoutIdentity(true, true, true), /only available with Swish/);
});
test("create cache pins opt-in and operation ID through exact retry, never another listing or wallet", () => {
  const saved = { selection: { startDate: request.startDate, endDate: request.endDate }, userId, request, bookingId: null };
  const restored = parseSavedCheckout(JSON.stringify(saved), listingId)!;
  assert.equal(restored.request?.paymentIdentity, "bankid-test");
  assert.equal(restored.request?.requestId, id);
  assert.equal(restored.userId, userId);
  assert.equal(parseSavedCheckout(JSON.stringify(saved), id), null);
  assert.equal(parseSavedCheckout(JSON.stringify({ ...saved, request: { ...request, useBalance: true } }), listingId), null);
  assert.equal(parseSavedCheckout(JSON.stringify({ ...saved, request: { ...request, paymentFlow: undefined } }), listingId), null);
  assert.equal(parseSavedCheckout(JSON.stringify({ ...saved, request: { ...request, paymentIdentity: undefined } }), listingId)?.request?.paymentIdentity, undefined);
});
test("replacement freezes identity in submitted payload independent of later draft and rejects account switch", () => {
  const draft = { startDate: request.startDate, endDate: request.endDate, note: "", useBalance: false, refundPreference: "original", paymentScenario: "success" };
  const saved = { userId, oldId: id, draft, attempt: { oldId: id, payload: { request, expectedTotalOre: 10000 } }, replacementId: null };
  assert.deepEqual(parseSavedReplacement(JSON.stringify(saved), userId, id, listingId)?.attempt?.payload.request, request);
  assert.equal(parseSavedReplacement(JSON.stringify(saved), listingId, id, listingId), null);
  assert.equal(parseSavedReplacement(JSON.stringify({ ...saved, draft: { ...draft, paymentIdentity: "other" } }), userId, id, listingId), null);
});
test("start forwards only binding cookie, server key and trusted IP, validates and relays only safe cookie", async () => {
  const setCookie = `${binding}; Secure; HttpOnly; SameSite=Lax; Path=/; Max-Age=600`;
  const response = await handleMarketProxy(req("booking-payment-challenges/bankid/start", { token }, { Cookie: `demo_session=${token}; ${binding}; other=secret`, "X-Demo-Api-Key": "browser-secret", "X-Demo-BankID-Client-IP": "192.0.2.99", "X-Forwarded-For": "192.0.2.98" }), ["booking-payment-challenges", "bankid", "start"], { ...config, fetcher: async (url, init) => {
    const headers = new Headers(init?.headers);
    assert.equal(String(url), "https://api.example/v1/booking-payment-challenges/bankid/start");
    assert.equal(headers.get("Cookie"), binding); assert.equal(headers.get("X-Demo-Api-Key"), config.apiKey); assert.equal(headers.get("X-Demo-BankID-Client-IP"), "192.0.2.1");
    assert.equal(headers.has("X-Forwarded-For"), false); assert.equal(init?.redirect, "error");
    return Response.json(start, { headers: { "Set-Cookie": setCookie } });
  } });
  assert.equal(response.status, 200); assert.equal(response.headers.get("Set-Cookie"), setCookie);
  assert.deepEqual(await response.json(), start); assert.equal(response.headers.has("X-Demo-Api-Key"), false);
});
test("BankID routes and nonce inspect fail closed without trusted deployment/IP/key; token legacy remains", async () => {
  for (const patch of [{ apiKey: undefined }, { trustFlyClientIp: false }, { flyAppName: undefined }, { publicOrigin: "http://demo.example" }]) {
    const deps = { ...config, ...patch, fetcher: async () => { assert.fail("untrusted call must not forward"); } };
    // Keep the public write origin check satisfied independently of trusted HTTPS check.
    const request = patch.publicOrigin ? new Request("http://demo.example/api/market/booking-payment-challenges/bankid/start", { method: "POST", headers: { Origin: "http://demo.example", "Content-Type": "application/json", "Fly-Client-IP": "192.0.2.1" }, body: JSON.stringify({ token }) }) : req("booking-payment-challenges/bankid/start", { token });
    assert.equal((await handleMarketProxy(request, ["booking-payment-challenges", "bankid", "start"], deps)).status, 503);
  }
  const legacy = await handleMarketProxy(req("booking-payment-challenges/inspect", { token }), ["booking-payment-challenges", "inspect"], { baseUrl: config.baseUrl, publicOrigin: origin, fetcher: async (_url, init) => { assert.equal(new Headers(init?.headers).has("X-Demo-Api-Key"), false); return Response.json({ ...challenge, identity: undefined }); } });
  assert.equal(legacy.status, 200);
  assert.equal((await handleMarketProxy(req("booking-payment-challenges/inspect", { returnNonce: nonce }), ["booking-payment-challenges", "inspect"], { baseUrl: config.baseUrl, publicOrigin: origin })).status, 503);
});
test("strict exclusive auth union and route allowlist reject extra person/order/returnURL fields before upstream", async () => {
  for (const operation of ["start", "collect", "cancel"]) {
    assert.equal(marketPathAllowed(["booking-payment-challenges", "bankid", operation], "POST"), true);
    assert.equal(marketPathAllowed(["booking-payment-challenges", "bankid", operation], "GET"), false);
    for (const body of [{ token, returnNonce: nonce }, { token, person: "secret" }, { token, orderRef: id }, { token, returnUrl: origin }, {}, ...(operation === "start" ? [{ returnNonce: nonce }] : [])]) assert.equal((await handleMarketProxy(req(`booking-payment-challenges/bankid/${operation}`, body), ["booking-payment-challenges", "bankid", operation], { ...config, fetcher: async () => { assert.fail("invalid auth should not forward"); } })).status, 400);
  }
  for (const op of ["inspect", "resolve"]) assert.equal((await handleMarketProxy(req(`booking-payment-challenges/${op}`, { token, returnNonce: nonce, ...(op === "resolve" ? { scenario: "success" } : {}) }), ["booking-payment-challenges", op], config)).status, 400);
});
test("invalid duplicate binding is never forwarded; nonce collect/inspect use the same trusted hop", async () => {
  for (const cookie of [`${binding}; ${binding}`, `${binding}; __Host-demo_bankid=invalid`, "demo_session=" + token]) {
    const response = await handleMarketProxy(req("booking-payment-challenges/bankid/collect", { returnNonce: nonce }, { Cookie: cookie }), ["booking-payment-challenges", "bankid", "collect"], { ...config, fetcher: async () => { assert.fail("invalid binding must not forward"); } });
    assert.equal(response.status, 403);
  }
  const response = await handleMarketProxy(req("booking-payment-challenges/inspect", { returnNonce: nonce }, { Cookie: binding }), ["booking-payment-challenges", "inspect"], { ...config, fetcher: async (_url, init) => { assert.equal(new Headers(init?.headers).get("Cookie"), binding); assert.equal(new Headers(init?.headers).get("X-Demo-Api-Key"), config.apiKey); return Response.json(challenge); } });
  assert.equal(response.status, 200);
});
test("response validator blocks unsafe app URLs and PII fields; identity verified is not converted to paid", async () => {
  for (const payload of [{ ...start, autoStartUrl: "bankid:///?autostarttoken=abc" }, { ...start, autoStartUrl: "https://app.bankid.com.evil/?autostarttoken=abc" }, { ...start, autoStartUrl: start.autoStartUrl + "&redirect=evil" }, { ...start, personalNumber: "private" }, { ...start, identity: { ...identity, orderRef: id } }]) assert.equal((await handleMarketProxy(req("booking-payment-challenges/bankid/start", { token }), ["booking-payment-challenges", "bankid", "start"], { ...config, fetcher: async () => Response.json(payload) })).status, 502);
  const response = await handleMarketProxy(req("booking-payment-challenges/bankid/collect", { token }), ["booking-payment-challenges", "bankid", "collect"], { ...config, fetcher: async () => Response.json({ ...challenge, identity: { ...identity, status: "verified", hint: null } }, { headers: { "Set-Cookie": `${binding}; Secure; HttpOnly; SameSite=Lax; Path=/; Max-Age=600` } }) });
  assert.equal((await response.json()).status, "waiting"); assert.equal(response.headers.has("Set-Cookie"), false);
});
test("start rejects malicious Set-Cookie and errors never leak upstream PII or configured secrets", async () => {
  for (const cookie of [`${binding}; Secure; HttpOnly; SameSite=Lax; Path=/; Max-Age=600; Domain=demo.example`, `demo_session=${token}`, `${binding}; Path=/`]) {
    const response = await handleMarketProxy(req("booking-payment-challenges/bankid/start", { token }), ["booking-payment-challenges", "bankid", "start"], { ...config, fetcher: async () => Response.json(start, { headers: { "Set-Cookie": cookie } }) });
    assert.equal(response.headers.has("Set-Cookie"), false);
  }
  for (const code of ["identity_required", "bankid_unavailable", "bankid_binding_required", "bankid_proxy_required", "evil"]) {
    const response = await handleMarketProxy(req("booking-payment-challenges/bankid/start", { token }), ["booking-payment-challenges", "bankid", "start"], { ...config, fetcher: async () => Response.json({ error: { code, message: `private-person ${config.apiKey}` } }, { status: 403 }) });
    const text = await response.text(); assert.equal(text.includes(config.apiKey), false); assert.equal(text.includes("private-person"), false);
  }
});
