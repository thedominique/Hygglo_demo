import test from "node:test";
import assert from "node:assert/strict";
import { backRoute, pushRoute } from "../src/lib/routes";
import type { MobileRoute } from "../src/state/AppContext";
const catalogue: MobileRoute[] = [{ name: "catalogue" }];

test("listing and sign-in Back return to existing catalogue route", () => {
  const listing = pushRoute(catalogue, { name: "listing", id: "demo-id" });
  const login = pushRoute(listing, { name: "login" });
  assert.deepEqual(backRoute(login), listing);
  assert.deepEqual(backRoute(listing), catalogue);
  assert.deepEqual(backRoute(catalogue), catalogue);
});
test("tab visits do not grow an unbounded Back stack", () => {
  let history = catalogue;
  for (let i = 0; i < 20; i++) {
    history = pushRoute(history, { name: "account" });
    history = pushRoute(history, { name: "about" });
  }
  assert.deepEqual(history, [{ name: "catalogue" }, { name: "about" }]);
});
test("editing an existing listing retains its Back route", () => {
  const listing = pushRoute(catalogue, { name: "listing", id: "demo-id" });
  const edit = pushRoute(listing, { name: "create", id: "demo-id" });
  assert.deepEqual(backRoute(edit), listing);
});
test("identical route does not duplicate the current screen", () => {
  const account = pushRoute(catalogue, { name: "account" });
  assert.equal(pushRoute(account, { name: "account" }), account);
});
test("wanted posting retains committed search context", () => {
  const route = { name: "wanted", query: "camera", city: "Stockholm", category: "photo", searchSource: "traditional", startDate: "2026-12-01", endDate: "2026-12-03" } as const;
  assert.deepEqual(pushRoute(catalogue, route)[1], route);
});
