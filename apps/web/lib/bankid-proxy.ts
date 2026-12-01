import { isIP } from "node:net";

export const BANKID_COOKIE = "__Host-demo_bankid";
export type BankidProxyConfig = { publicOrigin?: string; apiKey?: string; trustFlyClientIp?: boolean; flyAppName?: string };

/** This adapter is enabled only on an explicitly trusted Fly HTTPS deployment.
 * Never substitute XFF, request.ip, a browser-supplied custom header, or a fake IP.
 */
export function bankidClientIp(request: Request, config: BankidProxyConfig): string | null {
  if (!config.trustFlyClientIp || !/^[a-z0-9][a-z0-9-]{0,62}$/.test(config.flyAppName ?? "")) return null;
  try {
    const origin = new URL(config.publicOrigin ?? "");
    if (origin.protocol !== "https:" || origin.origin !== config.publicOrigin) return null;
  } catch { return null; }
  const value = request.headers.get("Fly-Client-IP");
  // A single bare address only: reject whitespace, ports, zones and proxy lists.
  return value && value === value.trim() && !value.includes("%") && isIP(value) !== 0 ? value : null;
}

/** Duplicate/invalid binding cookies fail closed instead of choosing one. */
export function bankidBindingCookie(input: string | null): string | null {
  const matches = (input ?? "").split(";").map(part => part.trim()).filter(part => part.split("=", 1)[0] === BANKID_COOKIE);
  return matches.length === 1 && /^__Host-demo_bankid=[a-f0-9]{64}$/.test(matches[0]!) ? matches[0]! : null;
}

/** Relay only the exact host-only, short-lived binding cookie emitted by start.
 * Extra cookies, Domain, unknown attributes and combined Set-Cookie are rejected.
 */
export function validBankidSetCookie(input: string | null): string | null {
  if (!input || input.includes(",")) return null;
  const [cookie, ...parts] = input.split(";").map(part => part.trim());
  if (!/^__Host-demo_bankid=[a-f0-9]{64}$/.test(cookie ?? "")) return null;
  const attributes = parts.map(part => part.toLowerCase());
  const expected = ["secure", "httponly", "samesite=lax", "path=/", "max-age=600"];
  return attributes.length === expected.length && expected.every(part => attributes.filter(value => value === part).length === 1) ? input : null;
}
