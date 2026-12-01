import assert from "node:assert/strict";
import test from "node:test";
import { clearAccountTabState, consumeRemovalNotice, describeRemovalError, isOkResult, REMOVAL_NOTICE_KEY, REMOVAL_NOTICE_MAX_AGE_MS, writeRemovalNotice } from "../components/removal-flow";

function memoryStorage(initial: Record<string, string> = {}) {
  const map = new Map(Object.entries(initial));
  return {
    get length() { return map.size; },
    key: (i: number) => [...map.keys()][i] ?? null,
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => { map.set(k, String(v)); },
    removeItem: (k: string) => { map.delete(k); },
    clear: () => map.clear(),
    map,
  };
}

test("only an exact {ok:true} counts as a confirmed removal", () => {
  assert.equal(isOkResult({ ok: true }), true);
  for (const value of [{ ok: "true" }, { ok: 1 }, {}, null, undefined, "ok", [true]]) assert.equal(isOkResult(value), false);
});

test("listing notice is one-shot and names the listing", () => {
  const storage = memoryStorage();
  writeRemovalNotice(storage, "listing", "Owner drill", 1000);
  const notice = consumeRemovalNotice(storage, 2000);
  assert.equal(notice?.kind, "listing");
  assert.match(notice!.text, /“Owner drill” was removed/);
  assert.match(notice!.text, /pending requests were declined/);
  assert.equal(storage.getItem(REMOVAL_NOTICE_KEY), null);
  assert.equal(consumeRemovalNotice(storage, 2000), null);
});

test("stale, future or malformed notices are dropped and removed", () => {
  const storage = memoryStorage();
  writeRemovalNotice(storage, "account", undefined, 0);
  assert.equal(consumeRemovalNotice(storage, REMOVAL_NOTICE_MAX_AGE_MS + 1), null);
  assert.equal(storage.getItem(REMOVAL_NOTICE_KEY), null);
  writeRemovalNotice(storage, "listing", "x", 5000);
  assert.equal(consumeRemovalNotice(storage, 1000), null);
  for (const raw of ["{", "null", JSON.stringify({ kind: "other", text: "x", at: 1 }), JSON.stringify({ kind: "account", text: 3, at: 1 })]) {
    storage.setItem(REMOVAL_NOTICE_KEY, raw);
    assert.equal(consumeRemovalNotice(storage, 1), null);
    assert.equal(storage.getItem(REMOVAL_NOTICE_KEY), null);
  }
});

test("account notice text comes from our own template", () => {
  const storage = memoryStorage({ [REMOVAL_NOTICE_KEY]: JSON.stringify({ kind: "account", text: "<b>spoof</b>", at: 10 }) });
  const notice = consumeRemovalNotice(storage, 20);
  assert.match(notice!.text, /account was deleted and you are signed out/);
  assert.doesNotMatch(notice!.text, /spoof/);
});

test("account deletion clears per-user tab state only", () => {
  const storage = memoryStorage({ "demo-checkout:abc": "{}", "demo:published-listing": "a", "demo:saved-listing": "b", "demo:tour": "keep", "demo-currency": "SEK" });
  clearAccountTabState(storage);
  assert.deepEqual([...storage.map.keys()].sort(), ["demo-currency", "demo:tour"]);
});

test("409 keeps the server reason and blocks retry; nothing claims success", () => {
  const blocked = describeRemovalError("account", 409, "balance_remaining", "Your demo wallet still has available credit. Settle the balance before deleting your account.");
  assert.equal(blocked.blocked, true);
  assert.match(blocked.text, /^Your account can't be deleted yet\. Your demo wallet still has available credit/);
  const fallback = describeRemovalError("listing", 409, "active_rentals", "");
  assert.match(fallback.text, /^This listing can't be removed yet\. Complete or settle/);
  for (const code of ["payment_unresolved", "payout_unresolved", "pending_earnings", "renter_requests_pending"]) {
    assert.equal(describeRemovalError("account", 409, code, "").blocked, true);
    assert.doesNotMatch(describeRemovalError("account", 409, code, "").text, /something still/i);
  }
});

test("removal_retry 409 allows another attempt", () => {
  const retry = describeRemovalError("account", 409, "removal_retry", "Your listings changed. Retry deleting your account.");
  assert.equal(retry.blocked, false);
  assert.equal(retry.text, "Your listings changed. Retry deleting your account.");
});

test("401 asks to sign in again; other failures never say removed", () => {
  const expired = describeRemovalError("listing", 401, "unauthorized", "Sign in");
  assert.equal(expired.signIn, true);
  assert.match(describeRemovalError("listing", 403, "not_owner", "").text, /Only the owner/);
  assert.match(describeRemovalError("listing", 404, "not_found", "").text, /not found/);
  for (const status of [0, 500, 502, 503]) {
    const result = describeRemovalError("account", status, "x", "internal detail");
    assert.doesNotMatch(result.text, /internal detail|was deleted|removed\./);
    assert.equal(result.blocked, false);
  }
});

test("account_changed says nothing was deleted and re-reads the session on close", () => {
  const changed = describeRemovalError("account", 409, "account_changed", "This browser is signed in to a different account.");
  assert.equal(changed.blocked, true);
  assert.equal(changed.reload, true);
  assert.equal(changed.text, "Nothing was deleted. This browser is signed in to a different account.");
});
