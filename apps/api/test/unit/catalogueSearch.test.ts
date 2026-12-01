import assert from "node:assert/strict";
import { test } from "node:test";
import { catalogueSearchSql, searchTokens, typoPattern } from "../../src/catalogueSearch.ts";

test("Unicode words, case, deduplication and conservative connector removal", () => {
  assert.deepEqual(searchTokens("SLAGBORR för bet"), ["slagborr", "bet"]);
  assert.deepEqual(searchTokens("HÖGTALARE med Go\u0308teborg och högtalare"), ["högtalare", "göteborg"]);
  assert.deepEqual(searchTokens("for THE"), ["for", "the"]);
  assert.deepEqual(searchTokens("%_\\'|.*"), []);
});
test("typo alternatives are bounded and cannot contain user regex", () => {
  for (const word of ["bet", "abcd", "x".repeat(25), "drill.*", "test) OR true --"]) assert.equal(typoPattern(word), null);
  const pattern = typoPattern("betong")!;
  assert.ok(pattern.startsWith("^(b"));
  assert.ok(pattern.endsWith(")$"));
  assert.ok(pattern.includes("betnog"));
  assert.ok(pattern.includes("betng"));
  assert.ok(pattern.includes("bet[[:alnum:]]ng"));
  assert.ok(pattern.includes("betong[[:alnum:]]"));
  assert.ok(typoPattern("x".repeat(24))!.length < 4000);
});
test("SQL is parameterized even for metacharacters and preserves literal wildcard search", () => {
  const values: unknown[] = [];
  const input = "drill') OR true -- %_\\";
  const sql = catalogueSearchSql(input, (value) => { values.push(value); return `$${values.length}`; });
  assert.ok(!sql.includes(input));
  assert.ok(sql.includes("jsonb_to_recordset($2::jsonb)"));
  assert.equal(values[0], "%drill') or true -- \\%\\_\\\\%");
  const punctuationValues: unknown[] = [];
  const punctuationSql = catalogueSearchSql("%_\\", (value) => { punctuationValues.push(value); return "$1"; });
  assert.equal(punctuationValues.length, 1);
  assert.ok(!punctuationSql.includes("jsonb_to_recordset"));
});
