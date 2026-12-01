import { randomBytes, randomUUID } from "node:crypto";
import { Router, json } from "express";
import type { ErrorRequestHandler, Request, RequestHandler, Response } from "express";
import type pg from "pg";
import { z } from "zod";
import {
  bookingCreateSchema, bookingReplacementSchema, calculateBookingPricing, conversationCreateSchema, conversationReadSchema, loginSchema, messageCreateSchema,
  BOOKING_MAX_TOTAL_SEK, type Booking, type Conversation, type DemoUser, type Message, type Notification,
} from "@demo/contracts";
import { activeSession, hashToken, sessionCookie, sessionToken, SESSION_SECONDS, verifyPassword } from "./auth.ts";
import { BookingPayments, BOOKING_HOLD_MINUTES, creditBookingOwner, declineFundedRequest, markRequestFunded, notifyBooking, originalRefundOre, bookingRefundDescription, returnBookingFunds, swishJson, type FundingRow } from "./bookingPayments.ts";
import { lockWallet, postWalletEntry, WalletError } from "./wallet.ts";
import { createBookingPaymentChallengeRouter } from "./bookingPaymentChallenges.ts";
import { listingWindowBlocked } from "./listingAvailability.ts";
import type { BankidTestGate } from "./bankidTest.ts";

export class MarketplaceError extends Error {
  status: number;
  code: string;
  constructor(status: number, code: string, message: string) { super(message); this.status = status; this.code = code; }
}
const fail = (status: number, code: string, message: string): never => { throw new MarketplaceError(status, code, message); };
const uuid = (value: unknown): string => {
  const parsed = z.string().uuid().safeParse(value);
  return parsed.success ? parsed.data.toLowerCase() : fail(400, "invalid_id", "A valid UUID is required.");
};
const parse = <T>(schema: z.ZodType<T>, value: unknown): T => {
  const parsed = schema.safeParse(value);
  return parsed.success ? parsed.data : fail(400, "invalid_request", "Invalid request body.");
};
const DAY = 86_400_000;
export function calendarBounds(now = new Date()) {
  const today = now.toISOString().slice(0, 10);
  return { today, maxDate: new Date(Date.parse(today) + 365 * DAY).toISOString().slice(0, 10) };
}
export function bookingDays(startDate: string, endDate: string, now = new Date()): number {
  const { today, maxDate } = calendarBounds(now);
  const days = (Date.parse(endDate) - Date.parse(startDate)) / DAY + 1;
  if (!Number.isInteger(days) || days < 1 || days > 30 || startDate < today || endDate > maxDate) {
    fail(400, "invalid_dates", "Choose 1–30 inclusive days from today through the next 365 days.");
  }
  return days;
}
async function transaction<T>(pool: pg.Pool, action: (client: pg.PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try { await client.query("BEGIN"); const result = await action(client); await client.query("COMMIT"); return result; }
  catch (err) { await client.query("ROLLBACK").catch(() => undefined); throw err; }
  finally { client.release(); }
}
const publicUser = (alias: string) => `json_build_object('id',${alias}.id,'name',${alias}.name)`;
const bookingSelect = `SELECT jsonb_build_object(
 'id',b.id,'replacesBookingId',b.replaces_booking_id,'replacementBookingId',(SELECT child.id FROM demo_bookings child WHERE child.replaces_booking_id=b.id),'listingId',b.listing_id,'listingTitle',l.title,'renter',${publicUser("r")},'owner',${publicUser("o")},
 'startDate',b.start_date::text,'endDate',b.end_date::text,'days',b.days,'dailyPriceSek',b.daily_price_sek,
 'paymentFlow',b.payment_flow,'paymentChoice',b.payment_choice,'totalPriceSek',b.total_price_sek,'status',b.status,'paymentStatus',b.payment_status,'createdAt',b.created_at,'note',b.note,
 'environment',b.payment_environment,'approvedAt',b.approved_at,'holdExpiresAt',b.hold_expires_at,'payment',${swishJson("p")},
 'pricing',json_build_object('policyVersion',b.pricing_policy,'rentalSubtotalOre',b.total_price_sek*100,
   'renterBookingFeeOre',0,'ownerServiceFeeOre',b.owner_service_fee_ore,
   'ownerNetOre',b.total_price_sek*100-b.owner_service_fee_ore,'totalChargeOre',b.total_price_sek*100),
 'totalOre',b.total_price_sek*100,'walletAppliedOre',b.wallet_applied_ore,'swishAmountOre',b.swish_amount_ore,
 'walletReturnedOre',b.wallet_returned_ore,'ownerCredited',b.owner_credited_at IS NOT NULL,
 'financialPolicyVersion',b.financial_policy_version,'refundPreference',b.refund_preference,
 'originalRefundOre',b.original_refund_ore,'refundStatus',CASE WHEN b.original_refund_ore>0 THEN 'simulated' ELSE 'not_needed' END,
 'ownerEarningsStatus',CASE WHEN b.owner_credited_at IS NOT NULL THEN 'available'
   WHEN b.status='confirmed' AND b.payment_status='paid' THEN 'pending' ELSE 'not_started' END,
 'fundingSource',CASE WHEN b.payment_environment IS NULL THEN NULL WHEN b.swish_amount_ore=0 THEN 'wallet'
   WHEN b.wallet_applied_ore=0 THEN 'swish' ELSE 'mixed' END) ||
   CASE WHEN b.payment_identity='bankid-test' THEN jsonb_build_object('paymentIdentity','bankid-test') ELSE '{}'::jsonb END AS data
 FROM demo_bookings b JOIN listings l ON l.id=b.listing_id JOIN demo_users r ON r.id=b.renter_id JOIN demo_users o ON o.id=b.owner_id
 LEFT JOIN swish_transactions p ON p.id=b.payment_request_id`;
const messageSelect = `SELECT json_build_object('id',m.id,'conversationId',m.conversation_id,'sender',${publicUser("u")},
 'body',m.body,'createdAt',m.created_at,
 'readAt',(SELECT read_at FROM demo_conversation_reads cr WHERE cr.conversation_id=m.conversation_id
   AND cr.user_id<>m.sender_id AND cr.last_read_message_number>=m.message_number LIMIT 1)) AS data
 FROM demo_messages m JOIN demo_users u ON u.id=m.sender_id`;
const conversationSelect = `SELECT json_build_object('id',c.id,'listingId',c.listing_id,'listingTitle',l.title,
 'otherUser',CASE WHEN c.renter_id=$1 THEN ${publicUser("o")} ELSE ${publicUser("r")} END,'updatedAt',c.updated_at,
 'lastMessage',COALESCE(latest.body,''),'lastMessageAt',latest.created_at,
 'lastMessageSender',CASE WHEN sender.id IS NULL THEN NULL ELSE ${publicUser("sender")} END,
 'unreadCount',(SELECT count(*)::int FROM demo_messages unread WHERE unread.conversation_id=c.id AND unread.sender_id<>$1
   AND unread.message_number>COALESCE(cr.last_read_message_number,0))) AS data
 FROM demo_conversations c JOIN listings l ON l.id=c.listing_id JOIN demo_users r ON r.id=c.renter_id JOIN demo_users o ON o.id=c.owner_id
 LEFT JOIN demo_conversation_reads cr ON cr.conversation_id=c.id AND cr.user_id=$1
 LEFT JOIN LATERAL (SELECT body,created_at,sender_id FROM demo_messages WHERE conversation_id=c.id ORDER BY message_number DESC LIMIT 1) latest ON true
 LEFT JOIN demo_users sender ON sender.id=latest.sender_id`;

export type MarketplaceOptions = { pool: pg.Pool; corsOrigins?: string[]; secureCookies?: boolean; payments?: BookingPayments; bankid?: BankidTestGate };
export function createMarketplaceRouter(opts: MarketplaceOptions) {
  const { pool } = opts;
  const payments = opts.payments ?? new BookingPayments(pool);
  const router = Router();
  const secure = opts.secureCookies ?? process.env.NODE_ENV === "production";
  const wrap = (fn: RequestHandler): RequestHandler => (req, res, next) => { Promise.resolve(fn(req, res, next)).catch(next); };
  router.use(createBookingPaymentChallengeRouter({ pool, payments, corsOrigins: opts.corsOrigins, bankid: opts.bankid }));
  // Only these routes are subject to session/origin/body middleware; Swish stays untouched.
  router.use((req, res, next) => {
    if (!/^\/(auth|bookings|conversations|notifications)(\/|$)/.test(req.path) && !/^\/listings\/[^/]+\/availability\/?$/.test(req.path)) return next("router");
    res.setHeader("Cache-Control", "no-store");
    if (!["GET", "HEAD", "OPTIONS"].includes(req.method) && req.headers.origin && !(opts.corsOrigins ?? []).includes(req.headers.origin)) {
      return next(new MarketplaceError(403, "origin_forbidden", "Request origin is not allowed."));
    }
    next();
  });
  router.use(json({ limit: "12kb", strict: true }));
  const userFor = async (req: Request): Promise<DemoUser | null> => {
    return activeSession(pool, req.headers.cookie);
  };
  const authenticate = async (req: Request): Promise<DemoUser> => (await userFor(req)) ?? fail(401, "unauthorized", "Sign in to continue.");
  const expectedUser = (req: Request, userId: string, required = false) => {
    const header = req.headers["x-demo-expected-user"];
    if (header === undefined && !required) return;
    const parsed = z.string().uuid().safeParse(header);
    if (!parsed.success) fail(400, "invalid_request", "A valid expected account is required.");
    if (parsed.data!.toLowerCase() !== userId) fail(409, "account_changed", "Your signed-in account changed. Reload before continuing.");
  };
  const emptyBody = (req: Request) => parse(z.object({}).strict(), req.body);

  // Bounded, process-local limiter; persistent authentication and sessions remain in Postgres.
  const attempts = new Map<string, { count: number; until: number }>();
  let globalAttempts = { count: 0, until: 0 };
  router.post("/auth/login", wrap(async (req, res) => {
    const now = Date.now();
    for (const [key, entry] of attempts) if (entry.until <= now) attempts.delete(key);
    if (globalAttempts.until <= now) globalAttempts = { count: 0, until: now + 60_000 };
    const key = req.ip ?? "unknown";
    const entry = attempts.get(key) ?? { count: 0, until: now + 60_000 };
    if (++globalAttempts.count > 60 || ++entry.count > 15) {
      res.setHeader("Retry-After", "60"); fail(429, "rate_limited", "Too many sign-in attempts. Try again shortly.");
    }
    attempts.set(key, entry);
    const input = parse(loginSchema, req.body);
    const result = await pool.query<DemoUser & { password_hash: string }>("SELECT id,name,email,password_hash FROM demo_users WHERE email=$1 AND deleted_at IS NULL", [input.email]);
    const found = result.rows[0];
    const valid = await verifyPassword(input.password, found?.password_hash);
    const row = found && valid ? found : fail(401, "invalid_credentials", "Email or password is incorrect.");
    const token = randomBytes(32).toString("hex");
    await transaction(pool, async (client) => {
      const live = await client.query("SELECT id FROM demo_users WHERE id=$1 AND deleted_at IS NULL FOR SHARE", [row.id]);
      if (!live.rowCount) fail(401, "invalid_credentials", "Email or password is incorrect.");
      await client.query("DELETE FROM demo_sessions WHERE expires_at<=now()");
      const previous = sessionToken(req.headers.cookie);
      if (previous) await client.query("DELETE FROM demo_sessions WHERE token_hash=$1", [hashToken(previous)]);
      await client.query("INSERT INTO demo_sessions(token_hash,user_id,expires_at) VALUES ($1,$2,now()+$3*interval '1 second')", [hashToken(token), row.id, SESSION_SECONDS]);
    });
    res.setHeader("Set-Cookie", sessionCookie(token, secure));
    res.json({ user: { id: row.id, name: row.name, email: row.email } });
  }));
  router.get("/auth/session", wrap(async (req, res) => { res.json({ user: await userFor(req) }); }));
  router.post("/auth/logout", wrap(async (req, res) => {
    emptyBody(req);
    const token = sessionToken(req.headers.cookie);
    if (token) await pool.query("DELETE FROM demo_sessions WHERE token_hash=$1", [hashToken(token)]);
    res.setHeader("Set-Cookie", sessionCookie("", secure, 0)); res.json({ ok: true });
  }));

  const listingFor = async (id: string, client: pg.Pool | pg.PoolClient = pool, lock = false) => {
    const result = await client.query<{ id: string; owner_id: string; name: string; daily_price_sek: number; availableFrom: string | null; availableUntil: string | null }>(
      `SELECT l.id,l.owner_id,u.name,l.daily_price_sek,l.available_from::text AS "availableFrom",l.available_until::text AS "availableUntil" FROM listings l JOIN demo_users u ON u.id=l.owner_id WHERE l.id=$1 AND l.removed_at IS NULL AND u.deleted_at IS NULL${lock ? " FOR NO KEY UPDATE OF l" : ""}`, [id]);
    return result.rows[0] ?? fail(404, "not_found", "Listing not found.");
  };
  const bookingFor = async (id: string, client: pg.Pool | pg.PoolClient = pool) => {
    const result = await client.query<{ data: Booking }>(`${bookingSelect} WHERE b.id=$1`, [id]);
    return result.rows[0]!.data;
  };
  const memberBooking = async (id: string, userId: string) => {
    const result = await pool.query<{ renter_id: string; owner_id: string; listing_id: string }>("SELECT renter_id,owner_id,listing_id FROM demo_bookings WHERE id=$1", [id]);
    const row = result.rows[0] ?? fail(404, "not_found", "Booking not found.");
    if (row.renter_id !== userId && row.owner_id !== userId) fail(403, "forbidden", "This booking is not yours.");
    return row;
  };
  router.get("/listings/:id/availability", wrap(async (req, res) => {
    const id = uuid(req.params.id); const listing = await listingFor(id);
    await payments.expireHolds(id);
    const blocked = await pool.query<{ startDate: string; endDate: string }>(`SELECT start_date::text AS "startDate",end_date::text AS "endDate"
      FROM demo_bookings WHERE listing_id=$1 AND status='confirmed' AND end_date>=CURRENT_DATE ORDER BY start_date`, [id]);
    const bounds = calendarBounds();
    const ranges = [...blocked.rows, ...listingWindowBlocked(listing, bounds.today, bounds.maxDate)].sort((a, b) => a.startDate.localeCompare(b.startDate));
    const viewer = await userFor(req);
    res.json({ ...(viewer ? { bankidTestAvailable: Boolean(payments.available && opts.bankid?.expectedDigest(viewer.id)) } : {}), listingId: id, owner: { id: listing.owner_id, name: listing.name }, availableFrom: listing.availableFrom, availableUntil: listing.availableUntil,
      blocked: ranges, ...bounds, dailyPriceSek: listing.daily_price_sek,
      checkoutAvailable: payments.available, checkoutMaxTotalSek: BOOKING_MAX_TOTAL_SEK });
  }));
  router.get("/bookings", wrap(async (req, res) => {
    const user = await authenticate(req);
    const result = await pool.query<{ data: Booking }>(`${bookingSelect} WHERE b.renter_id=$1 OR b.owner_id=$1 ORDER BY b.created_at DESC,b.id`, [user.id]);
    res.json({ items: result.rows.map((row) => row.data) });
  }));
  router.get("/bookings/:id", wrap(async (req, res) => {
    const user = await authenticate(req); const id = uuid(req.params.id);
    const row = await memberBooking(id, user.id);
    await payments.expireHolds(row.listing_id);
    await payments.reconcile(id);
    res.json(await bookingFor(id));
  }));
  router.post("/bookings", wrap(async (req, res) => {
    const user = await authenticate(req);
    const input = parse(bookingCreateSchema, req.body);
    expectedUser(req, user.id, input.paymentFlow === "qr");
    input.listingId = uuid(input.listingId); input.requestId = uuid(input.requestId);
    const paymentScenario = input.paymentScenario ?? "success";
    const note = input.note?.trim() || null;
    const booking = await transaction(pool, async (client) => {
      // Listing -> renter idempotency -> wallet. Never wait on a listing while
      // holding a wallet/user lock that a competing approval may need.
      const listing = await listingFor(input.listingId, client, true);
      await client.query("SELECT id FROM demo_users WHERE id=$1 FOR NO KEY UPDATE", [user.id]);
      const currentUser = (await activeSession(client, req.headers.cookie)) ?? fail(401, "unauthorized", "Sign in to continue.");
      if (currentUser.id !== user.id) fail(409, "account_changed", "Your signed-in account changed. Reload before continuing.");
      expectedUser(req, currentUser.id, input.paymentFlow === "qr");
      const prior = await client.query<{ id: string; listing_id: string; startDate: string; endDate: string; use_balance: boolean; wallet_applied_ore: number; payment_flow: string; payment_identity: string; payment_scenario: string; financial_policy_version: string; refund_preference: string; note: string | null; replaces_booking_id: string | null; total_price_sek: number }>(
        `SELECT id,listing_id,start_date::text AS "startDate",end_date::text AS "endDate",use_balance,wallet_applied_ore,payment_flow,payment_identity,payment_scenario,financial_policy_version,refund_preference,note,replaces_booking_id,total_price_sek
         FROM demo_bookings WHERE renter_id=$1 AND request_id=$2`, [user.id, input.requestId]);
      const existing = prior.rows[0];
      if (existing) {
        if (existing.replaces_booking_id !== null || existing.listing_id !== input.listingId || existing.startDate !== input.startDate || existing.endDate !== input.endDate
          || existing.use_balance !== input.useBalance || existing.wallet_applied_ore !== (input.expectedWalletAppliedOre ?? 0)
          || existing.payment_flow !== (input.paymentFlow ?? "direct") || existing.payment_identity !== (input.paymentIdentity ?? "none") || existing.payment_scenario !== paymentScenario || existing.note !== note
          || (input.expectedTotalOre !== undefined && existing.total_price_sek * 100 !== input.expectedTotalOre)
          || existing.refund_preference !== (input.refundPreference ?? (existing.financial_policy_version === "legacy-v1" ? "wallet" : "original")))
          fail(409, "idempotency_conflict", "Request ID was already used with different details.");
        return bookingFor(existing.id, client);
      }
      const identityDigest = input.paymentIdentity ? opts.bankid?.expectedDigest(user.id) : undefined;
      if (input.paymentIdentity && !identityDigest) fail(503, "bankid_unavailable", "BankID TEST is unavailable or this demo renter is not linked to an issued test identity.");
      const days = bookingDays(input.startDate, input.endDate);
      if (listing.availableFrom != null && (input.startDate < listing.availableFrom || input.endDate > listing.availableUntil!))
        fail(409, "dates_unavailable", "Those dates are outside the owner's availability window.");
      if (listing.owner_id === user.id) fail(403, "own_listing", "You cannot book your own listing.");
      const total = days * listing.daily_price_sek;
      const pricing = calculateBookingPricing(total * 100);
      if (input.expectedTotalOre !== undefined && total * 100 !== input.expectedTotalOre)
        fail(409, "price_quote_changed", "The current price changed. Review the new total before requesting this rental.");
      if (!Number.isSafeInteger(total) || total > BOOKING_MAX_TOTAL_SEK) fail(400, "amount_not_supported", "This total exceeds the supported numeric storage range. No payment was started; the price is never reduced.");
      const overlap = await client.query(`SELECT id FROM demo_bookings WHERE listing_id=$1 AND status='confirmed'
        AND start_date<=$3::date AND end_date>=$2::date LIMIT 1`, [input.listingId, input.startDate, input.endDate]);
      if (overlap.rowCount) fail(409, "dates_unavailable", "Those dates are no longer available.");
      const applied = input.useBalance ? Math.min((await lockWallet(client, user.id)).balanceOre, total * 100) : 0;
      if (input.useBalance && applied !== input.expectedWalletAppliedOre) fail(409, "wallet_quote_changed", "Your available balance changed. Review the updated wallet contribution and Swish amount before trying again.");
      if ((await activeSession(client, req.headers.cookie))?.id !== user.id) fail(401, "unauthorized", "Sign in to continue.");
      expectedUser(req, user.id, input.paymentFlow === "qr");
      const swishAmount = total * 100 - applied;
      if (!swishAmount && paymentScenario === "error") fail(400, "payment_scenario_requires_swish", "The unsuccessful MSS scenario requires a Swish payment. Choose success for a wallet-only request. No funds were reserved.");
      if (swishAmount > 0 && !payments.available) fail(503, "swish_unavailable", "Swish test checkout is temporarily unavailable. No funds were reserved.");
      const id = randomUUID();
      await client.query(`INSERT INTO demo_bookings(id,request_id,listing_id,renter_id,owner_id,start_date,end_date,days,daily_price_sek,total_price_sek,
        status,payment_status,payment_environment,use_balance,wallet_applied_ore,swish_amount_ore,payment_request_id,hold_expires_at,pricing_policy,owner_service_fee_ore,payment_scenario,financial_policy_version,refund_preference,note,payment_flow,payment_identity,payment_identity_expected_digest)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'pending_payment','pending','mss',$11,$12,$13,$14,clock_timestamp()+$15*interval '1 minute',$16,$17,$18,'original-source-v1',$19,$20,$21,$22,$23)`,
        [id, input.requestId, input.listingId, user.id, listing.owner_id, input.startDate, input.endDate, days, listing.daily_price_sek, total,
          input.useBalance, applied, swishAmount, swishAmount ? randomUUID() : null, BOOKING_HOLD_MINUTES, pricing.policyVersion, pricing.ownerServiceFeeOre, paymentScenario, input.refundPreference ?? "original", note, input.paymentFlow ?? "direct", input.paymentIdentity ?? "none", identityDigest ?? null]);
      if (applied) await postWalletEntry(client, { userId: user.id, amountOre: -applied, operationKey: `booking:${id}:reserve`, kind: "booking_reserve", bookingId: id });
      if (!swishAmount) await markRequestFunded(client, { id, renter_id: user.id, owner_id: listing.owner_id, total_price_sek: total,
        wallet_applied_ore: applied, swish_amount_ore: 0, status: "pending_payment", payment_request_id: null, payment_scenario: paymentScenario,
        pricing_policy: pricing.policyVersion, owner_service_fee_ore: pricing.ownerServiceFeeOre,
        financial_policy_version: "original-source-v1", refund_preference: input.refundPreference ?? "original" });
      return bookingFor(id, client);
    });
    // Never keep the DB transaction open while calling Swish. A disconnected browser
    // does not roll back the durable request; retry uses the same request ID.
    // Rejected dates must not trigger expiry refunds/notifications either.
    await payments.expireHolds(input.listingId);
    await payments.reconcile(booking.id);
    res.json(await bookingFor(booking.id));
  }));
  router.post("/bookings/:id/replace", wrap(async (req, res) => {
    const user = await authenticate(req); const oldId = uuid(req.params.id);
    expectedUser(req, user.id, true);
    const replacement = parse(bookingReplacementSchema, req.body); const input = replacement.request;
    if (!Number.isSafeInteger(replacement.expectedTotalOre)) fail(400, "invalid_request", "Invalid quoted total.");
    input.listingId = uuid(input.listingId); input.requestId = uuid(input.requestId);
    const member = await memberBooking(oldId, user.id);
    if (member.renter_id !== user.id) fail(403, "renter_only", "Only the renter can replace a request.");
    const paymentScenario = input.paymentScenario ?? "success"; const note = input.note?.trim() || null;
    const refundPreference = input.refundPreference ?? "original";
    const booking = await transaction(pool, async (client) => {
      // Listing -> renter -> original booking -> wallet, also shared with approval.
      // Do not filter removed listings here: an identical retry still returns its child.
      const listing = (await client.query<{ id: string; owner_id: string; daily_price_sek: number; removed_at: Date | null; deleted_at: Date | null; availableFrom: string | null; availableUntil: string | null }>(
        `SELECT l.id,l.owner_id,l.daily_price_sek,l.removed_at,u.deleted_at,l.available_from::text AS "availableFrom",l.available_until::text AS "availableUntil"
         FROM listings l JOIN demo_users u ON u.id=l.owner_id WHERE l.id=$1 FOR NO KEY UPDATE OF l`, [member.listing_id])).rows[0]!;
      await client.query("SELECT id FROM demo_users WHERE id=$1 FOR NO KEY UPDATE", [user.id]);
      if ((await activeSession(client, req.headers.cookie))?.id !== user.id) fail(401, "unauthorized", "Sign in to continue.");
      expectedUser(req, user.id, true);
      const existing = (await client.query<{ id: string; listing_id: string; startDate: string; endDate: string; use_balance: boolean; wallet_applied_ore: number; payment_flow: string; payment_identity: string; payment_scenario: string; refund_preference: string; note: string | null; total_price_sek: number; replaces_booking_id: string | null }>(
        `SELECT id,listing_id,start_date::text AS "startDate",end_date::text AS "endDate",use_balance,wallet_applied_ore,payment_flow,payment_identity,payment_scenario,refund_preference,note,total_price_sek,replaces_booking_id
         FROM demo_bookings WHERE renter_id=$1 AND request_id=$2`, [user.id, input.requestId])).rows[0];
      if (existing) {
        if (existing.replaces_booking_id !== oldId || existing.listing_id !== input.listingId || existing.startDate !== input.startDate || existing.endDate !== input.endDate
          || existing.use_balance !== input.useBalance || existing.wallet_applied_ore !== (input.expectedWalletAppliedOre ?? 0)
          || existing.payment_flow !== (input.paymentFlow ?? "direct") || existing.payment_identity !== (input.paymentIdentity ?? "none") || existing.payment_scenario !== paymentScenario || existing.refund_preference !== refundPreference || existing.note !== note
          || existing.total_price_sek * 100 !== replacement.expectedTotalOre)
          fail(409, "idempotency_conflict", "Request ID was already used with different details.");
        return bookingFor(existing.id, client);
      }
      const identityDigest = input.paymentIdentity ? opts.bankid?.expectedDigest(user.id) : undefined;
      if (input.paymentIdentity && !identityDigest) fail(503, "bankid_unavailable", "BankID TEST is unavailable or this demo renter is not linked to an issued test identity.");
      const row = (await client.query<FundingRow & { payment_status: string }>("SELECT * FROM demo_bookings WHERE id=$1 FOR UPDATE", [oldId])).rows[0]!;
      if (row.status !== "pending_approval" || row.payment_status !== "paid") fail(409, "request_not_editable", "Only a fully funded pending request can be replaced.");
      const live = async () => {
        if (!(await client.query("SELECT hold_expires_at>clock_timestamp() AS active FROM demo_bookings WHERE id=$1", [oldId])).rows[0]?.active)
          fail(409, "request_expired", "This request's approval deadline has passed.");
      };
      await live();
      if (input.listingId !== member.listing_id) fail(400, "invalid_request", "A replacement must use the same listing.");
      if (listing.removed_at || listing.deleted_at) fail(404, "not_found", "Listing not found.");
      if (listing.owner_id === user.id) fail(403, "own_listing", "You cannot book your own listing.");
      const days = bookingDays(input.startDate, input.endDate);
      if (listing.availableFrom != null && (input.startDate < listing.availableFrom || input.endDate > listing.availableUntil!))
        fail(409, "dates_unavailable", "Those dates are outside the owner's availability window.");
      const total = days * listing.daily_price_sek; const pricing = calculateBookingPricing(total * 100);
      if (total * 100 !== replacement.expectedTotalOre) fail(409, "price_quote_changed", "The current price changed. Review the new total before replacing your request.");
      if (!Number.isSafeInteger(total) || total > BOOKING_MAX_TOTAL_SEK) fail(400, "amount_not_supported", "This total exceeds the supported numeric storage range. No payment was started; the price is never reduced.");
      if ((await client.query(`SELECT id FROM demo_bookings WHERE listing_id=$1 AND status='confirmed'
        AND start_date<=$3::date AND end_date>=$2::date LIMIT 1`, [input.listingId, input.startDate, input.endDate])).rowCount)
        fail(409, "dates_unavailable", "Those dates are no longer available.");
      const projected = (await lockWallet(client, user.id)).balanceOre + row.total_price_sek * 100 - originalRefundOre(row, true);
      await live(); // Wallet contention may have crossed the original approval deadline.
      const applied = input.useBalance ? Math.min(projected, total * 100) : 0;
      if (applied !== (input.expectedWalletAppliedOre ?? 0)) fail(409, "wallet_quote_changed", "Your available balance changed. Review the new wallet contribution before replacing your request.");
      if ((await activeSession(client, req.headers.cookie))?.id !== user.id) fail(401, "unauthorized", "Sign in to continue.");
      expectedUser(req, user.id, input.paymentFlow === "qr");
      const swishAmount = total * 100 - applied;
      if (!swishAmount && paymentScenario === "error") fail(400, "payment_scenario_requires_swish", "The unsuccessful MSS scenario requires a Swish payment. No funds were reserved.");
      if (swishAmount > 0 && !payments.available) fail(503, "swish_unavailable", "Swish test checkout is temporarily unavailable. No funds were reserved.");
      // All validation precedes either refund or debit. Historical terms stay untouched.
      const returned = await returnBookingFunds(client, row, true);
      await client.query("UPDATE demo_bookings SET status='cancelled',payment_status=$2,wallet_returned_ore=$3 WHERE id=$1",
        [oldId, originalRefundOre(row, true) ? "refunded" : "credited", returned]);
      const id = randomUUID();
      await client.query(`INSERT INTO demo_bookings(id,request_id,listing_id,renter_id,owner_id,start_date,end_date,days,daily_price_sek,total_price_sek,
        status,payment_status,payment_environment,use_balance,wallet_applied_ore,swish_amount_ore,payment_request_id,hold_expires_at,pricing_policy,owner_service_fee_ore,payment_scenario,financial_policy_version,refund_preference,note,replaces_booking_id,payment_flow,payment_identity,payment_identity_expected_digest)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'pending_payment','pending','mss',$11,$12,$13,$14,clock_timestamp()+$15*interval '1 minute',$16,$17,$18,'original-source-v1',$19,$20,$21,$22,$23,$24)`,
        [id, input.requestId, input.listingId, user.id, listing.owner_id, input.startDate, input.endDate, days, listing.daily_price_sek, total,
          input.useBalance, applied, swishAmount, swishAmount ? randomUUID() : null, BOOKING_HOLD_MINUTES, pricing.policyVersion, pricing.ownerServiceFeeOre, paymentScenario, refundPreference, note, oldId, input.paymentFlow ?? "direct", input.paymentIdentity ?? "none", identityDigest ?? null]);
      if (applied) await postWalletEntry(client, { userId: user.id, amountOre: -applied, operationKey: `booking:${id}:reserve`, kind: "booking_reserve", bookingId: id });
      if (!swishAmount) await markRequestFunded(client, { id, renter_id: user.id, owner_id: listing.owner_id, total_price_sek: total,
        wallet_applied_ore: applied, swish_amount_ore: 0, status: "pending_payment", payment_request_id: null, payment_scenario: paymentScenario,
        pricing_policy: pricing.policyVersion, owner_service_fee_ore: pricing.ownerServiceFeeOre, financial_policy_version: "original-source-v1", refund_preference: refundPreference });
      await notifyBooking(client, row.renter_id, oldId, "request_declined", "Rental request replaced · funds returned", bookingRefundDescription(row));
      return bookingFor(id, client);
    });
    // The committed request is the durable payment outbox; never hold DB locks over MSS.
    await payments.reconcile(booking.id);
    res.json(await bookingFor(booking.id));
  }));
  const decide = (decision: "approve" | "decline" | "cancel", cancelPaymentOnly = false): RequestHandler => wrap(async (req, res) => {
    const user = await authenticate(req); const id = uuid(req.params.id); emptyBody(req);
    expectedUser(req, user.id, cancelPaymentOnly);
    const member = await memberBooking(id, user.id);
    if (cancelPaymentOnly && member.renter_id !== user.id) fail(403, "renter_only", "Only the renter can close this unpaid checkout.");
    if (decision !== "cancel" && member.owner_id !== user.id) fail(403, "owner_only", "Only the listing owner can approve or decline a request.");
    // A strict checkout-close request must never sweep/refund this or another funded request.
    if (!cancelPaymentOnly) await payments.expireHolds(member.listing_id);
    const booking = await transaction(pool, async (client) => {
      // Serialize listing decisions/checkout without blocking booking FK KEY SHARE
      // rechecks while expiry holds the booking (and possibly its wallet) lock.
      await client.query("SELECT id FROM listings WHERE id=$1 FOR NO KEY UPDATE", [member.listing_id]);
      const currentUser = (await activeSession(client, req.headers.cookie, true)) ?? fail(401, "unauthorized", "Sign in to continue.");
      if (currentUser.id !== user.id) fail(409, "account_changed", "Your signed-in account changed. Reload before continuing.");
      expectedUser(req, currentUser.id, cancelPaymentOnly);
      type DecisionRow = FundingRow & { payment_status: string; payment_started_at: Date | null; payment_environment: string | null };
      // Lock the complete affected booking set BEFORE touching any wallet. Expiry
      // may hold one booking and wait for its wallet; interleaving refunds/locks
      // would deadlock. Listing serialization prevents new funded competitors.
      const affected = decision === "approve" ? (await client.query<DecisionRow>(`SELECT * FROM demo_bookings
        WHERE id=$1 OR (listing_id=$2 AND status='pending_approval' AND
          start_date<=(SELECT end_date FROM demo_bookings WHERE id=$1) AND
          end_date>=(SELECT start_date FROM demo_bookings WHERE id=$1)) ORDER BY id FOR UPDATE`, [id, member.listing_id])).rows : [];
      const row = decision === "approve" ? affected.find((candidate) => candidate.id === id)!
        : (await client.query<DecisionRow>("SELECT * FROM demo_bookings WHERE id=$1 FOR UPDATE", [id])).rows[0]!;
      const target = decision === "approve" ? "confirmed" : decision === "decline" ? "declined" : "cancelled";
      if (decision === "approve" && (await client.query("SELECT id FROM demo_bookings WHERE replaces_booking_id=$1", [id])).rowCount)
        fail(409, "request_replaced", "This request was replaced. Reload to review the new request before approving it.");
      if (cancelPaymentOnly && (await activeSession(client, req.headers.cookie))?.id !== user.id) fail(401, "unauthorized", "Sign in to continue.");
      if (row.status === target) return bookingFor(id, client);
      if (cancelPaymentOnly) {
        if (row.payment_status === "paid" || row.status === "pending_approval" || row.status === "confirmed")
          fail(409, "payment_completed", "Payment has completed. Reload this rental request; closing checkout cannot refund it.");
        if (row.status !== "pending_payment" || row.payment_started_at || row.payment_choice != null || row.payment_status === "unknown")
          fail(409, "cancellation_unavailable", "This payment has started or its outcome is unresolved. Keep checkout open and refresh its status.");
      }
      if (decision === "approve") {
        if (row.status !== "pending_approval" || row.payment_status !== "paid") fail(409, "not_funded", "Only a fully funded request can be approved.");
        // The bounded expiry sweep may not have reached this particular request.
        const deadline = await client.query("SELECT hold_expires_at>clock_timestamp() AS active FROM demo_bookings WHERE id=$1", [id]);
        if (!deadline.rows[0]?.active) fail(409, "request_expired", "This request's approval deadline has passed.");
        const conflict = await client.query(`SELECT 1 FROM demo_bookings confirmed JOIN demo_bookings request
          ON confirmed.listing_id=request.listing_id AND confirmed.start_date<=request.end_date AND confirmed.end_date>=request.start_date
          WHERE request.id=$1 AND confirmed.status='confirmed' LIMIT 1`, [id]);
        if (conflict.rowCount) fail(409, "dates_unavailable", "Those dates are already confirmed for another booking.");
        const legacy = row.financial_policy_version === "legacy-v1";
        const losers = affected.filter((candidate) => candidate.id !== id && candidate.status === "pending_approval" && candidate.payment_status === "paid");
        // Cross-listing approvals can refund the same renters in opposite booking
        // order. Prelock their DISTINCT wallets by UUID, including a legacy owner.
        const walletUsers = new Set(losers.map((loser) => loser.renter_id));
        if (legacy) walletUsers.add(row.owner_id);
        for (const userId of [...walletUsers].sort()) await lockWallet(client, userId);
        // A wallet wait must not extend the immutable approval deadline.
        const stillLive = await client.query("SELECT hold_expires_at>clock_timestamp() AS active FROM demo_bookings WHERE id=$1", [id]);
        if (!stillLive.rows[0]?.active) fail(409, "request_expired", "This request's approval deadline has passed.");
        if (legacy) await creditBookingOwner(client, row);
        for (const loser of losers) await declineFundedRequest(client, loser, true);
        await client.query(`UPDATE demo_bookings SET status='confirmed',approved_at=clock_timestamp(),
          owner_credited_at=CASE WHEN $2 THEN clock_timestamp() ELSE NULL END WHERE id=$1`, [id, legacy]);
        await notifyBooking(client, row.renter_id, id, "request_approved", "Rental request approved",
          "The owner approved your paid request. Your booking is confirmed. No real money moves in this demo.");
        await notifyBooking(client, row.owner_id, id, "booking_confirmed", legacy ? "Booking confirmed · wallet credited" : "Booking confirmed · earnings pending",
          legacy ? "Your legacy rental earnings after the snapshotted owner service fee were credited to your demo wallet. No automatic payout was sent."
            : "Your net demo earnings are pending, not withdrawable wallet credit. Use Complete demo rental after completion to make them available. No real money moves or automatic payout is sent.");
      } else {
        const funded = row.status === "pending_approval" && row.payment_status === "paid";
        const unsent = row.status === "pending_payment" && !row.payment_started_at;
        const legacy = !row.payment_environment && row.payment_status === "not_paid";
        if (decision === "decline" && !funded) fail(409, "not_funded", "Only a fully funded pending request can be declined.");
        if (!funded && !unsent && !legacy && !["payment_failed", "expired", "declined"].includes(row.status)) {
          fail(409, "cancellation_unavailable", "A started payment must be resolved first. Confirmed paid rentals cannot be cancelled in this demo; refunds after owner credit are not implemented.");
        }
        const returned = funded || unsent ? await returnBookingFunds(client, row, funded) : null;
        if (cancelPaymentOnly && (await activeSession(client, req.headers.cookie))?.id !== user.id) fail(401, "unauthorized", "Sign in to continue.");
        await client.query(`UPDATE demo_bookings SET status=$2,payment_status=CASE WHEN $3 THEN $5 ELSE payment_status END,
          wallet_returned_ore=COALESCE($4,wallet_returned_ore) WHERE id=$1`, [id, target, funded, returned, originalRefundOre(row, funded) ? "refunded" : "credited"]);
        if (funded) await notifyBooking(client, row.renter_id, id, "request_declined", decision === "decline" ? "Rental request declined · funds returned" : "Rental request cancelled · funds returned",
          bookingRefundDescription(row));
      }
      return bookingFor(id, client);
    });
    res.json(booking);
  });
  router.post("/bookings/:id/approve", decide("approve"));
  router.post("/bookings/:id/decline", decide("decline"));
  router.post("/bookings/:id/cancel", decide("cancel"));
  router.post("/bookings/:id/cancel-payment", decide("cancel", true));
  router.post("/bookings/:id/complete", wrap(async (req, res) => {
    const user = await authenticate(req); expectedUser(req, user.id);
    const id = uuid(req.params.id); emptyBody(req);
    const member = await memberBooking(id, user.id);
    if (member.owner_id !== user.id) fail(403, "owner_only", "Only the listing owner can complete the demo rental.");
    const booking = await transaction(pool, async (client) => {
      await client.query("SELECT id FROM listings WHERE id=$1 FOR NO KEY UPDATE", [member.listing_id]);
      const currentUser = (await activeSession(client, req.headers.cookie, true)) ?? fail(401, "unauthorized", "Sign in to continue.");
      if (currentUser.id !== user.id) fail(409, "account_changed", "Your signed-in account changed. Reload before continuing.");
      expectedUser(req, currentUser.id);
      const row = (await client.query<FundingRow & { payment_status: string; completed_at: Date | null }>(
        "SELECT * FROM demo_bookings WHERE id=$1 FOR UPDATE", [id])).rows[0]!;
      if (row.financial_policy_version !== "original-source-v1" || row.status !== "confirmed" || row.payment_status !== "paid")
        fail(409, "completion_unavailable", "Only a confirmed paid rental under the new demo release policy can be completed.");
      if (!row.completed_at) {
        await creditBookingOwner(client, row);
        await client.query("UPDATE demo_bookings SET completed_at=clock_timestamp(),owner_credited_at=clock_timestamp() WHERE id=$1", [id]);
      }
      return bookingFor(id, client);
    });
    res.json(booking);
  }));

  router.get("/notifications", wrap(async (req, res) => {
    const user = await authenticate(req);
    const result = await pool.query<Notification>(`SELECT id,booking_id AS "bookingId",kind,title,body,
      created_at AS "createdAt",read_at AS "readAt" FROM demo_notifications WHERE user_id=$1 ORDER BY created_at DESC,id DESC LIMIT 100`, [user.id]);
    res.json({ items: result.rows });
  }));
  router.post("/notifications/:id/read", wrap(async (req, res) => {
    const user = await authenticate(req); const id = uuid(req.params.id); emptyBody(req);
    const result = await transaction(pool, async (client) => {
      if (!(await activeSession(client, req.headers.cookie, true))) fail(401, "unauthorized", "Sign in to continue.");
      return client.query("UPDATE demo_notifications SET read_at=COALESCE(read_at,clock_timestamp()) WHERE id=$1 AND user_id=$2 RETURNING id", [id, user.id]);
    });
    if (!result.rowCount) fail(404, "not_found", "Notification not found.");
    res.json({ ok: true });
  }));
  // Favorites are retired; historical rows remain stored without active routes.

  const member = async (id: string, userId: string, client: pg.Pool | pg.PoolClient = pool) => {
    const result = await client.query<{ renter_id: string; owner_id: string }>("SELECT renter_id,owner_id FROM demo_conversations WHERE id=$1", [id]);
    const row = result.rows[0] ?? fail(404, "not_found", "Conversation not found.");
    if (row.renter_id !== userId && row.owner_id !== userId) fail(403, "forbidden", "You are not a member of this conversation.");
  };
  router.get("/conversations", wrap(async (req, res) => {
    const user = await authenticate(req);
    const result = await pool.query<{ data: Conversation }>(`${conversationSelect} WHERE c.renter_id=$1 OR c.owner_id=$1 ORDER BY c.updated_at DESC,c.id`, [user.id]);
    res.json({ items: result.rows.map((row) => row.data) });
  }));
  router.post("/conversations", wrap(async (req, res) => {
    const user = await authenticate(req); const input = parse(conversationCreateSchema, req.body);
    const created = await transaction(pool, async (client) => {
      const listing = await listingFor(input.listingId, client, true);
      if (!(await activeSession(client, req.headers.cookie, true))) fail(401, "unauthorized", "Sign in to continue.");
      if (listing.owner_id === user.id) fail(403, "own_listing", "You cannot message yourself.");
      return client.query<{ id: string }>(`INSERT INTO demo_conversations(id,listing_id,renter_id,owner_id) VALUES ($1,$2,$3,$4)
        ON CONFLICT(renter_id,listing_id) DO UPDATE SET listing_id=EXCLUDED.listing_id RETURNING id`, [randomUUID(), input.listingId, user.id, listing.owner_id]);
    });
    const result = await pool.query<{ data: Conversation }>(`${conversationSelect} WHERE c.id=$2`, [user.id, created.rows[0]!.id]);
    res.json(result.rows[0]!.data);
  }));
  router.get("/conversations/:id/messages", wrap(async (req, res) => {
    const user = await authenticate(req); const id = uuid(req.params.id); await member(id, user.id);
    const result = await pool.query<{ data: Message }>(`${messageSelect} WHERE m.conversation_id=$1 ORDER BY m.message_number`, [id]);
    res.json({ items: result.rows.map((row) => row.data) });
  }));
  router.post("/conversations/:id/read", wrap(async (req, res) => {
    const user = await authenticate(req); const id = uuid(req.params.id);
    const input = parse(conversationReadSchema, req.body);
    await member(id, user.id);
    // Use the last fetched incoming message, never a server-time watermark: a message
    // arriving after the fetch must remain unread. GREATEST also makes old tabs safe.
    const marked = await transaction(pool, async (client) => {
      if (!(await activeSession(client, req.headers.cookie, true))) fail(401, "unauthorized", "Sign in to continue.");
      return client.query(`INSERT INTO demo_conversation_reads(conversation_id,user_id,last_read_message_number)
      SELECT $1,$2,message_number FROM demo_messages WHERE id=$3 AND conversation_id=$1 AND sender_id<>$2
      ON CONFLICT(conversation_id,user_id) DO UPDATE SET
        last_read_message_number=GREATEST(demo_conversation_reads.last_read_message_number,EXCLUDED.last_read_message_number),
        read_at=CASE WHEN EXCLUDED.last_read_message_number>demo_conversation_reads.last_read_message_number
          THEN clock_timestamp() ELSE demo_conversation_reads.read_at END
      RETURNING conversation_id`, [id, user.id, input.lastMessageId]);
    });
    if (!marked.rowCount) fail(400, "invalid_message", "Choose an incoming message from this conversation.");
    res.json({ ok: true });
  }));
  router.post("/conversations/:id/messages", wrap(async (req, res) => {
    const user = await authenticate(req); const id = uuid(req.params.id); const input = parse(messageCreateSchema, req.body);
    const message = await transaction(pool, async (client) => {
      await client.query("SELECT id FROM demo_users WHERE id=$1 FOR NO KEY UPDATE", [user.id]);
      if (!(await activeSession(client, req.headers.cookie))) fail(401, "unauthorized", "Sign in to continue.");
      await member(id, user.id, client);
      // Serialize insertion boundaries per conversation, including different senders.
      await client.query("SELECT id FROM demo_conversations WHERE id=$1 FOR UPDATE", [id]);
      const prior = await client.query<{ id: string; conversation_id: string; body: string }>("SELECT id,conversation_id,body FROM demo_messages WHERE sender_id=$1 AND request_id=$2", [user.id, input.requestId]);
      let messageId = prior.rows[0]?.id;
      if (prior.rows[0]) {
        if (prior.rows[0].conversation_id !== id || prior.rows[0].body !== input.body) fail(409, "idempotency_conflict", "Request ID was already used with different details.");
      } else {
        messageId = randomUUID();
        await client.query("INSERT INTO demo_messages(id,conversation_id,sender_id,request_id,body) VALUES ($1,$2,$3,$4,$5)", [messageId, id, user.id, input.requestId, input.body]);
        await client.query("UPDATE demo_conversations SET updated_at=clock_timestamp() WHERE id=$1", [id]);
      }
      const result = await client.query<{ data: Message }>(`${messageSelect} WHERE m.id=$1`, [messageId]);
      return result.rows[0]!.data;
    });
    res.json(message);
  }));
  const errorHandler: ErrorRequestHandler = (err, _req, res, next) => {
    if (err instanceof MarketplaceError || err instanceof WalletError) { res.status(err.status).json({ error: { code: err.code, message: err.message } }); return; }
    if (err?.type === "entity.too.large" || err?.type === "entity.parse.failed") {
      res.status(err.type === "entity.too.large" ? 413 : 400).json({ error: { code: "invalid_request", message: "Invalid request body." } }); return;
    }
    next(err);
  };
  router.use(errorHandler);
  return router;
}
