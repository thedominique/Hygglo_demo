import { randomUUID } from "node:crypto";
import type pg from "pg";
import type { Notification, SwishTransaction } from "@demo/contracts";
import type { SwishService } from "./swish.ts";
import { SwishHttpError } from "./swishRepository.ts";
import { postWalletEntry } from "./wallet.ts";

export const BOOKING_HOLD_MINUTES = 15;
export const OWNER_APPROVAL_HOURS = 24;
// A first reconciliation can CREATE then GET, each with a fixed 10s transport deadline.
// Keep crash/in-flight protection separate from the short completed-IO poll interval.
const RECONCILE_SECONDS = 24;
const PENDING_RETRY_SECONDS = 2;
const UNKNOWN_RETRY_SECONDS = 12;
const FAILED = new Set(["ERROR", "DECLINED", "CANCELLED"]);

export async function bookingTransaction<T>(pool: pg.Pool, action: (client: pg.PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try { await client.query("BEGIN"); const result = await action(client); await client.query("COMMIT"); return result; }
  catch (error) { await client.query("ROLLBACK").catch(() => undefined); throw error; }
  finally { client.release(); }
}

export async function notifyBooking(client: pg.Pool | pg.PoolClient, userId: string, bookingId: string, kind: Notification["kind"], title: string, body: string) {
  await client.query(`INSERT INTO demo_notifications(id,user_id,booking_id,kind,title,body) VALUES($1,$2,$3,$4,$5,$6)
    ON CONFLICT(booking_id,kind) DO NOTHING`, [randomUUID(), userId, bookingId, kind, title, body]);
}

export type FundingRow = {
  id: string; renter_id: string; owner_id: string; total_price_sek: number;
  wallet_applied_ore: number; swish_amount_ore: number; status: string;
  payment_request_id: string | null;
  payment_scenario: "success" | "error";
  payment_choice?: "success" | "error" | null;
  financial_policy_version: "legacy-v1" | "original-source-v1";
  refund_preference: "original" | "wallet";
  pricing_policy: "owner20-v1" | "legacy-no-fee"; owner_service_fee_ore: number;
};

/** Approval moves only the snapshotted net to the owner; commission is a demo allocation, not money. */
export async function creditBookingOwner(client: pg.PoolClient, row: FundingRow): Promise<void> {
  const grossOre = row.total_price_sek * 100;
  const feeOre = row.owner_service_fee_ore;
  const ownerNetOre = grossOre - feeOre;
  await postWalletEntry(client, { userId: row.owner_id, amountOre: ownerNetOre,
    operationKey: `booking:${row.id}:owner-credit`, kind: "booking_income", bookingId: row.id });
  if (feeOre > 0) await client.query(`INSERT INTO demo_booking_commissions(booking_id,gross_ore,owner_net_ore,amount_ore)
    VALUES($1,$2,$3,$4) ON CONFLICT(booking_id) DO NOTHING`, [row.id, grossOre, ownerNetOre, feeOre]);
}

/** No external refund is sent: MSS has no money to return. This is an explicit simulation record. */
export function originalRefundOre(row: FundingRow, fullyFunded: boolean): number {
  return fullyFunded && row.financial_policy_version === "original-source-v1" && row.refund_preference === "original" ? row.swish_amount_ore : 0;
}
export function bookingRefundDescription(row: FundingRow): string {
  return row.financial_policy_version === "original-source-v1" && row.refund_preference === "original"
    ? "The wallet-funded portion was restored to your demo wallet. Any Swish-funded portion is recorded as a SIMULATED original-source refund only; MSS has no real money and no external refund was sent."
    : "The full rental total was credited to your demo wallet by your selected or legacy wallet-credit policy. This is wallet credit, not a bank refund. No real money moves.";
}
/** The same idempotent ledger key handles decline, cancellation and expiry races. */
export async function returnBookingFunds(client: pg.PoolClient, row: FundingRow, fullyFunded: boolean): Promise<number> {
  const originalOre = originalRefundOre(row, fullyFunded);
  const amountOre = fullyFunded ? row.total_price_sek * 100 - originalOre : row.wallet_applied_ore;
  if (originalOre) await client.query("UPDATE demo_bookings SET original_refund_ore=$2 WHERE id=$1", [row.id, originalOre]);
  if (amountOre > 0) await postWalletEntry(client, {
    userId: row.renter_id, amountOre, bookingId: row.id,
    operationKey: `booking:${row.id}:${fullyFunded ? "renter-credit" : "release"}`,
    kind: fullyFunded ? "booking_refund" : "booking_release",
  });
  return amountOre;
}

/** Caller holds the booking lock and, for competing decisions, the listing lock. */
export async function declineFundedRequest(client: pg.PoolClient, row: FundingRow, competing = false): Promise<void> {
  const returned = await returnBookingFunds(client, row, true);
  await client.query(`UPDATE demo_bookings SET status='declined',payment_status=$2,wallet_returned_ore=$3 WHERE id=$1`,
    [row.id, originalRefundOre(row, true) ? "refunded" : "credited", returned]);
  await notifyBooking(client, row.renter_id, row.id, "request_declined", competing
    ? "Rental request automatically declined · overlapping booking approved" : "Rental request declined · funds returned",
  (competing ? "Another request for this listing was approved for overlapping dates. " : "") + bookingRefundDescription(row));
}

export async function markRequestFunded(client: pg.PoolClient, row: FundingRow) {
  await client.query(`UPDATE demo_bookings SET status='pending_approval',payment_status='paid',
    hold_expires_at=clock_timestamp()+$2*interval '1 hour' WHERE id=$1`, [row.id, OWNER_APPROVAL_HOURS]);
  await notifyBooking(client, row.owner_id, row.id, "request_received", "Paid rental request awaiting your decision",
    row.financial_policy_version === "original-source-v1"
      ? "This request is fully funded with demo wallet credit and/or verified MSS payment. Approve to confirm with pending earnings; complete the demo rental later to make net earnings available. Declining follows the renter's snapshotted refund choice. No real money moves."
      : "This legacy request is fully funded. Approve to confirm and credit your demo wallet, or decline to credit the renter's wallet. No real money moves.");
}

// Same public transaction shape as SwishService. UTC Z timestamps satisfy the shared schema.
export function swishJson(alias: string): string {
  const time = (column: string) => `to_char(${alias}.${column} AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;
  return `CASE WHEN ${alias}.id IS NULL THEN NULL ELSE json_build_object(
    'id',${alias}.id,'environment','mss','kind',${alias}.kind,'amountOre',${alias}.amount_ore,'currency','SEK',
    'scenario',${alias}.scenario,'status',${alias}.status,'upstreamId',${alias}.upstream_id,
    'paymentReference',${alias}.payment_reference,'errorCode',${alias}.error_code,'errorMessage',${alias}.error_message,
    'callbackReceived',${alias}.callback_received,'createdAt',${time("created_at")},'updatedAt',${time("updated_at")}) END`;
}

/** Durable booking outbox. All external network IO is outside transactions/locks. */
export class BookingPayments {
  private readonly pool: pg.Pool;
  private readonly swish?: SwishService;
  constructor(pool: pg.Pool, swish?: SwishService) { this.pool = pool; this.swish = swish; }
  get available(): boolean { return Boolean(this.swish?.provider && this.swish.config.settings && this.swish.config.public.available); }

  /** Only unsent or authoritatively fully-funded requests may expire. */
  async expireHolds(listingId?: string, limit = 5): Promise<void> {
    const candidates = await this.pool.query<{ id: string }>(`SELECT id FROM demo_bookings
      WHERE hold_expires_at<=clock_timestamp() AND (status='pending_approval' OR (status='pending_payment' AND payment_started_at IS NULL))
      ${listingId ? "AND listing_id=$2" : ""} ORDER BY hold_expires_at,id LIMIT $1`, [Math.max(1, Math.min(10, limit)), ...(listingId ? [listingId] : [])]);
    for (const candidate of candidates.rows) await bookingTransaction(this.pool, async (client) => {
      const found = await client.query<FundingRow>(`SELECT * FROM demo_bookings WHERE id=$1 AND hold_expires_at<=clock_timestamp()
        AND (status='pending_approval' OR (status='pending_payment' AND payment_started_at IS NULL)) FOR UPDATE SKIP LOCKED`, [candidate.id]);
      const row = found.rows[0];
      if (!row) return;
      const returned = await returnBookingFunds(client, row, row.status === "pending_approval");
      await client.query("UPDATE demo_bookings SET status='expired',payment_status=$2,wallet_returned_ore=$3 WHERE id=$1",
        [row.id, row.status === "pending_approval" ? (originalRefundOre(row, true) ? "refunded" : "credited") : "not_paid", returned]);
      await notifyBooking(client, row.renter_id, row.id, "request_expired", "Rental request expired",
        row.status === "pending_approval" ? bookingRefundDescription(row)
          : "The unpaid request expired before payment submission. Any reserved wallet credit was restored.");
    });
  }

  async reconcile(id: string): Promise<void> {
    if (!this.available) return;
    // Atomic cross-process lease. Set the durable no-release barrier BEFORE IO.
    const result = await this.pool.query<FundingRow & { reconcile_claim: string }>(`UPDATE demo_bookings SET
      next_reconcile_at=clock_timestamp()+$2*interval '1 second',
      payment_started_at=COALESCE(payment_started_at,clock_timestamp())
      WHERE id=$1 AND status='pending_payment' AND payment_request_id IS NOT NULL
      AND (payment_flow='direct' OR payment_choice IS NOT NULL)
      AND (payment_identity='none' OR (payment_identity_used_at IS NOT NULL AND payment_identity_order_id IS NOT NULL))
      AND next_reconcile_at<=clock_timestamp()
      AND (payment_started_at IS NOT NULL OR hold_expires_at>clock_timestamp())
      RETURNING *,next_reconcile_at::text AS reconcile_claim`, [id, RECONCILE_SECONDS]);
    const work = result.rows[0];
    if (!work?.payment_request_id) return;
    let transaction: SwishTransaction;
    let retrieved = false;
    try {
      const existing = await this.swish!.repository.get(work.payment_request_id);
      if (existing) {
        // Real SwishProvider.create only returns CREATED/ERROR/UNKNOWN. A cached
        // PAID in this repository therefore came from its verified mTLS GET.
        transaction = await this.swish!.get(work.payment_request_id);
        retrieved = true;
      } else {
        // Both the business request and its stable instruction ID are committed.
        // SwishService also reserves before IO and never re-creates unknown results.
        transaction = await this.swish!.create({ requestId: work.payment_request_id, kind: "payment", amountOre: work.swish_amount_ore, scenario: work.payment_choice ?? work.payment_scenario });
        if (transaction.status === "CREATED" || transaction.status === "UNKNOWN") {
          // CREATE is never proof of payment. Verify immediately instead of making
          // the user wait for a whole booking lease/background sweep before GET.
          transaction = await this.swish!.get(work.payment_request_id);
          retrieved = true;
        }
      }
    } catch (error) {
      if (error instanceof SwishHttpError && error.status === 429) {
        await this.pool.query(`UPDATE demo_bookings SET next_reconcile_at=clock_timestamp()+interval '60 seconds'
          WHERE id=$1 AND next_reconcile_at=$2::timestamptz`, [id, work.reconcile_claim]);
        return;
      }
      throw error;
    }
    if (transaction.status === "PAID" && !retrieved) return;
    await bookingTransaction(this.pool, async (client) => {
      // The lease/provider IO above is durable and lock-free. Terminal business
      // changes serialize with checkout/approval before taking any booking/wallet lock.
      await client.query("SELECT id FROM listings WHERE id=(SELECT listing_id FROM demo_bookings WHERE id=$1) FOR NO KEY UPDATE", [id]);
      const row = (await client.query<FundingRow>("SELECT * FROM demo_bookings WHERE id=$1 AND status='pending_payment' FOR UPDATE", [id])).rows[0];
      if (!row) return;
      if (transaction.status === "PAID") {
        const conflict = await client.query(`SELECT 1 FROM demo_bookings confirmed JOIN demo_bookings request
          ON confirmed.listing_id=request.listing_id AND confirmed.start_date<=request.end_date AND confirmed.end_date>=request.start_date
          WHERE request.id=$1 AND confirmed.status='confirmed' LIMIT 1`, [id]);
        // A payment already in flight is never cancelled or presumed unpaid by
        // approval. Once verified, return its full funding under its own snapshot.
        if (conflict.rowCount) await declineFundedRequest(client, row, true);
        else await markRequestFunded(client, row);
      } else if (FAILED.has(transaction.status)) {
        const returned = await returnBookingFunds(client, row, false);
        await client.query("UPDATE demo_bookings SET status='payment_failed',payment_status='failed',wallet_returned_ore=$2 WHERE id=$1", [id, returned]);
      } else {
        await client.query("UPDATE demo_bookings SET payment_status=$2 WHERE id=$1", [id, transaction.status === "UNKNOWN" ? "unknown" : "pending"]);
      }
      // Completion releases only our exact claim (PostgreSQL microseconds intact).
      // A crash/unexpected error retains the full lease; a late worker cannot shorten a successor's.
      await client.query(`UPDATE demo_bookings SET next_reconcile_at=clock_timestamp()+$3*interval '1 second'
        WHERE id=$1 AND next_reconcile_at=$2::timestamptz`,
      [id, work.reconcile_claim, transaction.status === "UNKNOWN" ? UNKNOWN_RETRY_SECONDS : PENDING_RETRY_SECONDS]);
    });
  }

  async reconcileBatch(limit = 3): Promise<void> {
    await this.expireHolds(undefined, limit);
    if (!this.available) return;
    const due = await this.pool.query<{ id: string }>(`SELECT id FROM demo_bookings WHERE status='pending_payment' AND payment_request_id IS NOT NULL
      AND (payment_flow='direct' OR payment_choice IS NOT NULL)
      AND (payment_identity='none' OR (payment_identity_used_at IS NOT NULL AND payment_identity_order_id IS NOT NULL))
      AND next_reconcile_at<=clock_timestamp() ORDER BY next_reconcile_at,id LIMIT $1`, [Math.max(1, Math.min(5, Math.floor(limit)))]);
    const results = await Promise.allSettled(due.rows.map((row) => this.reconcile(row.id)));
    const rejected = results.find((result) => result.status === "rejected");
    if (rejected?.status === "rejected") throw rejected.reason;
  }
}

/** Bounded, non-overlapping work survives a closed browser; stop drains active IO. */
export function startBookingReconciler(service: Pick<BookingPayments, "reconcileBatch">, logError: (error: unknown) => void, intervalMs = 8000) {
  let stopped = false;
  let active: Promise<void> | null = null;
  const tick = () => {
    if (stopped || active) return;
    active = service.reconcileBatch(3).catch(logError).finally(() => { active = null; });
  };
  const timer = setInterval(tick, intervalMs);
  timer.unref();
  tick();
  return async () => { stopped = true; clearInterval(timer); await active; };
}
