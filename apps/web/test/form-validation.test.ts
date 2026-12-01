import assert from "node:assert/strict";
import { test } from "node:test";
import { validationMessage, VALIDATION_WARNING_MS } from "../lib/form-validation";

const flags = (flag: keyof ValidityState) => ({ [flag]: true } as unknown as ValidityState);
test("constraint messages are English and independent of browser locale and personal values", () => {
  const cases: [keyof ValidityState, string][] = [
    ["valueMissing", "Please complete this required field."],
    ["badInput", "Please enter a valid number."],
    ["rangeUnderflow", "Please enter a value at or above the minimum."],
    ["rangeOverflow", "Please enter a value at or below the maximum."],
    ["stepMismatch", "Please enter a value that matches the allowed increment."],
    ["tooShort", "Please enter more characters to meet the minimum length."],
    ["tooLong", "Please shorten this value to meet the maximum length."],
    ["patternMismatch", "Please use the requested format."],
    ["customError", "Please check this field before continuing."],
  ];
  for (const [flag, expected] of cases) assert.equal(validationMessage(flags(flag)), expected);
  assert.equal(validationMessage(flags("typeMismatch"), "email"), "Please enter a valid email address.");
  assert.equal(validationMessage(flags("typeMismatch"), "url"), "Please enter a valid web address.");
  assert.equal(validationMessage(flags("typeMismatch")), "Please enter a value in the requested format.");
  assert.equal(validationMessage({ valueMissing: true, typeMismatch: true } as ValidityState), cases[0][1]);
  assert.equal(VALIDATION_WARNING_MS, 4000);
});
