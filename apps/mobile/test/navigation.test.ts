import assert from "node:assert/strict";
import { test } from "node:test";
import { backFrom, catalogueScreen, listingWebsiteUrl, openListing } from "../src/lib/navigation";
const id = "3f0c6a2e-1b7d-4c55-9a8e-2d4b6f8e1a90";
test("opening a card selects its detail and back returns to the existing catalogue", () => {
  assert.deepEqual(openListing(id), { kind: "detail", id });
  assert.equal(backFrom(openListing(id)), catalogueScreen);
  assert.equal(backFrom(catalogueScreen), catalogueScreen);
});
test("external listing handoff is an exact fixed-origin HTTPS URL", () => {
  assert.equal(listingWebsiteUrl(id), `https://dominique-hygglo-demo.fly.dev/listings/${id}`);
  for (const unsafe of ["https://evil.test", "../accounts", "javascript:alert(1)", "//evil.test", `${id}?redirect=evil`]) {
    assert.throws(() => listingWebsiteUrl(unsafe));
    assert.throws(() => openListing(unsafe));
  }
});
