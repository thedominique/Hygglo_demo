import assert from "node:assert/strict";
import { test } from "node:test";
import { createRequire } from "node:module";
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as contracts from "@demo/contracts";
const require = createRequire(import.meta.url);
const { Recorder, runNodeSuite, publishingFromEnv, checkForSource } = require("../qa/test-run-core.cjs");
const { childEnv } = require("../qa/record-all-tests.cjs");
const reporter = fileURLToPath(new URL('../qa/test-run-reporter.cjs', import.meta.url));
const root = fileURLToPath(new URL('../../../', import.meta.url));
function fixture() {
  const dir = mkdtempSync(path.join(tmpdir(), "report-fixture-"));
  return { dir, out: path.join(dir, "report.json"), dispose: () => rmSync(dir, { recursive: true, force: true }) };
}
function suite(file: string) { return { id: "neutral-fixture", level: "unit", command: process.execPath, cwd: root, args: ["--test", `--test-reporter=${reporter}`, file] }; }
test("actual Node events persist running, durations and failures without runtime names or assertion payloads", async () => {
  const f = fixture(); const file = path.join(f.dir, "neutral.test.cjs");
  writeFileSync(file, `const {test}=require('node:test'); const assert=require('node:assert/strict');
    test('private-person@example.test secret-runtime-title', async()=>{await new Promise(r=>setTimeout(r,180));});
    test('assertion private payload', ()=>assert.equal('secret-actual','secret-expected'));`);
  const snapshots: any[] = [];
  const r = new Recorder(contracts, { out: f.out, intervalMs: 20, publish: { url: "https://fixture.invalid/v1/test-runs", key: "private-key" }, fetch: async (_url: string, init: any) => { snapshots.push(JSON.parse(init.body)); return { ok: true }; } });
  try {
    r.start(); assert.equal(await runNodeSuite(r, suite(file), { ...process.env, TEST_REPORT_KEY: "" }), false);
    const { result, publishFailed } = await r.finish();
    assert.equal(publishFailed, false); assert.equal(result.status, "failed");
    assert.ok(snapshots.some(s => s.status === "running" && s.cases.some((c: any) => c.status === "running")));
    assert.equal(snapshots[0].seq, 0); assert.ok(snapshots.at(-1).finishedAt);
    assert.ok(result.cases.some((c: any) => c.status === "failed"));
    assert.ok(result.cases.some((c: any) => c.durationMs > 100));
    assert.doesNotMatch(readFileSync(f.out, "utf8"), /private-person|secret-runtime|secret-actual|secret-expected|private-key|neutral\.test/);
    assert.ok(contracts.testRunSnapshotSchema.safeParse(result).success);
    assert.deepEqual(JSON.parse(readFileSync(f.out, "utf8")), result);
  } finally { await r.finish(); f.dispose(); }
});
test("interrupted Node process preserves unfinished outcomes and an early process error is never passed", async () => {
  const f = fixture(); const file = path.join(f.dir, "interrupted.test.cjs");
  writeFileSync(file, `const {test}=require('node:test'); test('slow fixture',async()=>{await new Promise(r=>setTimeout(r,5000))});`);
  try {
    const r = new Recorder(contracts, { out: f.out }); r.start();
    await runNodeSuite(r, suite(file), process.env, { onChild: (child: any) => { if (child) setTimeout(() => child.kill('SIGTERM'), 100); } });
    const { result } = await r.finish();
    assert.notEqual(result.status, "passed"); assert.ok(result.cases.some((c: any) => c.status === "not_run"));
    const early = new Recorder(contracts, { out: f.out }); early.start();
    await runNodeSuite(early, { ...suite(file), command: path.join(f.dir, 'missing-program') }, process.env);
    assert.equal((await early.finish()).result.status, "failed");
  } finally { f.dispose(); }
});
test("publish failure retains local real outcome, is not retried endlessly and is reported separately", async () => {
  const f = fixture(); let calls = 0;
  const r = new Recorder(contracts, { out: f.out, retryDelayMs: 1, publish: { url: "https://fixture.invalid/v1/test-runs", key: "never-log-this" }, warn: () => {}, fetch: async () => { calls++; throw new Error('private transport error'); } });
  try {
    r.start(); await r.queue;
    r.event({ id: 'fixture', level: 'unit' }, { type: 'case', state: 'passed', file: 'catalogue.test.ts', name: 'private fixture title' });
    r.snapshot(); r.snapshot();
    const done = await r.finish();
    assert.equal(done.result.status, 'passed'); assert.equal(done.publishFailed, true); assert.equal(calls, 3);
    assert.equal(JSON.parse(readFileSync(f.out, 'utf8')).status, 'passed');
    assert.doesNotMatch(readFileSync(f.out, 'utf8'), /never-log|private transport|private fixture/);
  } finally { f.dispose(); }
});
test("ambiguous accepted snapshot replays unchanged after a lost network acknowledgement", async () => {
  const f = fixture(); const accepted = new Map<number, string>(); const bodies: string[] = [];
  const r = new Recorder(contracts, { out: f.out, retryDelayMs: 1, publish: { url: 'https://fixture.invalid/v1/test-runs', key: 'private' }, fetch: async (_: string, init: any) => {
    bodies.push(init.body); const seq = JSON.parse(init.body).seq;
    if (accepted.has(seq)) assert.equal(init.body, accepted.get(seq)); else accepted.set(seq, init.body);
    if (bodies.length === 1) throw new TypeError('neutral connection reset after acceptance');
    return { ok: true, status: 202 };
  } });
  try {
    r.start(); const done = await r.finish();
    assert.equal(done.publishFailed, false); assert.equal(bodies.length, 3); assert.equal(bodies[0], bodies[1]);
    assert.equal(JSON.parse(bodies[2]!).finishedAt, done.result.finishedAt);
  } finally { f.dispose(); }
});
test("persistent busy responses stop after three attempts without falsifying local outcomes", async () => {
  for (const status of [503, 429]) {
    const f = fixture(); const bodies: string[] = []; const warnings: string[] = [];
    const r = new Recorder(contracts, { out: f.out, retryDelayMs: 1, publish: { url: 'https://fixture.invalid/v1/test-runs', key: 'private' }, warn: (text: string) => warnings.push(text), fetch: async (_: string, init: any) => { bodies.push(init.body); return { ok: false, status }; } });
    try {
      r.start(); r.event({ id: 'fixture', level: 'unit' }, { type: 'case', state: 'passed', file: 'catalogue.test.ts', name: 'private' });
      const done = await r.finish();
      assert.equal(done.publishFailed, true); assert.equal(done.result.status, 'passed');
      assert.equal(bodies.length, 3); assert.equal(new Set(bodies).size, 1);
      assert.match(warnings.join(' '), new RegExp(`HTTP ${status}; 3 attempt`));
      assert.equal(JSON.parse(readFileSync(f.out, 'utf8')).status, 'passed');
    } finally { f.dispose(); }
  }
});
test("transient busy response retries the same snapshot before publishing coalesced final progress", async () => {
  const f = fixture(); const bodies: string[] = []; const warnings: string[] = [];
  const r = new Recorder(contracts, { out: f.out, retryDelayMs: 1, publish: { url: 'https://fixture.invalid/v1/test-runs', key: 'private-key' }, warn: (text: string) => warnings.push(text), fetch: async (_: string, init: any) => { bodies.push(init.body); return { ok: bodies.length !== 1, status: bodies.length === 1 ? 503 : 202 }; } });
  try {
    r.start();
    r.event({ id: 'fixture', level: 'unit' }, { type: 'case', state: 'passed', file: 'catalogue.test.ts', name: 'private fixture' });
    r.snapshot();
    const done = await r.finish();
    assert.equal(done.publishFailed, false); assert.equal(done.result.status, 'passed');
    assert.equal(bodies.length, 3); assert.equal(bodies[0], bodies[1]);
    assert.equal(JSON.parse(bodies[0]!).seq, 0); assert.equal(JSON.parse(bodies[2]!).seq, 2);
    assert.equal(JSON.parse(bodies[2]!).status, 'passed'); assert.deepEqual(warnings, []);
  } finally { f.dispose(); }
});
test("permanent publish rejection fails fast with only safe HTTP diagnostics", async () => {
  for (const status of [400, 401, 409]) {
    const f = fixture(); const warnings: string[] = []; let calls = 0;
    const r = new Recorder(contracts, { out: f.out, retryDelayMs: 1, publish: { url: 'https://fixture.invalid/v1/test-runs', key: 'private-key' }, warn: (text: string) => warnings.push(text), fetch: async () => { calls++; return { ok: false, status, async json() { return { private: 'never-log-server-body' }; } }; } });
    try {
      r.start(); const done = await r.finish();
      assert.equal(done.publishFailed, true); assert.equal(calls, 1);
      assert.match(warnings.join(' '), new RegExp(`HTTP ${status}`)); assert.doesNotMatch(warnings.join(' '), /private-key|never-log-server-body|fixture.invalid/);
    } finally { f.dispose(); }
  }
});
test("slow publication coalesces snapshots with monotonic sequence and keeps the final snapshot", async () => {
  const f = fixture(); const sent: any[] = []; let unblock: () => void = () => {}, acknowledgeFinal: () => void = () => {};
  const r = new Recorder(contracts, { out: f.out, publish: { url: 'https://fixture.invalid/v1/test-runs', key: 'private' }, fetch: async (_: string, init: any) => { sent.push(JSON.parse(init.body)); if (sent.length === 1) await new Promise<void>(resolve => { unblock = resolve; }); else await new Promise<void>(resolve => { acknowledgeFinal = resolve; }); return { ok: true }; } });
  try {
    r.start(); for (let i = 0; i < 20; i++) r.snapshot();
    let finished = false;
    const done = r.finish().then((value: any) => { finished = true; return value; }); unblock();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(sent.length, 2); assert.equal(finished, false);
    acknowledgeFinal(); await done; assert.equal(finished, true);
    assert.equal(sent.length, 2); assert.equal(sent[0].seq, 0); assert.equal(sent[1].seq, 21); assert.equal(sent[1].status, 'interrupted');
  } finally { f.dispose(); }
});
test("report endpoint is opt-in, HTTPS or loopback only, with no URL credentials or command parameters", () => {
  assert.equal(publishingFromEnv({}), null);
  for (const env of [{ TEST_REPORT_KEY: 'x'.repeat(32) }, { TEST_REPORT_URL: 'https://fixture.invalid/v1/test-runs' }, ...['http://fixture.invalid/v1/test-runs', 'https://user:pass@fixture.invalid/v1/test-runs', 'https://fixture.invalid/v1/test-runs?key=secret', 'https://fixture.invalid/launch', 'https://fixture.invalid/v1/test-runs#token'].map(TEST_REPORT_URL => ({ TEST_REPORT_URL, TEST_REPORT_KEY: 'x'.repeat(32) }))]) assert.throws(() => publishingFromEnv(env));
  assert.ok(publishingFromEnv({ TEST_REPORT_URL: 'http://127.0.0.1:8000/v1/test-runs', TEST_REPORT_KEY: 'x'.repeat(32) }));
  assert.equal(checkForSource('/safe/catalogueBrowse.test.ts'), 'catalogue');
  assert.equal(checkForSource('/safe/unknown-module.test.ts'), 'other');
  for (const file of ['bookingPaymentChallenges.test.ts', 'bookingQrPaymentChallenges.test.ts', 'qr-checkout.test.ts', 'payment-challenge-proxy.test.ts', 'payment-qr-cache.test.ts', 'phone-payment.test.ts', 'native-qr-checkout.test.ts']) assert.equal(checkForSource(`/safe/${file}`), 'payment', file);
});
test("runner child env strips provider, BankID and reporter settings but keeps harmless test settings", () => {
  const src: Record<string, string> = { BANKID_TEST_ENABLED: "s1", BANKID_HMAC_KEY: "s2", BANKID_PFX: "s3", BANKID_LINKED_IDENTITIES: "s4", OPENAI_API_KEY: "s5", SWISH_X: "s6", STRIPE_X: "s7", AI_X: "s8", TEST_REPORT_KEY: "s9", TEST_REPORT_URL: "s10", DATABASE_URL: "s11", TEST_DATABASE_URL: "postgres://fixture.invalid/t", MY_BANKID_NOTE: "keep" };
  const env = childEnv(src);
  for (const k of Object.keys(src)) if (/^(BANKID_|OPENAI|SWISH|STRIPE|AI_)/.test(k)) assert.equal(k in env, false, k);
  assert.equal(env.TEST_REPORT_KEY, ""); assert.equal(env.TEST_REPORT_URL, ""); assert.equal(env.DATABASE_URL, "");
  assert.equal(env.TEST_DATABASE_URL, src.TEST_DATABASE_URL); assert.equal(env.MY_BANKID_NOTE, "keep");
  assert.equal(src.BANKID_PFX, "s3");
});
