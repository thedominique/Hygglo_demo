import assert from "node:assert/strict";
import test from "node:test";
import { emptyFilters } from "../lib/catalogue-search";
import { cityHistoryKey, readSavedCity, readSearchChoices, resolveSearchDefaults } from "../lib/catalogue-defaults";

test("without explicit URL dates, dates stay empty even with old saved choices", () => {
  for (const today of ["2026-11-29", "2026-11-30", "2026-12-31"]) {
    const filters = resolveSearchDefaults(emptyFilters, { city: false, dates: false }, today, [], null, null);
    assert.equal(filters.startDate, "");
    assert.equal(filters.endDate, "");
  }
  const selected = { city: "Stockholm", startDate: "2027-01-04", endDate: "2027-01-05" };
  assert.deepEqual(resolveSearchDefaults(emptyFilters, { city: false, dates: false }, "2026-11-28", ["Stockholm"], selected, null), { ...emptyFilters, city: selected.city });
  assert.deepEqual(resolveSearchDefaults({ ...emptyFilters, ...selected }, { city: false, dates: true }, "2026-11-28", ["Stockholm"], selected, null), { ...emptyFilters, ...selected });
});
test("city priority: explicit, valid session choice, saved city, own listing, All cities", () => {
  const resolve = (saved: string | null, own?: string) => resolveSearchDefaults(emptyFilters, { city: false, dates: false }, "2026-11-28", ["Stockholm"], null, saved, own).city;
  assert.equal(resolve("Stockholm", "Malmö"), "Stockholm");
  assert.equal(resolve("Old city", "Malmö"), "Malmö");
  assert.equal(resolve("Old city"), "");
  assert.equal(resolve("", "Malmö"), "");
  const explicit = { ...emptyFilters, city: "Uppsala", startDate: "2026-12-01", endDate: "2026-12-02" };
  assert.deepEqual(resolveSearchDefaults(explicit, { city: true, dates: true }, "2026-11-28", [], null, "Stockholm", "Malmö"), explicit);
  assert.deepEqual(resolveSearchDefaults(emptyFilters, { city: false, dates: false }, "2026-11-28", [], { city: "", startDate: "", endDate: "" }, null, "Malmö"), emptyFilters);
});
test("storage is identity scoped, blocked storage is harmless, expired dates are not restored", () => {
  const storage = { getItem: (key: string) => key === cityHistoryKey("anna") ? "Stockholm" : null };
  assert.equal(readSavedCity(storage, "anna"), "Stockholm");
  assert.equal(readSavedCity(storage, "erik"), null);
  assert.equal(readSavedCity({ getItem: () => { throw new Error("blocked"); } }, "anna"), null);
  assert.equal(readSearchChoices({ getItem: () => "broken" }, "anna", "2026-11-28"), null);
  assert.deepEqual(readSearchChoices({ getItem: () => JSON.stringify({ city: "", startDate: "", endDate: "" }) }, "anna", "2026-11-28"), { city: "", startDate: "", endDate: "" });
  assert.deepEqual(readSearchChoices({ getItem: () => JSON.stringify({ city: "Stockholm", startDate: "2026-11-01", endDate: "2026-11-02" }) }, "anna", "2026-11-28"), { city: "Stockholm", startDate: "", endDate: "" });
});
