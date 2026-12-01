import assert from "node:assert/strict";
import { test } from "node:test";
import { createLocationRequester, requestBrowserLocation, type LocationState } from "../lib/currency-location";
import { suggestCurrency } from "../lib/currency-regions";

test("offline boundary-based suggestions cover supported cities, not just capitals", () => {
  for (const [city, latitude, longitude, expected] of [
    ["Stockholm", 59.3293, 18.0686, "SEK"], ["Oslo", 59.9139, 10.7522, "NOK"],
    ["London", 51.5072, -0.1276, "GBP"], ["Edinburgh", 55.9533, -3.1883, "GBP"],
    ["New York", 40.7128, -74.006, "USD"], ["San Francisco", 37.7749, -122.4194, "USD"],
    ["Paris", 48.8566, 2.3522, "EUR"], ["Berlin", 52.52, 13.405, "EUR"],
    ["Sofia", 42.6977, 23.3219, "EUR"], ["Valletta", 35.8992, 14.5141, "EUR"],
    ["Nicosia", 35.1856, 33.3823, "EUR"], ["Honolulu", 21.3099, -157.8581, "USD"],
    ["Anchorage", 61.2181, -149.9003, "USD"], ["Lisbon", 38.7223, -9.1393, "EUR"],
    ["Luxembourg", 49.6116, 6.1319, "EUR"], ["Reykjavik (nearest Jan Mayen)", 64.1466, -21.9426, "NOK"],
    ["Copenhagen", 55.6761, 12.5683, "SEK"], ["Toronto", 43.6532, -79.3832, "USD"],
    ["Vancouver", 49.2827, -123.1207, "USD"], ["Zurich", 47.3769, 8.5417, "EUR"],
    ["Prague", 50.0755, 14.4378, "EUR"],
  ] as const) assert.equal(suggestCurrency({ latitude, longitude }), expected, city);
  assert.equal(suggestCurrency({ latitude: NaN, longitude: 0 }), "SEK");
});

test("requester is idle until a click, shares in-flight request and retains coordinates only in memory", async () => {
  const states: LocationState[] = [];
  let calls = 0;
  let finish!: (coords: { latitude: number; longitude: number }) => void;
  const request = createLocationRequester((state) => states.push(state), () => {
    calls++;
    return new Promise((resolve) => { finish = resolve; });
  });
  assert.equal(calls, 0);
  const first = request(), second = request();
  assert.equal(first, second);
  await Promise.resolve();
  assert.equal(calls, 1);
  assert.equal(states[0]!.status, "loading");
  finish({ latitude: 59.3, longitude: 18.1 });
  await first;
  assert.equal(states.at(-1)!.status, "ready");
  await request();
  assert.equal(calls, 1, "search and currency reuse one permissioned location");
});

test("browser geolocation success and denied, unavailable, unsupported, timeout failures use mocks", async () => {
  const coords = await requestBrowserLocation({ getCurrentPosition(success, _error, options) {
    assert.equal(options?.enableHighAccuracy, false);
    assert.equal(options?.timeout, 10000);
    success({ coords: { latitude: 59.3, longitude: 18.1 } } as GeolocationPosition);
  } });
  assert.deepEqual(coords, { latitude: 59.3, longitude: 18.1 });
  await assert.rejects(requestBrowserLocation(undefined), /not supported/);
  for (const [code, message] of [[1, /denied/], [2, /unavailable/], [3, /timed out/]] as const) {
    await assert.rejects(requestBrowserLocation({ getCurrentPosition(_success, error) {
      error!({ code } as GeolocationPositionError);
    } }), message);
  }
  await assert.rejects(requestBrowserLocation({ getCurrentPosition() {} }, 1), /timed out/);
  await assert.rejects(requestBrowserLocation({ getCurrentPosition(success) {
    success({ coords: { latitude: 999, longitude: 0 } } as GeolocationPosition);
  } }), /unavailable/);
});

test("denied shared request resolves gracefully, reports an error and supports retry", async () => {
  const states: LocationState[] = [];
  const request = createLocationRequester((state) => states.push(state), async () => { throw new Error("Permission denied"); });
  await request();
  assert.equal(states.at(-1)!.status, "error");
  assert.equal(states.at(-1)!.coords, null);
  assert.equal(states.at(-1)!.error, "Permission denied");
  await request();
  assert.equal(states.length, 4);
});
