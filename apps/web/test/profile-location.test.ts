import assert from "node:assert/strict";
import { test } from "node:test";
import type { ProfileLocation } from "@demo/contracts";
import { ProfileLocationLoader, profileLocationRequest, requestProfileDeviceCity } from "../lib/profile-location";

const result = (city = "Stockholm"): ProfileLocation => ({ city, manualCity: city, deviceCity: null, source: "manual", confidence: "explicit", mismatch: false, evidenceCount: 0, cities: [city] });
const deferred = <T>() => { let resolve!: (value: T) => void; const promise = new Promise<T>(r => { resolve = r; }); return { promise, resolve }; };
test("constructing, subscribing and refreshing profile never calls geolocation", async () => {
  let calls = 0;
  const original = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: { geolocation: { getCurrentPosition() { calls++; } } } });
  try {
    const loader = new ProfileLocationLoader("owner", async () => result());
    loader.subscribe(() => {});
    await loader.refresh();
    assert.equal(calls, 0); assert.equal(loader.snapshot().location?.city, "Stockholm");
  } finally { if (original) Object.defineProperty(globalThis, "navigator", original); else Reflect.deleteProperty(globalThis, "navigator"); }
});
test("device location invoked explicitly resolves only coarse city; coordinates never reach transport", async () => {
  let calls = 0; const sent: unknown[] = [];
  const city = await requestProfileDeviceCity({ getCurrentPosition(success) { calls++; success({ coords: { latitude: 57.7089, longitude: 11.9746 } } as GeolocationPosition); } });
  const loader = new ProfileLocationLoader("owner", async (_id, input) => { sent.push(input); return result(city); });
  await loader.update({ deviceCity: city });
  assert.equal(calls, 1); assert.deepEqual(sent, [{ deviceCity: "Göteborg" }]);
  assert.equal(JSON.stringify(sent).includes("latitude"), false);
});
test("late old-account reads and writes cannot publish after cancellation/account switch", async () => {
  const old = deferred<unknown>();
  const alice = new ProfileLocationLoader("alice", async () => old.promise);
  const reading = alice.refresh(); alice.cancel();
  const bob = new ProfileLocationLoader("bob", async () => result("Malmö"));
  await bob.refresh(); old.resolve(result());
  assert.equal(await reading, false); assert.equal(alice.snapshot().location, null); assert.equal(bob.snapshot().location?.city, "Malmö");
  const late = deferred<unknown>();
  const saving = new ProfileLocationLoader("alice", async () => late.promise);
  const writing = saving.update({ manualCity: "Stockholm" }); saving.cancel(); late.resolve(result());
  assert.equal(await writing, false); assert.equal(saving.snapshot().location, null);
});
test("live refresh replaces inference and failed identity checks erase previous private evidence", async () => {
  let city = "Stockholm", fail = false;
  const loader = new ProfileLocationLoader("owner", async () => { if (fail) throw new Error("Account changed"); return result(city); });
  await loader.refresh(); city = "Lund"; await loader.refresh(); assert.equal(loader.snapshot().location?.city, "Lund");
  fail = true; await loader.refresh(); assert.equal(loader.snapshot().location, null); assert.equal(loader.snapshot().error, "Account changed");
});
test("request binds GET and PUT to expected identity and private no-store market transport", async () => {
  const previous = globalThis.fetch; const requests: RequestInit[] = [];
  globalThis.fetch = async (_url, init) => { requests.push(init!); return Response.json(result()); };
  try {
    await profileLocationRequest("owner", undefined, new AbortController().signal);
    await profileLocationRequest("owner", { manualCity: null }, new AbortController().signal);
    assert.equal(requests.length, 2);
    for (const init of requests) { assert.equal(new Headers(init.headers).get("X-Demo-Expected-User"), "owner"); assert.equal(init.cache, "no-store"); }
    assert.equal(requests[1]!.body, '{"manualCity":null}');
  } finally { globalThis.fetch = previous; }
});
test("malformed city response shows a short message, never validation internals, and fabricates no location", async () => {
  const loader = new ProfileLocationLoader("owner", async () => ({ city: 42, secretInternal: "x" }));
  assert.equal(await loader.refresh(), false);
  const state = loader.snapshot();
  assert.equal(state.error, "Could not load your city. Try again."); assert.equal(state.location, null);
  assert.doesNotMatch(String(state.error), /invalid_type|expected|path|\[/);
  const denied = new ProfileLocationLoader("owner", async () => { throw new Error("Please sign in again."); });
  await denied.refresh(); assert.equal(denied.snapshot().error, "Please sign in again.");
});
test("profile location styles use existing semantic tokens only", async () => {
  const css = (await import("node:fs")).readFileSync(new URL("../components/profile-location.module.css", import.meta.url), "utf8");
  assert.doesNotMatch(css, /--hd-(surface|border)/);
  assert.doesNotMatch(css, /(?:color|background|border[a-z-]*|outline):[^;]*#[0-9a-f]{3,6}/i);
});
test("unreadable JSON from the real transport yields a short safe message", async () => {
  const original = globalThis.fetch;
  globalThis.fetch = (async () => new Response("<html>oops {", { status: 200 })) as typeof fetch;
  try {
    const loader = new ProfileLocationLoader("owner");
    assert.equal(await loader.refresh(), false);
    assert.equal(loader.snapshot().error, "The demo service returned an unreadable response."); assert.equal(loader.snapshot().location, null);
  } finally { globalThis.fetch = original; }
});
