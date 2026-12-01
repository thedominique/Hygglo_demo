import { randomBytes, randomUUID } from "node:crypto";
import type { Request } from "express";
import type pg from "pg";
import type { BookingPaymentIdentity } from "@demo/contracts";
import { hashToken } from "./auth.ts";
import { bankidIdentityDigest, canonicalBankidIp, sameSecret, type BankidTestSettings } from "./bankidTestConfig.ts";
import type { BankidCollect, BankidTestProvider } from "./bankidTestProvider.ts";

export class BankidTestError extends Error {
  readonly status: number; readonly code: string;
  constructor(status: number, code: string, message: string) { super(message); this.status = status; this.code = code; }
}
const fail = (status: number, code: string, message: string): never => { throw new BankidTestError(status, code, message); };
export const bindingRequired = (): never => fail(403, "bankid_binding_required", "Return to the original phone browser or create a new payment link.");
export type IdentityBooking = { id: string; renter_id: string; payment_challenge_hash: string | null;
  payment_challenge_session_hash: string | null; payment_challenge_expires_at: Date | null; hold_expires_at: Date;
  payment_identity: string; payment_identity_expected_digest: string | null };
export type BankidOrder = { id: string; booking_id: string; challenge_hash: string; renter_id: string; session_hash: string;
  browser_hash: string; return_nonce_hash: string; client_ip: string; status: BookingPaymentIdentity["status"];
  hint: BookingPaymentIdentity["hint"]; order_ref: string | null; expires_at: Date; next_collect_at: Date; collect_generation: number };
export const BANKID_COOKIE = "__Host-demo_bankid";
export function bankidBrowserCookie(header: string | undefined): string | null {
  const entries = (header ?? "").split(";").map((part) => part.trim()).filter((part) => part.split("=", 1)[0] === BANKID_COOKIE);
  if (!entries.length) return null;
  if (entries.length !== 1 || !new RegExp(`^${BANKID_COOKIE}=[a-f0-9]{64}$`).test(entries[0]!)) bindingRequired();
  return entries[0]!.slice(BANKID_COOKIE.length + 1);
}
export const bankidSetCookie = (value: string) => `${BANKID_COOKIE}=${value}; Secure; HttpOnly; SameSite=Lax; Path=/; Max-Age=600`;
export class BankidTestGate {
  readonly settings: BankidTestSettings; readonly provider: BankidTestProvider;
  constructor(settings: BankidTestSettings, provider: BankidTestProvider) { this.settings = settings; this.provider = provider; }
  expectedDigest(renter: string) { return this.settings.links.get(renter); }
  trustedIp(req: Request): string {
    const key = req.headers["x-demo-api-key"];
    if (typeof key !== "string" || !sameSecret(key, this.settings.apiKey)) fail(403, "bankid_proxy_required", "Use the demo website to continue BankID TEST.");
    const ip = canonicalBankidIp(req.headers["x-demo-bankid-client-ip"]);
    return ip ?? fail(403, "bankid_proxy_required", "A trusted phone connection is required for BankID TEST.");
  }
  async order(tx: pg.PoolClient, row: IdentityBooking): Promise<BankidOrder | null> {
    return (await tx.query<BankidOrder>(`SELECT * FROM demo_booking_bankid_orders WHERE booking_id=$1 AND challenge_hash=$2
      AND renter_id=$3 AND session_hash=$4 FOR UPDATE`, [row.id, row.payment_challenge_hash, row.renter_id, row.payment_challenge_session_hash])).rows[0] ?? null;
  }
  async identity(tx: pg.PoolClient, row: IdentityBooking): Promise<BookingPaymentIdentity | undefined> {
    if (row.payment_identity !== "bankid-test") return;
    const order = await this.order(tx, row);
    if (!order) return { mode: "bankid-test", status: "required", hint: null, expiresAt: null };
    // Expiry is persisted without releasing the single-order constraint.
    if (!(await tx.query("SELECT $1::timestamptz>clock_timestamp() AS live", [order.expires_at])).rows[0]?.live) {
      await tx.query("UPDATE demo_booking_bankid_orders SET status='expired',hint=NULL,collect_generation=collect_generation+1 WHERE id=$1", [order.id]);
      order.status = "expired"; order.hint = null;
    }
    return { mode: "bankid-test", status: order.status, hint: order.hint, expiresAt: order.expires_at.toISOString() };
  }
  bind(order: BankidOrder, cookie: string | null, ip: string) {
    if (!cookie || !sameSecret(order.browser_hash, hashToken(cookie))) bindingRequired();
    if (order.client_ip !== ip) fail(403, "bankid_binding_required", "Use the original phone connection or create a new payment link.");
  }
  async prepareStart(tx: pg.PoolClient, row: IdentityBooking, cookie: string | null, ip: string) {
    const existing = await this.order(tx, row);
    if (existing) { this.bind(existing, cookie, ip); return { order: existing, fresh: false, cookie: null, nonce: null }; }
    const browser = cookie ?? randomBytes(32).toString("hex");
    const nonce = randomBytes(32).toString("hex");
    const order = (await tx.query<BankidOrder>(`INSERT INTO demo_booking_bankid_orders
      (id,booking_id,challenge_hash,renter_id,session_hash,browser_hash,return_nonce_hash,client_ip,status,hint,expires_at)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'starting','retry_status',LEAST($9::timestamptz,$10::timestamptz,clock_timestamp()+interval '5 minutes')) RETURNING *`,
    [randomUUID(), row.id, row.payment_challenge_hash, row.renter_id, row.payment_challenge_session_hash, hashToken(browser), hashToken(nonce), ip, row.payment_challenge_expires_at, row.hold_expires_at])).rows[0]!;
    return { order, fresh: true, cookie: cookie ? null : browser, nonce };
  }
  async finishCollect(tx: pg.PoolClient, row: IdentityBooking, order: BankidOrder, result: BankidCollect | null) {
    let status: BankidOrder["status"] = "unknown"; let hint: BankidOrder["hint"] = "retry_status";
    if (result?.orderRef === order.order_ref) {
      if (result.status === "complete") {
        const digest = bankidIdentityDigest(this.settings.identityHmacKey, result.personalNumber);
        if (!digest || !row.payment_identity_expected_digest || !sameSecret(digest, row.payment_identity_expected_digest)) { status = "failed"; hint = "identity_mismatch"; }
        else if (canonicalBankidIp(result.deviceIp) !== order.client_ip) { status = "failed"; hint = "device_mismatch"; }
        else { status = "verified"; hint = null; }
      } else if (result.status === "failed") { status = "failed"; hint = null; }
      else { status = "pending"; hint = result.hintCode === "outstandingTransaction" ? "open_app" : "confirm_in_app"; }
    }
    await tx.query("UPDATE demo_booking_bankid_orders SET status=$2,hint=$3,collect_inflight_until=NULL WHERE id=$1", [order.id, status, hint]);
  }
}
