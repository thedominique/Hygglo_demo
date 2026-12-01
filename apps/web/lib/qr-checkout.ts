/** UI-only demo phone input. Never include it in an API request or browser storage. */
export function cleanDemoMobile(value: string): string {
  // Reject alphabetic/exponent notation, rather than turning it into a valid number.
  if (/[a-z]/i.test(value)) return "";
  return value.replace(/\D/g, "");
}
export function validDemoMobile(value: string): boolean {
  return /^(?:07\d{8}|467\d{8})$/.test(value);
}
/** Explicit wallet selection reserves available funds, capped at the reviewed total. */
export function walletContribution(totalOre: number, balanceOre: number, selected: boolean): number {
  return selected ? Math.min(totalOre, Math.max(0, balanceOre)) : 0;
}
export function simulatorUrl(origin: string, token: string): string {
  const base = new URL(origin);
  if (base.protocol !== "https:" && !(base.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(base.hostname))) throw new Error("Open the HTTPS demo site to scan on another device.");
  if (!/^[A-Za-z0-9_-]{32,512}$/.test(token)) throw new Error("Invalid simulator link.");
  return `${base.origin}/pay#token=${token}`;
}
