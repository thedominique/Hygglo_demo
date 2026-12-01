import { formatCurrency } from "../lib/currency";

export const DEMO_ACCOUNTS = [
  { name: "Anna Lind", email: "anna@demo.example", password: "Demo-Anna-2026!", owns: "Tools" },
  { name: "Erik Berg", email: "erik@demo.example", password: "Demo-Erik-2026!", owns: "Outdoors" },
  { name: "Sara Holm", email: "sara@demo.example", password: "Demo-Sara-2026!", owns: "Events and cameras" },
  { name: "Maja Nordin", email: "maja@demo.example", password: "Demo-Maja-2026!", owns: "Mixed catalogue" },
  { name: "Oskar Nilsson", email: "oskar@demo.example", password: "Demo-Oskar-2026!", owns: "Mixed catalogue" },
] as const;

export function firstParam(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export function uuidParam(value: string | string[] | undefined): string | null {
  const v = firstParam(value);
  return v && UUID.test(v) ? v : null;
}

export function formatSek(amount: number): string {
  return formatCurrency(amount);
}

export function formatDateRange(start: string, end: string): string {
  return start === end ? start : `${start} to ${end}`;
}

export function formatTimestamp(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toISOString().slice(0, 16).replace("T", " ") + " UTC";
}

export function errorMessage(error: unknown, fallback = "Something went wrong. Try again."): string {
  if (error instanceof Error && error.name === "AbortError") return "";
  const status = (error as { status?: number } | null)?.status;
  if (status === 401) return "Your session has ended. Sign in again.";
  if (status === 403) return "You do not have access to that.";
  if (status === 404) return "That item was not found.";
  if (status === 429) return "Too many attempts. Wait a moment and try again.";
  return error instanceof Error && error.message ? error.message : fallback;
}
