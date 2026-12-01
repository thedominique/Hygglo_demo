import assert from "node:assert/strict";
import test from "node:test";
import { phoneCredentialFromFragment, identityAllowsSimulation, phonePollAction, phoneRequest } from "../lib/phone-bankid";
const token = "a".repeat(64), nonce = "b".repeat(64);
const challenge = { amountOre: 10000, expiresAt: "2030-01-01T00:10:00.000Z", status: "waiting" as const, scenario: null };
const identity = { mode: "bankid-test" as const, status: "required" as const, hint: null, expiresAt: null };
test("phone credentials accept one fragment token or BankID nonce, never query-like extras or duplicates", () => {
  assert.deepEqual(phoneCredentialFromFragment(`#token=${token}`), { token });
  assert.deepEqual(phoneCredentialFromFragment(`#bankidNonce=${nonce}`), { returnNonce: nonce });
  for (const value of ["", "#", `#token=${token}&bankidNonce=${nonce}`, `#token=${token}&token=${token}`, `#bankidNonce=${nonce}&unknown=x`, "#bankidNonce=bad", `#returnNonce=${nonce}`, "#token=" + token.toUpperCase()]) assert.equal(phoneCredentialFromFragment(value), null);
});
test("only server-verified identity permits explicit MSS choice; identity alone never means payment", () => {
  assert.equal(identityAllowsSimulation(challenge), true);
  for (const status of ["required", "starting", "pending", "failed", "cancelled", "expired", "unknown"] as const) assert.equal(identityAllowsSimulation({ ...challenge, identity: { ...identity, status } }), false, status);
  assert.equal(identityAllowsSimulation({ ...challenge, identity: { ...identity, status: "verified" } }), true);
  for (const status of ["processing", "unknown", "paid", "failed", "expired", "cancelled"] as const) assert.equal(identityAllowsSimulation({ ...challenge, status, identity: { ...identity, status: "verified" } }), false);
});
test("phone start accepts only validated app launch URL and uses same-origin cookie, no return URL/person", async () => {
  const payload = { ...challenge, identity, autoStartUrl: "https://app.bankid.com/?autostarttoken=abc-123" };
  const response = await phoneRequest("bankid/start", { token }, new AbortController().signal, undefined, async (url, init) => {
    assert.equal(url, "/api/market/booking-payment-challenges/bankid/start");
    assert.equal(init?.credentials, "same-origin"); assert.equal(init?.referrerPolicy, "no-referrer"); assert.equal(init?.cache, "no-store");
    assert.deepEqual(JSON.parse(String(init?.body)), { token }); return Response.json(payload);
  });
  assert.deepEqual(response, payload);
  await assert.rejects(() => phoneRequest("bankid/start", { returnNonce: nonce }, new AbortController().signal, undefined, async () => { assert.fail("no nonce start"); }), /original checkout tab/);
});
test("phone return collects and resolves with nonce only and preserves explicit scenario", async () => {
  for (const action of ["bankid/collect", "bankid/cancel", "inspect", "resolve"] as const) {
    await phoneRequest(action, { returnNonce: nonce }, new AbortController().signal, action === "resolve" ? "error" : undefined, async (_url, init) => {
      assert.equal(init?.credentials, "same-origin"); assert.deepEqual(JSON.parse(String(init?.body)), { returnNonce: nonce, ...(action === "resolve" ? { scenario: "error" } : {}) });
      return Response.json({ ...challenge, identity: { ...identity, status: "verified" } });
    });
  }
});
test("token and nonce inspect first, collect only active identity, then inspect MSS processing and paid", async () => {
  for (const credential of [{ token }, { returnNonce: nonce }]) {
    const calls: string[] = [];
    let state: Parameters<typeof phonePollAction>[0] = null;
    const replies = [
      { ...challenge, identity: { ...identity, status: "pending" } },
      { ...challenge, identity: { ...identity, status: "verified" } },
      { ...challenge, status: "processing", scenario: "success", identity: { ...identity, status: "verified" } },
      { ...challenge, status: "paid", scenario: "success", identity: { ...identity, status: "verified" } },
    ];
    const fetcher: typeof fetch = async (url, init) => { calls.push(String(url).split("booking-payment-challenges/")[1]!); assert.deepEqual(JSON.parse(String(init?.body)), { ...credential, ...(calls.length === 3 ? { scenario: "success" } : {}) }); return Response.json(replies[calls.length - 1]); };
    state = await phoneRequest(phonePollAction(state), credential, new AbortController().signal, undefined, fetcher);
    state = await phoneRequest(phonePollAction(state), credential, new AbortController().signal, undefined, fetcher);
    assert.equal(identityAllowsSimulation(state), true); assert.equal(state.status, "waiting");
    state = await phoneRequest("resolve", credential, new AbortController().signal, "success", fetcher);
    state = await phoneRequest(phonePollAction(state), credential, new AbortController().signal, undefined, fetcher);
    assert.deepEqual(calls, ["inspect", "bankid/collect", "resolve", "inspect"]); assert.equal(state.status, "paid");
    // A reopened paid return link never tries to collect or start another order.
    assert.equal(phonePollAction(null), "inspect"); assert.equal(phonePollAction(state), "inspect");
  }
});
test("browser sanitizes binding/unavailable and unknown upstream errors, never echoes personal data", async () => {
  for (const code of ["bankid_binding_required", "bankid_unavailable", "bankid_proxy_required", "identity_required", "unknown"]) {
    await assert.rejects(() => phoneRequest("bankid/collect", { returnNonce: nonce }, new AbortController().signal, undefined, async () => Response.json({ error: { code, message: "PERSONAL-SECRET" } }, { status: 403 })), error => error instanceof Error && !error.message.includes("PERSONAL-SECRET"));
  }
});
test("phone response parsing rejects arbitrary app URLs, provider details and private fields", async () => {
  for (const payload of [{ ...challenge, autoStartUrl: "bankid://?autostarttoken=x" }, { ...challenge, autoStartUrl: "https://app.bankid.com/?autostarttoken=x&redirect=evil" }, { ...challenge, autoStartUrl: null, personalNumber: "secret" }]) await assert.rejects(() => phoneRequest("bankid/start", { token }, new AbortController().signal, undefined, async () => Response.json(payload)));
});
