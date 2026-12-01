import test from "node:test";
import assert from "node:assert/strict";
import { SessionStore } from "../src/lib/session";
const anna = { id: "11111111-1111-4111-8111-111111111111", name: "Anna Demo", email: "anna@demo.example" };
const erik = { id: "22222222-2222-4222-8222-222222222222", name: "Erik Demo", email: "erik@demo.example" };
function deferred<T>() { let resolve!: (value: T) => void; let reject!: (error: unknown) => void; const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; }

test("session refresh validates the cookie jar; suspension hides data without destroying same-user drafts", async () => {
  const next = deferred<unknown>(); let reads = 0;
  const store = new SessionStore(async () => ++reads === 1 ? { user: anna } : next.promise);
  await store.refreshSession();
  const initialRevision = store.getSnapshot().revision;
  store.suspend();
  assert.equal(store.getSnapshot().sessionLoading, true);
  assert.deepEqual(store.getSnapshot().user, anna);
  const refresh = store.refreshSession();
  next.resolve({ user: anna }); await refresh;
  assert.deepEqual(store.getSnapshot().user, anna);
  assert.equal(store.getSnapshot().sessionLoading, false);
  assert.ok(store.getSnapshot().revision > initialRevision);
});
test("late refresh cannot restore the account being switched away from", async () => {
  const old = deferred<unknown>();
  const store = new SessionStore(async path => path === "/auth/login" ? { user: erik } : old.promise);
  const refresh = store.refreshSession();
  await store.signIn(erik.email, "fictional-password");
  old.resolve({ user: anna }); await refresh;
  assert.deepEqual(store.getSnapshot().user, erik);
});
test("sign-in immediately clears previous account data and uses parsed user response", async () => {
  const login = deferred<unknown>();
  const store = new SessionStore(async (path, options) => {
    if (path === "/auth/session") return { user: anna };
    assert.deepEqual(options?.body, { email: erik.email, password: "fictional-password" });
    return login.promise;
  });
  await store.refreshSession();
  const pending = store.signIn(` ${erik.email} `, "fictional-password");
  assert.equal(store.getSnapshot().user, null);
  assert.equal(store.getSnapshot().sessionLoading, true);
  login.resolve({ user: erik }); await pending;
  assert.deepEqual(store.getSnapshot().user, erik);
});
test("resume waits for ongoing login before querying the session cookie", async () => {
  const login = deferred<unknown>(); const calls: string[] = [];
  const store = new SessionStore(async path => { calls.push(path); return path === "/auth/login" ? login.promise : { user: erik }; });
  const signingIn = store.signIn(erik.email, "fictional-password");
  store.suspend(); const refreshing = store.refreshSession();
  assert.deepEqual(calls, ["/auth/login"]);
  login.resolve({ user: erik }); await Promise.all([signingIn, refreshing]);
  assert.deepEqual(calls, ["/auth/login", "/auth/session"]);
  assert.deepEqual(store.getSnapshot().user, erik);
  assert.equal(store.getSnapshot().sessionLoading, false);
});
test("failed resume validation clears stale private data", async () => {
  let failed = false;
  const store = new SessionStore(async () => { if (failed) throw new Error("offline"); return { user: anna }; });
  await store.refreshSession(); failed = true;
  await assert.rejects(store.refreshSession());
  assert.equal(store.getSnapshot().user, null);
  assert.equal(store.getSnapshot().sessionLoading, false);
});
test("logout failure leaves local private data cleared and is not silently reported successful", async () => {
  const store = new SessionStore(async path => { if (path === "/auth/logout") throw new Error("offline"); return { user: anna }; });
  await store.refreshSession(); await assert.rejects(store.signOut());
  assert.equal(store.getSnapshot().user, null);
  assert.equal(store.getSnapshot().sessionLoading, false);
});
test("overlapping auth mutations are refused before a second cookie mutation", async () => {
  const login = deferred<unknown>(); let calls = 0;
  const store = new SessionStore(async () => { calls++; return login.promise; });
  const first = store.signIn(anna.email, "fictional-password");
  await assert.rejects(store.signOut(), { code: "session_busy" });
  assert.equal(calls, 1); login.resolve({ user: anna }); await first;
});
