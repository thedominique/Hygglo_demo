import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fitNoteHeight, NOTE_MAX_HEIGHT, NOTE_MIN_HEIGHT } from "../components/checkout-note-fit";

const css = readFileSync(new URL("../components/listing-booking.module.css", import.meta.url), "utf8");
const tsx = readFileSync(new URL("../components/checkout-dialog.tsx", import.meta.url), "utf8");

test("note height clamps between 48 and 144 and reports capping", () => {
  assert.deepEqual(fitNoteHeight(0), { height: 48, capped: false });
  assert.deepEqual(fitNoteHeight(48), { height: 48, capped: false });
  assert.deepEqual(fitNoteHeight(96), { height: 96, capped: false });
  assert.deepEqual(fitNoteHeight(144), { height: 144, capped: false });
  assert.deepEqual(fitNoteHeight(145), { height: 144, capped: true });
  assert.equal(NOTE_MIN_HEIGHT * 3, NOTE_MAX_HEIGHT);
});

test("note textarea style outranks global .hd-input and keeps top-aligned padding", () => {
  assert.match(css, /^:global\(\.hd-input\)\.noteInput\s*\{[^}]*max-height:\s*144px[^}]*padding:\s*11px/m);
  assert.match(css, /noteInput\[data-capped="true"\]\s*\{\s*overflow-y:\s*auto/);
  assert.match(css, /scrollbar-width:\s*thin/);
  assert.doesNotMatch(css, /noteInput[^{]*\{[^}]*(text-align|align-content):\s*center/);
});

test("note textarea keeps maxLength and disabled rules", () => {
  assert.match(tsx, /maxLength=\{1000\}/);
  assert.match(tsx, /disabled=\{p\.scenarioLocked \|\| p\.submitting\}/);
});
