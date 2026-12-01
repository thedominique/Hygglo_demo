import assert from "node:assert/strict";
import test from "node:test";
import { bankidBindingCookie, bankidClientIp, validBankidSetCookie } from "../lib/bankid-proxy";
const config = { publicOrigin: "https://demo.example", trustFlyClientIp: true, flyAppName: "demo-web" };
const cookie = `__Host-demo_bankid=${"a".repeat(64)}`;
const setCookie = `${cookie}; Secure; HttpOnly; SameSite=Lax; Path=/; Max-Age=600`;

test("trusted client IP requires explicit Fly HTTPS configuration and one bare valid IP", () => {
  for (const ip of ["192.0.2.1", "2001:db8::1"]) assert.equal(bankidClientIp(new Request(config.publicOrigin, { headers: { "Fly-Client-IP": ip } }), config), ip);
  for (const ip of ["unknown", "192.0.2.1, 192.0.2.2", "192.0.2.1:443", "[2001:db8::1]", "fe80::1%en0", "999.1.1.1"]) assert.equal(bankidClientIp(new Request(config.publicOrigin, { headers: { "Fly-Client-IP": ip } }), config), null);
  const request = new Request(config.publicOrigin, { headers: { "Fly-Client-IP": "192.0.2.1", "X-Forwarded-For": "192.0.2.2", "X-Demo-BankID-Client-IP": "192.0.2.3" } });
  for (const patch of [{ trustFlyClientIp: false }, { flyAppName: undefined }, { publicOrigin: "http://demo.example" }, { publicOrigin: "https://demo.example/path" }, { publicOrigin: undefined }]) assert.equal(bankidClientIp(request, { ...config, ...patch }), null);
  assert.equal(bankidClientIp(new Request(config.publicOrigin, { headers: { "X-Forwarded-For": "192.0.2.1", "X-Demo-BankID-Client-IP": "192.0.2.2" } }), config), null);
});
test("binding cookie accepts one exact value and never a session or duplicate", () => {
  assert.equal(bankidBindingCookie(`demo_session=${"b".repeat(64)}; ${cookie}; other=x`), cookie);
  for (const value of [null, "", cookie + "; " + cookie, cookie + "; __Host-demo_bankid=bad", cookie.toUpperCase(), cookie + "x", "demo_session=" + "b".repeat(64)]) assert.equal(bankidBindingCookie(value), null);
});
test("Set-Cookie permits only the complete short-lived host-only binding", () => {
  assert.equal(validBankidSetCookie(setCookie), setCookie);
  for (const value of [null, cookie, setCookie + "; Domain=demo.example", setCookie + "; Secure", setCookie.replace("; Secure", ""), setCookie.replace("HttpOnly", "Unknown"), setCookie.replace("600", "6000"), setCookie.replace("Lax", "None"), setCookie + ", demo_session=evil", setCookie.replace("Path=/", "Path=/pay")]) assert.equal(validBankidSetCookie(value), null);
});
