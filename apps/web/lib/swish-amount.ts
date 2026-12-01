import { SWISH_MAX_AMOUNT_ORE } from "@demo/contracts";

export const MAX_ORE = SWISH_MAX_AMOUNT_ORE;

export type AmountResult = { ok: true; ore: number } | { ok: false; error: string };

/** Parses a SEK amount like "12", "12.5" or "12,50" into integer öre using string arithmetic only (no floats). */
export function parseSekToOre(input: string): AmountResult {
  const text = input.trim();
  if (text === "") return { ok: false, error: "Enter an amount of at least 0.01 SEK." };
  const match = /^(\d+)(?:[.,](\d{1,2}))?$/.exec(text);
  if (!match) return { ok: false, error: "Use digits with at most two decimals, for example 25 or 25,50." };
  const ore = Number(match[1]) * 100 + Number((match[2] ?? "").padEnd(2, "0"));
  if (ore < 1) return { ok: false, error: "The amount must be at least 0.01 SEK." };
  if (!Number.isSafeInteger(ore) || ore > MAX_ORE) return { ok: false, error: "The amount exceeds the supported numeric storage range (21474836.47 SEK), not a Swish payment limit." };
  return { ok: true, ore };
}

export function formatOre(ore: number): string {
  const whole = Math.trunc(ore / 100);
  const frac = String(ore % 100).padStart(2, "0");
  return `${whole}.${frac} SEK`;
}
