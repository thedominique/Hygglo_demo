import { randomBytes } from "node:crypto";
import { Router, json } from "express";
import type { Request, RequestHandler, ErrorRequestHandler } from "express";
import type pg from "pg";
import { z } from "zod";
import { bookingPaymentChallengeInspectSchema, bookingPaymentChallengeResolveSchema, bookingPaymentBankidStartSchema,
  bookingPaymentBankidCollectSchema, bookingPaymentBankidCancelSchema, type BookingPaymentChallenge } from "@demo/contracts";
import { activeSession, hashToken, sessionToken } from "./auth.ts";
import { bookingTransaction, type BookingPayments } from "./bookingPayments.ts";
import { BankidTestGate, BankidTestError, bankidBrowserCookie, bankidSetCookie, bindingRequired, type IdentityBooking, type BankidOrder } from "./bankidTest.ts";
import type { BankidAuth, BankidCollect } from "./bankidTestProvider.ts";

class ChallengeError extends Error {
  readonly status: number; readonly code: string;
  constructor(status: number, code: string, message: string) { super(message); this.status = status; this.code = code; }
}
const fail = (status: number, code: string, message: string): never => { throw new ChallengeError(status, code, message); };
const unavailable = (): never => fail(410, "challenge_unavailable", "This demo payment link is no longer available. Return to checkout.");
const parse = <T>(schema: z.ZodType<T>, body: unknown): T => {
  const parsed = schema.safeParse(body);
  return parsed.success ? parsed.data : fail(400, "invalid_request", "Invalid request body.");
};
type Row = IdentityBooking & { listing_id: string; status: string; payment_status: string;
  payment_flow: string; payment_choice: "success" | "error" | null; swish_amount_ore: number; payment_started_at: Date | null };
type Credential = { token: string } | { returnNonce: string };
export function challengeStatus(row: Pick<Row, "status" | "payment_status" | "payment_choice">): BookingPaymentChallenge["status"] {
  if (row.status === "expired") return "expired";
  if (row.status === "cancelled" || row.status === "declined") return "cancelled";
  if (row.payment_status === "paid") return "paid";
  if (row.payment_status === "failed") return "failed";
  if (row.payment_status === "unknown") return "unknown";
  return row.payment_choice === null ? "waiting" : "processing";
}
const safe = (row: Row): BookingPaymentChallenge => ({ amountOre: row.swish_amount_ore,
  expiresAt: row.payment_challenge_expires_at!.toISOString(), status: challengeStatus(row), scenario: row.payment_choice });

/** Tokens/nonces are hashed at rest; provider IO is always outside database transactions. */
export function createBookingPaymentChallengeRouter(opts: { pool: pg.Pool; payments: BookingPayments; corsOrigins?: string[]; bankid?: BankidTestGate }) {
  const { pool, payments, bankid } = opts;
  const router = Router();
  const wrap = (fn: RequestHandler): RequestHandler => (req, res, next) => { Promise.resolve(fn(req, res, next)).catch(next); };
  const gate = () => bankid ?? fail(503, "bankid_unavailable", "BankID TEST is not configured for this demo.");
  const limits = new Map<string, number>();
  let global = { inspect: 0, write: 0, collect: 0, until: 0 };
  router.use((req, res, next) => {
    if (!/^\/booking-payment-challenges\/(inspect|resolve|bankid\/(start|collect|cancel))\/?$/.test(req.path) && !/^\/bookings\/[^/]+\/payment-challenge\/?$/.test(req.path)) return next("router");
    res.setHeader("Cache-Control", "no-store"); res.setHeader("Referrer-Policy", "no-referrer");
    if (Object.keys(req.query).length) return next(new ChallengeError(400, "invalid_request", "Query parameters are not accepted."));
    if (req.method === "POST" && req.headers.origin && !(opts.corsOrigins ?? []).includes(req.headers.origin))
      return next(new ChallengeError(403, "origin_forbidden", "Request origin is not allowed."));
    if (req.method === "POST") {
      const now = Date.now();
      if (global.until <= now) { global = { inspect: 0, write: 0, collect: 0, until: now + 60_000 }; limits.clear(); }
      const kind = /\/inspect\/?$/.test(req.path) ? "inspect" : /\/collect\/?$/.test(req.path) ? "collect" : "write";
      const key = `${kind}:${req.ip ?? "unknown"}`;
      const count = (limits.get(key) ?? 0) + 1;
      if ((!limits.has(key) && limits.size >= 1000) || ++global[kind] > (kind === "write" ? 240 : 1200) || count > (kind === "write" ? 60 : 300)) {
        res.setHeader("Retry-After", "60"); return next(new ChallengeError(429, "rate_limited", "Too many demo payment requests. Try again shortly."));
      }
      limits.set(key, count);
    }
    next();
  });
  router.use(json({ limit: "1kb", strict: true }));
  const sessionLive = async (tx: pg.PoolClient, row: Row) => {
    const result = await tx.query(`SELECT s.token_hash FROM demo_sessions s JOIN demo_users u ON u.id=s.user_id
      WHERE s.token_hash=$1 AND s.user_id=$2 AND s.expires_at>clock_timestamp() AND u.deleted_at IS NULL FOR SHARE OF s,u`,
    [row.payment_challenge_session_hash, row.renter_id]);
    if (!result.rowCount) unavailable();
  };
  const live = async (tx: pg.PoolClient, row: Row) => {
    if (!(await tx.query("SELECT payment_challenge_expires_at>clock_timestamp() AS live FROM demo_bookings WHERE id=$1", [row.id])).rows[0]?.live) unavailable();
    await sessionLive(tx, row);
  };
  const pending = async (tx: pg.PoolClient, row: Row) => {
    if (row.status !== "pending_payment" || row.payment_flow !== "qr" || row.payment_choice !== null) unavailable();
    if (!(await tx.query("SELECT hold_expires_at>clock_timestamp() AS live FROM demo_bookings WHERE id=$1", [row.id])).rows[0]?.live) unavailable();
  };
  const capability = async <T>(req: Request, input: Credential, action?: (tx: pg.PoolClient, row: Row) => Promise<T>) => bookingTransaction(pool, async (tx) => {
    let hash: string;
    if ("token" in input) hash = hashToken(input.token);
    else {
      const ip = gate().trustedIp(req); const cookie = bankidBrowserCookie(req.headers.cookie);
      if (!cookie) bindingRequired();
      const order = (await tx.query<BankidOrder>("SELECT * FROM demo_booking_bankid_orders WHERE return_nonce_hash=$1", [hashToken(input.returnNonce)])).rows[0] ?? unavailable();
      gate().bind(order, cookie, ip); hash = order.challenge_hash;
    }
    const found = (await tx.query<Row>("SELECT * FROM demo_bookings WHERE payment_challenge_hash=$1", [hash])).rows[0] ?? unavailable();
    // Global lock order: listing -> live user/session -> booking -> identity order.
    await tx.query("SELECT id FROM listings WHERE id=$1 FOR NO KEY UPDATE", [found.listing_id]);
    await sessionLive(tx, found);
    const row = (await tx.query<Row>("SELECT * FROM demo_bookings WHERE id=$1 AND payment_challenge_hash=$2 FOR UPDATE", [found.id, hash])).rows[0] ?? unavailable();
    await live(tx, row);
    const extra = action ? await action(tx, row) : undefined;
    const identity = row.payment_identity === "bankid-test" ? bankid ? await bankid.identity(tx, row) : { mode: "bankid-test" as const, status: "required" as const, hint: null, expiresAt: null } : undefined;
    return { row, challenge: { ...safe(row), ...(identity ? { identity } : {}) }, extra };
  });
  const boundOrder = async (req: Request, tx: pg.PoolClient, row: Row) => {
    if (row.payment_identity !== "bankid-test") fail(409, "identity_required", "This payment link does not request BankID TEST.");
    const ip = gate().trustedIp(req);
    const order = await gate().order(tx, row) ?? fail(409, "identity_required", "Complete BankID TEST identification before choosing a demo outcome.");
    gate().bind(order, bankidBrowserCookie(req.headers.cookie), ip);
    return order;
  };
  const orderLive = async (tx: pg.PoolClient, row: Row, order: BankidOrder) => {
    await pending(tx, row);
    if (!(await tx.query("SELECT $1::timestamptz>clock_timestamp() AS live", [order.expires_at])).rows[0]?.live) unavailable();
  };
  router.post("/bookings/:id/payment-challenge", wrap(async (req, res) => {
    parse(z.object({}).strict(), req.body);
    const id = parse(z.string().uuid(), req.params.id).toLowerCase();
    const user = (await activeSession(pool, req.headers.cookie)) ?? fail(401, "unauthorized", "Sign in to continue.");
    const expected = parse(z.string().uuid(), req.headers["x-demo-expected-user"]).toLowerCase();
    if (expected !== user.id) fail(409, "account_changed", "Your signed-in account changed. Reload before continuing.");
    const member = (await pool.query<Row>("SELECT * FROM demo_bookings WHERE id=$1", [id])).rows[0] ?? fail(404, "not_found", "Booking not found.");
    if (member.renter_id !== user.id) fail(403, "renter_only", "Only the renter can create this demo payment link.");
    const token = randomBytes(32).toString("hex");
    const row = await bookingTransaction(pool, async (tx) => {
      await tx.query("SELECT id FROM listings WHERE id=$1 FOR NO KEY UPDATE", [member.listing_id]);
      if ((await activeSession(tx, req.headers.cookie, true))?.id !== user.id) fail(401, "unauthorized", "Sign in to continue.");
      const locked = (await tx.query<Row>("SELECT * FROM demo_bookings WHERE id=$1 FOR UPDATE", [id])).rows[0]!;
      if ((await activeSession(tx, req.headers.cookie))?.id !== user.id) fail(401, "unauthorized", "Sign in to continue.");
      if (locked.status !== "pending_payment" || locked.payment_flow !== "qr" || locked.swish_amount_ore <= 0 || locked.payment_choice !== null)
        fail(409, "challenge_not_available", "Only a pending QR checkout awaiting a choice can create a link.");
      await pending(tx, locked);
      if (!payments.available) fail(503, "swish_unavailable", "Swish test checkout is temporarily unavailable.");
      await tx.query("UPDATE demo_booking_bankid_orders SET status='cancelled',hint=NULL,collect_generation=collect_generation+1 WHERE booking_id=$1 AND status IN ('starting','pending','unknown','verified')", [id]);
      return (await tx.query<Row>(`UPDATE demo_bookings SET payment_challenge_hash=$2,payment_challenge_session_hash=$3,
        payment_challenge_expires_at=LEAST(hold_expires_at,clock_timestamp()+interval '10 minutes') WHERE id=$1 RETURNING *`,
      [id, hashToken(token), hashToken(sessionToken(req.headers.cookie)!)])).rows[0]!;
    });
    res.json({ ...safe(row), ...(row.payment_identity === "bankid-test" ? { identity: { mode: "bankid-test", status: "required", hint: null, expiresAt: null } } : {}), token });
  }));
  router.post("/booking-payment-challenges/inspect", wrap(async (req, res) => {
    const input = parse(bookingPaymentChallengeInspectSchema, req.body);
    const inspected = await capability(req, input);
    if (inspected.row.payment_choice !== null && ["processing", "unknown"].includes(inspected.challenge.status)) {
      // Read-only before explicit submission. Afterwards the phone can recover the
      // same operation even when the desktop/worker is absent; IO is outside locks.
      await payments.reconcile(inspected.row.id);
      res.json((await capability(req, input)).challenge);
    } else res.json(inspected.challenge);
  }));
  router.post("/booking-payment-challenges/bankid/start", wrap(async (req, res) => {
    const input = parse(bookingPaymentBankidStartSchema, req.body); const ip = gate().trustedIp(req);
    const prepared = await capability(req, input, async (tx, row) => {
      await pending(tx, row);
      if (row.payment_identity !== "bankid-test") fail(409, "identity_required", "This payment link does not request BankID TEST.");
      return gate().prepareStart(tx, row, bankidBrowserCookie(req.headers.cookie), ip);
    });
    const work = prepared.extra!;
    if (work.cookie) res.setHeader("Set-Cookie", bankidSetCookie(work.cookie));
    // Durable STARTING intent is committed before this call. Never repeat auth after an unknown response.
    if (!work.fresh) { res.json({ ...prepared.challenge, autoStartUrl: null }); return; }
    let result: BankidAuth | null = null;
    try { result = await gate().provider.auth(ip, `${gate().settings.publicOrigin}/pay#bankidNonce=${work.nonce}`); } catch { /* neutral UNKNOWN, no provider data logged */ }
    const final = await capability(req, input, async (tx, row) => {
      const order = await gate().order(tx, row) ?? unavailable(); if (order.id !== work.order.id) return unavailable();
      await orderLive(tx, row, order);
      if (order.status !== "starting") return false;
      await tx.query("UPDATE demo_booking_bankid_orders SET status=$2,hint=$3,order_ref=$4 WHERE id=$1", [order.id, result ? "pending" : "unknown", result ? "open_app" : "retry_status", result?.orderRef ?? null]);
      return Boolean(result);
    });
    res.json({ ...final.challenge, autoStartUrl: result && final.extra ? `https://app.bankid.com/?autostarttoken=${result.autoStartToken}` : null });
  }));
  router.post("/booking-payment-challenges/bankid/collect", wrap(async (req, res) => {
    const input = parse(bookingPaymentBankidCollectSchema, req.body); gate().trustedIp(req);
    const prepared = await capability(req, input, async (tx, row) => {
      const order = await boundOrder(req, tx, row); await orderLive(tx, row, order);
      if (!order.order_ref || !["pending", "unknown"].includes(order.status)) return null;
      // 10-second cross-process in-flight lease exceeds the fixed 8-second transport deadline.
      // The separate 2-second throttle still applies when a fast call releases its lease.
      return (await tx.query<BankidOrder>(`UPDATE demo_booking_bankid_orders SET next_collect_at=clock_timestamp()+interval '2 seconds',
        collect_inflight_until=clock_timestamp()+interval '10 seconds',collect_generation=collect_generation+1
        WHERE id=$1 AND next_collect_at<=clock_timestamp() AND (collect_inflight_until IS NULL OR collect_inflight_until<=clock_timestamp()) RETURNING *`, [order.id])).rows[0] ?? null;
    });
    const work = prepared.extra;
    if (!work) { res.json(prepared.challenge); return; }
    let result: BankidCollect | null = null;
    try { result = await gate().provider.collect(work.order_ref!); } catch { /* safe retry only through persisted lease */ }
    const final = await capability(req, input, async (tx, row) => {
      const order = await boundOrder(req, tx, row); await orderLive(tx, row, order);
      if (order.id === work.id && order.collect_generation === work.collect_generation && ["pending", "unknown"].includes(order.status)) await gate().finishCollect(tx, row, order, result);
    });
    res.json(final.challenge);
  }));
  router.post("/booking-payment-challenges/bankid/cancel", wrap(async (req, res) => {
    const input = parse(bookingPaymentBankidCancelSchema, req.body); gate().trustedIp(req);
    const prepared = await capability(req, input, async (tx, row) => {
      const order = await boundOrder(req, tx, row); await pending(tx, row);
      if (order.status === "cancelled") return null;
      await tx.query("UPDATE demo_booking_bankid_orders SET status='cancelled',hint=NULL,collect_generation=collect_generation+1 WHERE id=$1", [order.id]);
      return order.order_ref;
    });
    if (prepared.extra) { try { await gate().provider.cancel(prepared.extra); } catch { /* local revocation remains authoritative */ } }
    res.json((await capability(req, input)).challenge);
  }));
  router.post("/booking-payment-challenges/resolve", wrap(async (req, res) => {
    const input = parse(bookingPaymentChallengeResolveSchema, req.body);
    const resolved = await capability(req, input, async (tx, row) => {
      if (row.payment_choice !== null && row.payment_choice !== input.scenario) fail(409, "choice_conflict", "A different demo outcome was already selected.");
      if (row.payment_choice === null) await pending(tx, row);
      let proofOrderId: string | null = null;
      // Existing choice is immutable/idempotent. Identity expiry does not undo accepted payment proof.
      if (row.payment_identity === "bankid-test") {
        const order = await boundOrder(req, tx, row);
        if (row.payment_choice === null) {
          await orderLive(tx, row, order);
          if (order.status !== "verified") fail(409, "identity_required", "Complete BankID TEST identification before choosing a demo outcome.");
          proofOrderId = order.id;
        }
      }
      if (row.payment_choice === null) {
        await pending(tx, row);
        if (!payments.available) fail(503, "swish_unavailable", "Swish test checkout is temporarily unavailable.");
        await tx.query(`UPDATE demo_bookings SET payment_choice=$2,payment_started_at=clock_timestamp(),next_reconcile_at=clock_timestamp(),
          payment_identity_used_at=CASE WHEN $3::uuid IS NULL THEN NULL ELSE clock_timestamp() END,payment_identity_order_id=$3 WHERE id=$1`, [row.id, input.scenario, proofOrderId]);
        row.payment_choice = input.scenario;
      }
    });
    await payments.expireHolds(resolved.row.listing_id);
    await payments.reconcile(resolved.row.id);
    res.json((await capability(req, input)).challenge);
  }));
  const errors: ErrorRequestHandler = (error, _req, res, next) => {
    if (error instanceof ChallengeError || error instanceof BankidTestError) { res.status(error.status).json({ error: { code: error.code, message: error.message } }); return; }
    if (error instanceof SyntaxError || error?.type === "entity.too.large") { res.status(400).json({ error: { code: "invalid_request", message: "Invalid request body." } }); return; }
    next(error);
  };
  router.use(errors);
  return router;
}
