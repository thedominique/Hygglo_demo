/** Deterministic coloured initial avatars. Colour is decoration only: initials and the name carry identity. */
export const AVATAR_TEXT = "#ffffff";
/** Backgrounds all reach WCAG AA (4.5:1) against white text, in light and dark themes alike (fixed colours). */
export const AVATAR_PALETTE = ["#1d4ed8", "#a8420a", "#7e22ce", "#0f766e", "#be123c", "#4d6b0f", "#3f3fa6", "#8a5a00"] as const;

/** Fixed colours for the seeded demo users (ids from apps/api/src/db/seed.ts). */
export const SEED_AVATAR_INDEX: Record<string, number> = {
  "de000000-0000-4000-8000-000000000001": 0, // Anna: blue
  "de000000-0000-4000-8000-000000000002": 1, // Erik: burnt orange
  "de000000-0000-4000-8000-000000000003": 2, // Sara: purple
  "de000000-0000-4000-8000-000000000004": 3, // Maja: teal
  "de000000-0000-4000-8000-000000000005": 4, // Oskar: rose
};

export function avatarColourIndex(id: string): number {
  const seeded = SEED_AVATAR_INDEX[id.toLowerCase()];
  if (seeded !== undefined) return seeded;
  let hash = 2166136261;
  for (let i = 0; i < id.length; i++) { hash ^= id.charCodeAt(i); hash = Math.imul(hash, 16777619) >>> 0; }
  return 3 + (hash % (AVATAR_PALETTE.length - 3));
}

export function avatarColour(id: string): string { return AVATAR_PALETTE[avatarColourIndex(id)]!; }

/** Up to two initials: first and last word of the name. */
export function avatarInitials(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (!words.length) return "?";
  const first = Array.from(words[0]!)[0]!;
  const last = words.length > 1 ? Array.from(words[words.length - 1]!)[0]! : "";
  return (first + last).toLocaleUpperCase("sv-SE");
}

function luminance(hex: string): number {
  const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * c[0]! + 0.7152 * c[1]! + 0.0722 * c[2]!;
}
export function contrastRatio(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi! + 0.05) / (lo! + 0.05);
}
