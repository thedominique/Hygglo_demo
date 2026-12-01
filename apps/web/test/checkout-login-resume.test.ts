import test from "node:test";
import assert from "node:assert/strict";
import { CHECKOUT_RESUME_TTL_MS, checkoutLoginReturn, checkoutResumeKey, clearCheckoutLoginReturn, rememberCheckoutLogin, takeCheckoutLogin } from "../components/checkout-login-resume";
const listing = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const token = "12345678-1234-4234-8234-123456789abc";
const dates = { startDate: "2026-12-01", endDate: "2026-12-03" };
function storage() { const data = new Map<string, string>(); return { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => { data.set(k, v); }, removeItem: (k: string) => { data.delete(k); } }; }
test("login continuation is one-shot, scoped by listing and token", () => {
  const s = storage(); assert(rememberCheckoutLogin(s, listing, dates, token, 100));
  assert.equal(takeCheckoutLogin(s, "other", token, 200), null);
  assert.equal(takeCheckoutLogin(s, listing, "ffffffff-ffff-4fff-8fff-ffffffffffff", 200), null);
  assert.deepEqual(takeCheckoutLogin(s, listing, token, 200), dates);
  assert.equal(takeCheckoutLogin(s, listing, token, 201), null);
});
test("only dates survive; extra request/provider/phone fields are not copied", () => {
  const s = storage(); const contaminated = { ...dates, request: { requestId: token }, mobile: "0701234567", useBalance: true };
  rememberCheckoutLogin(s, listing, contaminated, token, 100);
  assert.deepEqual(JSON.parse(s.getItem(checkoutResumeKey(listing))!).selection, dates);
  assert.deepEqual(takeCheckoutLogin(s, listing, token, 200), dates);
});
test("expired, future, malformed and invalid dates never resume and matching marker is spent", () => {
  for (const now of [99, 101 + CHECKOUT_RESUME_TTL_MS]) {
    const s = storage(); rememberCheckoutLogin(s, listing, dates, token, 100);
    assert.equal(takeCheckoutLogin(s, listing, token, now), null); assert.equal(s.getItem(checkoutResumeKey(listing)), null);
  }
  const s = storage(); assert.equal(rememberCheckoutLogin(s, listing, { startDate: "2026-02-30", endDate: null }, token), false);
  s.setItem(checkoutResumeKey(listing), "not json"); assert.equal(takeCheckoutLogin(s, listing, token), null);
});
test("disabled storage fails closed and URL cleanup keeps unrelated state", () => {
  const s = { getItem: () => { throw Error(); }, setItem: () => { throw Error(); }, removeItem: () => { throw Error(); } };
  assert.equal(rememberCheckoutLogin(s, listing, dates, token), false); assert.equal(takeCheckoutLogin(s, listing, token), null);
  assert.equal(checkoutLoginReturn(`/listings/${listing}`, token), `/listings/${listing}?checkoutResume=${token}`);
  assert.equal(clearCheckoutLoginReturn(`https://demo.invalid/listings/${listing}?other=1&checkoutResume=${token}#photos`), `/listings/${listing}?other=1#photos`);
});
