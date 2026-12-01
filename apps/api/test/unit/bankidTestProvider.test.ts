import test from "node:test";
import assert from "node:assert/strict";
import { createBankidTestProvider, BankidProviderError } from "../../src/bankidTestProvider.ts";
import { bankidIdentityDigest, canonicalBankidIp, loadBankidTestConfig, sameSecret } from "../../src/bankidTestConfig.ts";
const orderRef = "11111111-1111-4111-8111-111111111111";
test("BankID TEST optional configuration fails closed without changing default demo", () => {
  assert.equal(loadBankidTestConfig({}), undefined);
  assert.equal(loadBankidTestConfig({ BANKID_TEST_ENABLED: "true", BANKID_TEST_PUBLIC_ORIGIN: "http://localhost" }), undefined);
  assert.equal(sameSecret("test", "test"), true); assert.equal(sameSecret("test", "other"), false);
});
test("canonical trusted-hop addresses reject forwarding lists and normalize IPv6", () => {
  assert.equal(canonicalBankidIp("203.0.113.1"), "203.0.113.1");
  assert.equal(canonicalBankidIp("2001:db8:0:0::1"), "2001:db8::1");
  assert.equal(canonicalBankidIp("::ffff:203.0.113.1"), "203.0.113.1");
  for (const value of ["1.2.3.4, 5.6.7.8", " 1.2.3.4", "hostname", undefined]) assert.equal(canonicalBankidIp(value), null);
});
test("test identity digest is keyed/domain-separated and only accepts canonical numbers", () => {
  const key = Buffer.alloc(32, 1);
  assert.match(bankidIdentityDigest(key, "190001010001")!, /^[a-f0-9]{64}$/);
  assert.notEqual(bankidIdentityDigest(key, "190001010001"), bankidIdentityDigest(Buffer.alloc(32, 2), "190001010001"));
  assert.equal(bankidIdentityDigest(key, "000101-0001"), null);
});
test("auth sends only TEST identification context and parses bounded safe fields", async () => {
  const provider = createBankidTestProvider(async (operation, body) => {
    assert.equal(operation, "auth"); assert.deepEqual(Object.keys(body).sort(), ["endUserIp", "returnUrl", "userVisibleData", "userVisibleDataFormat"]);
    return { orderRef, autoStartToken: "test-token", qrStartSecret: "never-return" };
  });
  assert.deepEqual(await provider.auth("203.0.113.1", "https://demo.example/pay#bankidNonce=test"), { orderRef, autoStartToken: "test-token" });
});
test("collect keeps personal fields in memory only and verifies exact orderRef", async () => {
  const provider = createBankidTestProvider(async () => ({ orderRef, status: "complete", completionData: {
    user: { personalNumber: "190001010001", name: "Fictional" }, device: { ipAddress: "203.0.113.1" }, signature: "unused",
  } }));
  assert.deepEqual(await provider.collect(orderRef), { orderRef, status: "complete", personalNumber: "190001010001", deviceIp: "203.0.113.1" });
  await assert.rejects(provider.collect("22222222-2222-4222-8222-222222222222"), BankidProviderError);
});
test("malformed/unsafe BankID results never imply verification", async () => {
  for (const result of [null, {}, { orderRef, autoStartToken: "token&redirect=https://evil.example" }]) {
    await assert.rejects(createBankidTestProvider(async () => result).auth("203.0.113.1", "https://demo.example/pay"), BankidProviderError);
  }
  for (const result of [{ orderRef, status: "complete" }, { orderRef, status: "complete", completionData: { user: { personalNumber: "not-canonical" }, device: { ipAddress: "203.0.113.1" } } }]) {
    await assert.rejects(createBankidTestProvider(async () => result).collect(orderRef), BankidProviderError);
  }
});
