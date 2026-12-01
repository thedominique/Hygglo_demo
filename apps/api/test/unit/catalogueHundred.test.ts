import assert from "node:assert/strict";
import test from "node:test";
import { HUNDRED_LISTINGS } from "../../src/db/catalogueHundredFixtures.ts";
import { SEED_BOOKED_DAYS, SEED_CATEGORIES, SEED_LISTINGS, SEED_USERS } from "../../src/db/seed.ts";

test("exactly 100 unique, valid additional listings", () => {
  assert.equal(HUNDRED_LISTINGS.length, 100);
  assert.equal(SEED_LISTINGS.length, 42);
  const all = [...SEED_LISTINGS, ...HUNDRED_LISTINGS];
  assert.equal(new Set(all.map((l) => l.id)).size, 142);
  assert.equal(new Set(HUNDRED_LISTINGS.map((l) => l.title)).size, 100);
  assert.equal(new Set(all.map((l) => l.title)).size, 142);
  for (const l of HUNDRED_LISTINGS) {
    assert.match(l.id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    assert.ok(!l.id.startsWith("7b1f3a52"), "must not collide with photo-mapped seed ids");
    assert.ok(l.title.length >= 8 && l.description.length >= 30, l.title);
    assert.ok(!/Fiktiv|påhittad/i.test(l.description), l.title);
  }
});

test("categories, cities, prices and owner balance", () => {
  const slugs = new Set(SEED_CATEGORIES.map((c) => c.slug));
  assert.equal(slugs.size, 8);
  const cities = new Set<string>();
  for (const l of HUNDRED_LISTINGS) {
    assert.ok(slugs.has(l.category as never), l.title);
    cities.add(l.city);
    assert.ok(Number.isInteger(l.price) && l.price >= 40 && l.price <= 500, l.title);
  }
  for (const slug of slugs) assert.ok(HUNDRED_LISTINGS.filter((l) => l.category === slug).length >= 8, slug);
  assert.equal(cities.size, 6);
  for (const word of [/skid|snow|pulka/i, /vandr/i, /grill/i, /födelse|barnkalas/i, /fest|party/i]) assert.ok(HUNDRED_LISTINGS.some((l) => word.test(l.title)), String(word));
});

test("booked-day fixtures stay on the original 42 listings", () => {
  const original = new Set(SEED_LISTINGS.slice(0, 42).map((l) => l.id));
  assert.equal(SEED_BOOKED_DAYS.length, 20);
  for (const b of SEED_BOOKED_DAYS) assert.ok(original.has(b.listingId));
});

test("five distinct demo accounts with public fictional credentials", () => {
  assert.equal(SEED_USERS.length, 5);
  assert.equal(new Set(SEED_USERS.map((u) => u.id)).size, 5);
  assert.equal(new Set(SEED_USERS.map((u) => u.email)).size, 5);
  assert.equal(new Set(SEED_USERS.map((u) => u.password)).size, 5);
  assert.deepEqual(SEED_USERS.slice(3).map((u) => [u.id.slice(-4), u.name, u.email, u.password]), [
    ["0004", "Maja Nordin", "maja@demo.example", "Demo-Maja-2026!"],
    ["0005", "Oskar Nilsson", "oskar@demo.example", "Demo-Oskar-2026!"],
  ]);
  for (const u of SEED_USERS) assert.match(u.email, /@demo\.example$/);
});
