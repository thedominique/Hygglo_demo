import { Router, type ErrorRequestHandler } from "express";
import type pg from "pg";
import { z } from "zod";
import { activeSession } from "./auth.ts";
import { bookingTransaction, declineFundedRequest, returnBookingFunds, type FundingRow } from "./bookingPayments.ts";
import { lockWallet } from "./wallet.ts";

class RemovalError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string, message: string) { super(message); this.status = status; this.code = code; }
}
const fail = (status: number, code: string, message: string): never => { throw new RemovalError(status, code, message); };
type RemovalBooking = FundingRow & { listing_id: string; payment_started_at: Date | null; completed_at: Date | null; owner_credited_at: Date | null; payment_status: string; end_date: string };
const activeRental = (row: RemovalBooking, today: string) => row.status === "confirmed" && !row.completed_at
  && (row.end_date >= today || (row.financial_policy_version === "original-source-v1" && row.payment_status === "paid"));

/** No provider IO: unresolved submissions block. Every consequence and tombstone
 * commits together, using listing -> user -> all bookings -> sorted wallets. */
export function createRemovalLifecycleRouter(opts: { pool: pg.Pool; corsOrigins?: string[]; secureCookies?: boolean; logError?: (error: unknown) => void }) {
  const { pool } = opts; const router = Router();
  router.use((req, res, next) => {
    if (req.method !== "DELETE" || !/^\/(?:listings\/[^/]+|auth\/account)\/?$/.test(req.path)) return next("router");
    res.setHeader("Cache-Control", "no-store");
    if (req.headers.origin && !(opts.corsOrigins ?? []).includes(req.headers.origin)) return next(new RemovalError(403, "origin_forbidden", "Request origin is not allowed."));
    if (Object.keys(req.query).length) return next(new RemovalError(400, "invalid_request", "Query parameters are not accepted."));
    next();
  });
  router.delete(["/listings/:id", "/auth/account"], async (req, res) => {
    const account = !req.params.id;
    const identity = await activeSession(pool, req.headers.cookie) ?? fail(401, "unauthorized", "Sign in to continue.");
    // Bind destructive account intent to the identity shown in the confirmation,
    // not a cookie another tab may have replaced before this request was sent.
    const expected = account ? z.string().uuid().safeParse(req.get("X-Demo-Expected-User")) : null;
    if (expected && !expected.success) fail(400, "invalid_expected_user", "Confirm the current account before deleting it.");
    const expectedId = expected?.success ? expected.data.toLowerCase() : null;
    if (account && expectedId !== identity.id) fail(409, "account_changed", "The signed-in account changed. Review the current account before deleting it.");
    if (!account && !z.string().uuid().safeParse(req.params.id).success) fail(404, "not_found", "Listing not found.");
    // A concurrent publish may add a listing before the user lock. Retry the whole
    // transaction on changed membership; never lock a newly found listing out of order.
    for (let attempt = 0; ; attempt++) {
      try {
        await bookingTransaction(pool, async (tx) => {
          const owned = account ? (await tx.query<{ id: string }>(`SELECT id FROM listings WHERE owner_id=$1
            UNION SELECT listing_id AS id FROM demo_bookings WHERE renter_id=$1 OR owner_id=$1 ORDER BY id`, [identity.id])).rows.map((row) => row.id) : [String(req.params.id).toLowerCase()];
          const listings = (await tx.query<{ id: string; owner_id: string; removed_at: Date | null }>("SELECT id,owner_id,removed_at FROM listings WHERE id=ANY($1::uuid[]) ORDER BY id FOR NO KEY UPDATE", [owned])).rows;
          const user = (await tx.query("SELECT id FROM demo_users WHERE id=$1 AND deleted_at IS NULL FOR NO KEY UPDATE", [identity.id])).rows[0];
          const currentIdentity = await activeSession(tx, req.headers.cookie) ?? fail(401, "unauthorized", "Sign in to continue.");
          if (!user) fail(401, "unauthorized", "Sign in to continue.");
          if (account && currentIdentity.id !== expectedId) fail(409, "account_changed", "The signed-in account changed. Review the current account before deleting it.");
          if (account) {
            const now = (await tx.query<{ id: string }>(`SELECT id FROM listings WHERE owner_id=$1
              UNION SELECT listing_id AS id FROM demo_bookings WHERE renter_id=$1 OR owner_id=$1 ORDER BY id`, [identity.id])).rows.map((row) => row.id);
            if (now.join() !== owned.join()) throw new RemovalError(409, "removal_retry", "Your listings changed. Retry deleting your account.");
          } else {
            const listing = listings[0] ?? fail(404, "not_found", "Listing not found.");
            if (listing.owner_id !== identity.id) fail(403, "not_owner", "Only the owner can remove this listing.");
            if (listing.removed_at) return;
          }
          const listingIds = account ? listings.filter((row) => row.owner_id === identity.id).map((row) => row.id) : owned;
          const bookings = (await tx.query<RemovalBooking>(`SELECT *,end_date::text AS end_date FROM demo_bookings
            WHERE listing_id=ANY($1::uuid[]) ${account ? "OR renter_id=$2 OR owner_id=$2" : ""} ORDER BY id FOR UPDATE`, account ? [listingIds, identity.id] : [listingIds])).rows;
          const today = (await tx.query<{ today: string }>("SELECT (transaction_timestamp() AT TIME ZONE 'Europe/Stockholm')::date::text AS today")).rows[0]!.today;
          const suffix = account ? "deleting your account." : "removing this listing.";
          if (account && bookings.some((row) => row.renter_id === identity.id && ["pending_payment", "pending_approval"].includes(row.status)))
            fail(409, "renter_requests_pending", "Cancel or settle your pending rental requests before deleting your account.");
          if (account && bookings.some((row) => row.owner_id === identity.id && row.status === "confirmed" && row.payment_status === "paid" && !row.owner_credited_at))
            fail(409, "pending_earnings", "Complete your confirmed demo rentals and settle their earnings before deleting your account.");
          if (bookings.some((row) => activeRental(row, today))) fail(409, "active_rentals", `Complete or settle confirmed demo rentals before ${suffix}`);
          if (bookings.some((row) => row.status === "pending_payment" && row.payment_started_at))
            fail(409, "payment_unresolved", `A payment is still being resolved. Wait for its final status before ${suffix}`);
          // Check payout state again under the wallet lock below, to serialize with
          // creation/reconciliation without reversing their wallet -> payout order.
          const affected = bookings.filter((row) => listingIds.includes(row.listing_id)
            && ["pending_approval", "pending_payment"].includes(row.status));
          const walletIds = new Set(affected.map((row) => row.renter_id));
          if (account) walletIds.add(identity.id);
          for (const id of [...walletIds].sort()) await lockWallet(tx, id);
          if (account) {
            if ((await tx.query("SELECT id FROM demo_wallet_payouts WHERE user_id=$1 AND status IN ('CREATING','CREATED','UNKNOWN') LIMIT 1", [identity.id])).rowCount)
              fail(409, "payout_unresolved", "A payout is still being resolved. Wait for its final status before deleting your account.");
            if ((await lockWallet(tx, identity.id)).balanceOre !== 0)
              fail(409, "balance_remaining", "Your demo wallet still has available credit. Settle the balance before deleting your account.");
          }
          for (const row of affected) {
            if (row.status === "pending_approval") await declineFundedRequest(tx, row);
            else {
              const returned = await returnBookingFunds(tx, row, false);
              await tx.query("UPDATE demo_bookings SET status='cancelled',payment_status='not_paid',wallet_returned_ore=$2 WHERE id=$1", [row.id, returned]);
            }
          }
          await tx.query("UPDATE listings SET removed_at=COALESCE(removed_at,clock_timestamp()) WHERE id=ANY($1::uuid[])", [listingIds]);
          if (account) {
            await tx.query("UPDATE demo_users SET deleted_at=clock_timestamp() WHERE id=$1", [identity.id]);
            await tx.query("DELETE FROM demo_profile_locations WHERE user_id=$1", [identity.id]);
            await tx.query("DELETE FROM demo_sessions WHERE user_id=$1", [identity.id]);
          }
        });
        break;
      } catch (error) {
        if (error instanceof RemovalError && error.code === "removal_retry" && attempt < 2) continue;
        throw error;
      }
    }
    res.json({ ok: true });
  });
  const errors: ErrorRequestHandler = (error, _req, res, _next) => {
    if (error instanceof RemovalError) { res.status(error.status).json({ error: { code: error.code, message: error.message } }); return; }
    opts.logError?.(error); res.status(500).json({ error: { code: "internal_error", message: "Removal could not be confirmed. Retry safely." } });
  };
  router.use(errors); return router;
}
