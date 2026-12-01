import assert from "node:assert/strict";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { createElement } from "react";
import { AVATAR_PALETTE, AVATAR_TEXT, avatarColour, avatarInitials, contrastRatio } from "../lib/profile-avatar";
import { registerHooks } from "node:module";
registerHooks({ load(url, context, nextLoad) {
  if (url.endsWith(".module.css")) return { format: "module", shortCircuit: true, source: "export default new Proxy({}, { get: (_, key) => String(key) });" };
  return nextLoad(url, context);
} });
const { ProfileAvatar } = await import("../components/profile-avatar");

const ANNA = "de000000-0000-4000-8000-000000000001", ERIK = "de000000-0000-4000-8000-000000000002", SARA = "de000000-0000-4000-8000-000000000003";

test("seed users get distinct stable colours", () => {
  const c = [ANNA, ERIK, SARA, "de000000-0000-4000-8000-000000000004", "de000000-0000-4000-8000-000000000005"].map(avatarColour);
  assert.equal(new Set(c).size, 5);
  assert.deepEqual(c, AVATAR_PALETTE.slice(0, 5));
  assert.equal(avatarColour(ANNA.toUpperCase()), c[0]);
});
test("arbitrary ids hash stably and avoid seed colours", () => {
  const id = "0b9a6c1e-1111-4222-8333-444455556666";
  assert.equal(avatarColour(id), avatarColour(id));
  assert.ok(!([ANNA, ERIK, SARA].map(avatarColour) as string[]).includes(avatarColour(id)));
});
test("initials", () => {
  assert.equal(avatarInitials("Anna Lind"), "AL");
  assert.equal(avatarInitials("erik"), "E");
  assert.equal(avatarInitials("  "), "?");
  assert.equal(avatarInitials("Åsa Maria Öberg"), "ÅÖ");
});
test("every palette colour has AA contrast with the white text (both themes use fixed colours)", () => {
  for (const c of AVATAR_PALETTE) assert.ok(contrastRatio(c, AVATAR_TEXT) >= 4.5, `${c} ${contrastRatio(c, AVATAR_TEXT)}`);
});
test("SSR renders decorative initials with the colour", () => {
  const html = renderToStaticMarkup(createElement(ProfileAvatar, { id: SARA, name: "Sara Holm" }));
  assert.match(html, /aria-hidden="true"/);
  assert.match(html, />SH</);
  assert.ok(html.includes(`background:${AVATAR_PALETTE[2]}`));
});
