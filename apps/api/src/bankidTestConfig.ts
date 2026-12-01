import { createHmac, timingSafeEqual } from "node:crypto";
import { createSecureContext } from "node:tls";
import { isIP } from "node:net";

export const BANKID_TEST_ORIGIN = "https://appapi2.test.bankid.com";
export const BANKID_IDENTITY_DOMAIN = "bankid-test-identity";
export type BankidTestSettings = {
  pfx: Buffer; passphrase: string; ca: string; publicOrigin: string;
  identityHmacKey: Buffer; links: ReadonlyMap<string, string>; apiKey: string;
};
/** Optional, fail-closed, test-only. No endpoint switch and no identity values in public configuration. */
export function loadBankidTestConfig(env: NodeJS.ProcessEnv = process.env): BankidTestSettings | undefined {
  if (env.BANKID_TEST_ENABLED !== "true") return;
  try {
    const encoded = env.BANKID_TEST_PFX_BASE64 ?? "";
    if (!encoded || encoded.length > 100_000 || !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) return;
    const pfx = Buffer.from(encoded, "base64");
    const passphrase = env.BANKID_TEST_PFX_PASSPHRASE ?? "";
    const ca = env.BANKID_TEST_CA_PEM ?? "";
    const publicOrigin = env.BANKID_TEST_PUBLIC_ORIGIN ?? "";
    const origin = new URL(publicOrigin);
    if (origin.protocol !== "https:" || origin.origin !== publicOrigin || origin.username || origin.password || origin.port) return;
    const key = env.BANKID_TEST_IDENTITY_HMAC_KEY ?? "";
    if (!/^[a-f0-9]{64}$/.test(key)) return;
    const apiKey = env.DEMO_API_KEY ?? "";
    if (apiKey.length < 32 || apiKey.length > 512 || passphrase.length > 512 || ca.length > 50_000 || !ca.includes("-----BEGIN CERTIFICATE-----")) return;
    const raw = env.BANKID_TEST_LINKS_JSON ?? "";
    if (raw.length > 50_000) return;
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return;
    const links = new Map<string, string>();
    for (const [renter, digest] of Object.entries(parsed)) {
      if (!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(renter) || typeof digest !== "string" || !/^[a-f0-9]{64}$/.test(digest)) return;
      links.set(renter, digest);
    }
    if (!links.size || links.size > 100) return;
    createSecureContext({ pfx, passphrase, ca, minVersion: "TLSv1.2" });
    return { pfx, passphrase, ca, publicOrigin, identityHmacKey: Buffer.from(key, "hex"), links, apiKey };
  } catch { return; }
}
export function bankidIdentityDigest(key: Buffer, personalNumber: string): string | null {
  // The TEST provider's canonical 12-digit value is used only in memory.
  if (!/^\d{12}$/.test(personalNumber)) return null;
  return createHmac("sha256", key).update(`${BANKID_IDENTITY_DOMAIN}\0${personalNumber}`).digest("hex");
}
export function sameSecret(a: string, b: string): boolean {
  const left = Buffer.from(a); const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}
/** One literal address from the authenticated web hop, never XFF or Express req.ip. */
export function canonicalBankidIp(value: unknown): string | null {
  if (typeof value !== "string" || value.length > 45 || !isIP(value)) return null;
  if (isIP(value) === 4) return value;
  try {
    const normalized = new URL(`http://[${value}]/`).hostname.slice(1, -1);
    // IPv4-mapped IPv6 is canonically represented by its IPv4 address.
    const mapped = /^::ffff:([a-f0-9]{1,4}):([a-f0-9]{1,4})$/.exec(normalized);
    if (mapped) { const n = parseInt(mapped[1]!, 16) * 65536 + parseInt(mapped[2]!, 16); return [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join("."); }
    return normalized;
  } catch { return null; }
}
