import { test, mock } from "node:test";
import assert from "node:assert/strict";
import { createHash, randomUUID, verify } from "node:crypto";
import { EventEmitter } from "node:events";
import https from "node:https";
import type { SwishCreate } from "@demo/contracts";
import { createSwishProvider, createSwishTransport, amountString } from "../../src/swishProvider.ts";
import { loadSwishConfig, MSS_ORIGIN, MSS_BASE_PATH, FIXTURES } from "../../src/swishConfig.ts";
import { rsa, settings } from "../swishFixtures.ts";

const input: SwishCreate = { requestId: randomUUID(), kind: "payment", amountOre: 123, scenario: "success" };
const id = input.requestId.replaceAll("-", "").toUpperCase();
const callback = "https://dominique-hygglo-demo-api.fly.dev/v1/swish/callbacks/test/token";

test("payment uses official PUT v2, fixed fixtures and integer-öre decimal formatting", async () => {
  const provider = createSwishProvider(settings, async (method, path, text) => {
    assert.equal(method, "PUT"); assert.equal(path, `/api/v2/paymentrequests/${id}`);
    assert.deepEqual(JSON.parse(text!), { payeeAlias: FIXTURES.merchantAlias, payerAlias: FIXTURES.testPayerAlias, amount: "1.23", currency: "SEK", callbackUrl: callback, payeePaymentReference: id, message: "Dominique demo" });
    return { status: 201, body: null };
  });
  assert.equal((await provider.create(input, id, callback)).status, "CREATED");
  assert.equal(amountString(1), "0.01"); assert.equal(amountString(100000), "1000.00");
});

test("payout sends an object payload and RSA-SHA512 signature over SHA512 of exact serialized payload", async () => {
  const provider = createSwishProvider(settings, async (method, path, text) => {
    assert.equal(method, "POST"); assert.equal(path, "/api/v1/payouts");
    const envelope = JSON.parse(text!);
    assert.equal(typeof envelope.payload, "object");
    assert.deepEqual(envelope.payload, {
      payoutInstructionUUID: id, payerPaymentReference: id, payerAlias: FIXTURES.merchantAlias,
      payeeAlias: FIXTURES.testPayeeAlias, payeeSSN: FIXTURES.testPayeeSsn, amount: "1.23", currency: "SEK",
      payoutType: "PAYOUT", message: "Dominique demo", instructionDate: "2026-11-27T12:34:56", signingCertificateSerialNumber: "1234ABCD",
    });
    const bytes = Buffer.from(JSON.stringify(envelope.payload));
    assert.ok(verify("RSA-SHA512", createHash("sha512").update(bytes).digest(), rsa.publicKey, Buffer.from(envelope.signature, "base64")));
    assert.equal(verify("RSA-SHA512", bytes, rsa.publicKey, Buffer.from(envelope.signature, "base64")), false);
    return { status: 201, body: null };
  }, () => new Date("2026-11-27T12:34:56.789Z"));
  assert.equal((await provider.create({ ...input, kind: "payout" }, id, callback)).status, "CREATED");
});

test("error scenarios use official RF07 and ACMT03 and normalize object/array rejections without raw text", async () => {
  for (const kind of ["payment", "payout"] as const) {
    const provider = createSwishProvider(settings, async (_method, _path, text) => {
      const body = JSON.parse(text!);
      assert.equal(kind === "payment" ? body.message : body.payload.message, kind === "payment" ? "RF07" : "ACMT03");
      return { status: 422, body: kind === "payment" ? [{ errorCode: "RF07", errorMessage: "SECRET" }] : { errorCode: "ACMT03", errorMessage: "SECRET" } };
    });
    const result = await provider.create({ ...input, kind, scenario: "error" }, id, callback);
    assert.equal(result.status, "ERROR"); assert.equal(result.errorCode, kind === "payment" ? "RF07" : "ACMT03");
    assert.ok(!JSON.stringify(result).includes("SECRET"));
  }
});

test("transport ambiguity, redirects, 500s and malformed success cannot produce a paid status", async () => {
  for (const status of [0, 200, 301, 307, 500, 503]) {
    const provider = createSwishProvider(settings, async () => ({ status, body: { status: "PAID" } }));
    assert.equal((await provider.create(input, id, callback)).status, "UNKNOWN");
    assert.equal((await provider.get("payment", id, input.amountOre)).status, "UNKNOWN");
  }
  const provider = createSwishProvider(settings, async () => { throw new Error("TLS PRIVATE KEY raw error"); });
  assert.equal((await provider.create(input, id, callback)).status, "UNKNOWN");
});

test("authoritative GET accepts official numeric amounts and payoutInstructionUUID, rejects mismatched resources", async () => {
  for (const kind of ["payment", "payout"] as const) {
    for (const amount of [1.23, "1.23"]) {
      const provider = createSwishProvider(settings, async (method, path) => {
        assert.equal(method, "GET"); assert.equal(path, `/api/v1/${kind === "payment" ? "paymentrequests" : "payouts"}/${id}`);
        return { status: 200, body: { [kind === "payment" ? "id" : "payoutInstructionUUID"]: id, amount, currency: "SEK", status: "PAID", paymentReference: "TEST-123" } };
      });
      assert.equal((await provider.get(kind, id, 123)).status, "PAID");
      assert.equal((await provider.get(kind, id, 124)).status, "UNKNOWN");
    }
  }
});

test("native transport pins simulator origin, TLS verification and no redirect implementation", async () => {
  const response = new EventEmitter() as EventEmitter & { statusCode: number };
  response.statusCode = 302;
  let calls = 0;
  const requestMock = mock.method(https, "request", (url: unknown, options: Record<string, unknown>, handler: (res: unknown) => void) => {
    calls++;
    assert.equal(url, `${MSS_ORIGIN}${MSS_BASE_PATH}/api/v1/payouts/${id}`);
    assert.equal(MSS_ORIGIN, "https://mss.cpc.getswish.net");
    assert.equal(options.rejectUnauthorized, true); assert.equal(options.minVersion, "TLSv1.2");
    const req = new EventEmitter() as EventEmitter & { end: () => void; destroy: () => void };
    req.end = () => { handler(response); response.emit("end"); };
    req.destroy = () => { req.emit("error", new Error("deadline")); };
    return req;
  });
  try {
    const transport = createSwishTransport(settings);
    assert.equal((await transport("GET", `/api/v1/payouts/${id}`)).status, 302);
    assert.equal(calls, 1);
    await assert.rejects(transport("GET", "https://production.example/"));
    await assert.rejects(transport("GET", "/api/v1/payouts/../../other"));
    assert.equal(calls, 1);
  } finally { requestMock.mock.restore(); }
});

test("native transport enforces 128KB response ceiling and absolute 10s deadline", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let oversize = true;
  const requestMock = mock.method(https, "request", (_url: unknown, _options: unknown, handler: (res: unknown) => void) => {
    const req = new EventEmitter() as EventEmitter & { end: () => void; destroy: () => void };
    req.destroy = () => { req.emit("error", new Error("deadline")); };
    req.end = () => {
      if (!oversize) return;
      const response = new EventEmitter() as EventEmitter & { statusCode: number; destroy: (error: Error) => void };
      response.statusCode = 200;
      response.destroy = (error) => { response.emit("error", error); };
      handler(response);
      response.emit("data", Buffer.alloc(128 * 1024 + 1));
    };
    return req;
  });
  try {
    const transport = createSwishTransport(settings);
    await assert.rejects(transport("GET", `/api/v1/payouts/${id}`), /response failed/);
    oversize = false;
    const request = assert.rejects(transport("GET", `/api/v1/payouts/${id}`), /transport failed/);
    t.mock.timers.tick(10_001);
    await request;
  } finally { requestMock.mock.restore(); t.mock.timers.reset(); }
});

test("missing configuration or arbitrary callback origin disables only Swish", () => {
  for (const env of [{}, { SWISH_ENABLED: "true" }, { SWISH_ENABLED: "true", SWISH_CALLBACK_BASE_URL: "https://other.example" }, { SWISH_ENABLED: "false" }]) {
    const loaded = loadSwishConfig(env);
    assert.equal(loaded.public.available, false); assert.equal(loaded.settings, undefined);
    assert.equal(loaded.public.environment, "mss");
    assert.ok(!JSON.stringify(loaded.public).includes("CERTIFICATE"));
  }
});
