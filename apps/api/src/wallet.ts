import { randomUUID } from "node:crypto";
import { Router, json, type ErrorRequestHandler } from "express";
import type pg from "pg";
import { z } from "zod";
import { walletPayoutCreateSchema, WALLET_PAYOUT_MAX_ORE, type WalletPayout } from "@demo/contracts";
import { activeSession, hashToken, sessionToken } from "./auth.ts";
import type { SwishService } from "./swish.ts";

export class WalletError extends Error {
  status: number;
  code: string;
  constructor(status: number, code: string, message: string) { super(message); this.status = status; this.code = code; }
}
const fail = (status: number, code: string, message: string): never => { throw new WalletError(status, code, message); };
/** Caller owns BEGIN/COMMIT. Every wallet debit (booking or payout) takes this same lock. */
export async function lockWallet(tx: pg.PoolClient, userId: string): Promise<{ balanceOre: number }> {
  await tx.query("INSERT INTO demo_wallets(user_id) VALUES($1) ON CONFLICT DO NOTHING", [userId]);
  const result = await tx.query("SELECT balance_ore FROM demo_wallets WHERE user_id=$1 FOR UPDATE", [userId]);
  return { balanceOre: Number(result.rows[0].balance_ore) };
}
export type WalletEntryInput = { userId: string; amountOre: number; operationKey: string; kind: string; bookingId?: string };
/** Immutable journal and cache change together; replay is only allowed with identical arguments. */
export async function postWalletEntry(tx: pg.PoolClient, input: WalletEntryInput): Promise<void> {
  const { userId, amountOre, operationKey, kind, bookingId } = input;
  if (!Number.isSafeInteger(amountOre) || amountOre === 0 || !operationKey || operationKey.length > 200 || !kind || kind.length > 80) {
    fail(400, "invalid_wallet_entry", "Wallet amounts must be nonzero safe integer öre.");
  }
  const { balanceOre } = await lockWallet(tx, userId);
  // The unique key also arbitrates accidental reuse by a different wallet.
  const previous = await tx.query("SELECT * FROM demo_wallet_entries WHERE operation_key=$1", [operationKey]);
  const same = (row: Record<string, unknown>) => row.user_id === userId.toLowerCase() && Number(row.amount_ore) === amountOre && row.kind === kind && row.booking_id === (bookingId?.toLowerCase() ?? null);
  if (previous.rows[0]) {
    if (!same(previous.rows[0])) fail(409, "idempotency_conflict", "Wallet operation key was already used with different arguments.");
    return;
  }
  const next = balanceOre + amountOre;
  if (!Number.isSafeInteger(next) || next < 0) fail(409, "insufficient_funds", "Insufficient available demo balance or wallet limit exceeded.");
  const inserted = await tx.query(`INSERT INTO demo_wallet_entries(id,user_id,amount_ore,operation_key,kind,booking_id)
    VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(operation_key) DO NOTHING RETURNING id`, [randomUUID(), userId, amountOre, operationKey, kind, bookingId ?? null]);
  if (!inserted.rowCount) {
    const concurrent = await tx.query("SELECT * FROM demo_wallet_entries WHERE operation_key=$1", [operationKey]);
    if (!same(concurrent.rows[0])) fail(409, "idempotency_conflict", "Wallet operation key was already used with different arguments.");
    return;
  }
  await tx.query("UPDATE demo_wallets SET balance_ore=$2 WHERE user_id=$1", [userId, next]);
}
async function transaction<T>(pool: pg.Pool, fn: (tx: pg.PoolClient) => Promise<T>): Promise<T> {
  const tx = await pool.connect();
  try { await tx.query("BEGIN"); const value = await fn(tx); await tx.query("COMMIT"); return value; }
  catch (err) { await tx.query("ROLLBACK").catch(() => undefined); throw err; }
  finally { tx.release(); }
}
type PayoutRow = { id: string; user_id: string; request_id: string; swish_id: string; amount_ore: number; status: WalletPayout["status"]; created_at: Date; updated_at: Date };
const publicPayout = (row: PayoutRow): WalletPayout => ({ id: row.id, requestId: row.request_id, amountOre: row.amount_ore,
  status: row.status, environment: "mss", createdAt: row.created_at.toISOString(), updatedAt: row.updated_at.toISOString() });
const terminal = new Set(["PAID", "DECLINED", "ERROR", "CANCELLED"]);
const available = (swish?: SwishService) => Boolean(swish?.config.public.available && swish.config.settings && swish.provider);

/** Durable reservation precedes any Swish call. UNKNOWN never releases funds or retries an upstream instruction. */
export async function reconcileWalletPayout(pool: pg.Pool, swish: SwishService, id: string): Promise<WalletPayout | null> {
  const initial = (await pool.query<PayoutRow>("SELECT * FROM demo_wallet_payouts WHERE id=$1", [id])).rows[0];
  if (!initial) return null;
  if (terminal.has(initial.status) || !available(swish)) return publicPayout(initial);
  let provider;
  try {
    // SwishService persists its own stable instruction before sending and does not resubmit existing UNKNOWN instructions.
    provider = await swish.create({ requestId: initial.swish_id, kind: "payout", amountOre: initial.amount_ore, scenario: "success" });
    if (!terminal.has(provider.status)) provider = await swish.get(initial.swish_id);
  } catch {
    // Could have failed after send/commit: never return reserved credits on an ambiguous exception.
    await pool.query("UPDATE demo_wallet_payouts SET status='UNKNOWN',updated_at=now() WHERE id=$1 AND status IN ('CREATING','CREATED','UNKNOWN')", [id]);
    return publicPayout((await pool.query<PayoutRow>("SELECT * FROM demo_wallet_payouts WHERE id=$1", [id])).rows[0]!);
  }
  if (provider.id !== initial.swish_id || provider.kind !== "payout" || provider.amountOre !== initial.amount_ore || provider.environment !== "mss") {
    fail(503, "payout_verification_failed", "Test payout status could not be verified.");
  }
  return transaction(pool, async (tx) => {
    await lockWallet(tx, initial.user_id);
    const row = (await tx.query<PayoutRow>("SELECT * FROM demo_wallet_payouts WHERE id=$1 FOR UPDATE", [id])).rows[0]!;
    if (terminal.has(row.status)) return publicPayout(row);
    if (["DECLINED", "ERROR", "CANCELLED"].includes(provider.status)) {
      await postWalletEntry(tx, { userId: row.user_id, amountOre: row.amount_ore, operationKey: `payout:${id}:release`, kind: "payout_release" });
    }
    const updated = await tx.query<PayoutRow>("UPDATE demo_wallet_payouts SET status=$2,updated_at=now() WHERE id=$1 RETURNING *", [id, provider.status]);
    return publicPayout(updated.rows[0]!);
  });
}
/** One bounded sweep; parent may call every 15–30s. Calls are sequential and errors do not prevent other reconciliations. */
export async function reconcileWalletPayouts(pool: pg.Pool, swish: SwishService, limit = 10): Promise<void> {
  if (!available(swish)) return;
  const rows = await pool.query<{ id: string }>(`SELECT id FROM demo_wallet_payouts WHERE status IN ('CREATING','CREATED','UNKNOWN') ORDER BY updated_at LIMIT $1`, [Math.max(1, Math.min(50, Math.trunc(limit) || 10))]);
  for (const row of rows.rows) await reconcileWalletPayout(pool, swish, row.id).catch(() => undefined);
}
export function createWalletRouter(opts: { pool: pg.Pool; swish?: SwishService; corsOrigins?: string[] }) {
  const { pool, swish } = opts;
  const router = Router();
  const expectedUser = (header: unknown, userId: string) => {
    if (header === undefined) return;
    const parsed = z.string().uuid().safeParse(header);
    if (!parsed.success) fail(400, "invalid_request", "A valid expected account is required.");
    if (parsed.data!.toLowerCase() !== userId) fail(409, "account_changed", "Your signed-in account changed. Reload before continuing.");
  };
  router.use((req, res, next) => {
    if (!/^\/wallet(\/|$)/.test(req.path)) return next("router");
    res.setHeader("Cache-Control", "no-store");
    if (!["GET", "HEAD", "OPTIONS"].includes(req.method) && req.headers.origin && !(opts.corsOrigins ?? []).includes(req.headers.origin)) return next(new WalletError(403, "origin_forbidden", "Request origin is not allowed."));
    next();
  });
  router.use(json({ limit: "4kb", strict: true }));
  router.use(async (req, res, next) => {
    const token = sessionToken(req.headers.cookie);
    const user = token ? (await pool.query<{ user_id: string }>("SELECT s.user_id FROM demo_sessions s JOIN demo_users u ON u.id=s.user_id WHERE token_hash=$1 AND expires_at>now() AND u.deleted_at IS NULL", [hashToken(token)])).rows[0] : undefined;
    if (!user) return next(new WalletError(401, "unauthorized", "Sign in to view your demo wallet."));
    expectedUser(req.headers["x-demo-expected-user"], user.user_id);
    res.locals.walletUserId = user.user_id;
    if (Object.keys(req.query).length) return next(new WalletError(400, "invalid_request", "Query parameters are not accepted."));
    next();
  });
  router.get("/wallet", async (_req, res) => {
    const userId = res.locals.walletUserId as string;
    // A single read snapshot keeps cached balance and journal coherent while bookings/payouts change them.
    const result = await pool.query(`SELECT COALESCE((SELECT balance_ore FROM demo_wallets WHERE user_id=$1),0)::text AS balance,
      COALESCE((SELECT json_agg(e) FROM (SELECT id,amount_ore::text AS amount,"kind",booking_id AS "bookingId",created_at AS "createdAt" FROM demo_wallet_entries WHERE user_id=$1 ORDER BY created_at DESC,id DESC LIMIT 100) e),'[]') AS entries,
      COALESCE((SELECT json_agg(p) FROM (SELECT * FROM demo_wallet_payouts WHERE user_id=$1 ORDER BY created_at DESC,id DESC LIMIT 100) p),'[]') AS payouts`, [userId]);
    const data = result.rows[0];
    res.json({ balanceOre: Number(data.balance), entries: data.entries.map((e: Record<string, unknown>) => ({ id: e.id, amountOre: Number(e.amount), kind: e.kind, bookingId: e.bookingId, createdAt: new Date(String(e.createdAt)).toISOString() })),
      payouts: data.payouts.map((p: PayoutRow) => publicPayout({ ...p, created_at: new Date(p.created_at), updated_at: new Date(p.updated_at) })), payoutAvailable: available(swish), maxPayoutOre: WALLET_PAYOUT_MAX_ORE });
  });
  router.post("/wallet/payouts", async (req, res) => {
    const input = walletPayoutCreateSchema.safeParse(req.body);
    if (!input.success) return fail(400, "invalid_request", "Expected amountOre (1–100000) and requestId UUID only.");
    if (!available(swish)) fail(503, "swish_unavailable", "MSS test payouts are not configured.");
    const { amountOre } = input.data; const requestId = input.data.requestId.toLowerCase(); const userId = res.locals.walletUserId as string;
    const row = await transaction(pool, async (tx) => {
      const reauthenticate = async (lock = false) => {
        const currentUser = (await activeSession(tx, req.headers.cookie, lock)) ?? fail(401, "unauthorized", "Sign in to continue.");
        if (currentUser.id !== userId) fail(409, "account_changed", "Your signed-in account changed. Reload before continuing.");
        expectedUser(req.headers["x-demo-expected-user"], currentUser.id);
      };
      await reauthenticate(true);
      await lockWallet(tx, userId);
      // A wallet-lock wait can outlive the session checked above; keep the same lock order.
      await reauthenticate();
      const existing = (await tx.query<PayoutRow>("SELECT * FROM demo_wallet_payouts WHERE user_id=$1 AND request_id=$2", [userId, requestId])).rows[0];
      if (existing) { if (existing.amount_ore !== amountOre) fail(409, "idempotency_conflict", "Payout requestId was already used for another amount."); return existing; }
      const id = randomUUID();
      await postWalletEntry(tx, { userId, amountOre: -amountOre, operationKey: `payout:${id}:reserve`, kind: "payout_reserve" });
      return (await tx.query<PayoutRow>("INSERT INTO demo_wallet_payouts(id,user_id,request_id,amount_ore,swish_id) VALUES($1,$2,$3,$4,$5) RETURNING *", [id, userId, requestId, amountOre, randomUUID()])).rows[0]!;
    });
    res.json(await reconcileWalletPayout(pool, swish!, row.id));
  });
  router.get("/wallet/payouts/:id", async (req, res) => {
    if (!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(req.params.id)) fail(400, "invalid_id", "A payout UUID is required.");
    const row = (await pool.query<PayoutRow>("SELECT * FROM demo_wallet_payouts WHERE id=$1 AND user_id=$2", [req.params.id, res.locals.walletUserId])).rows[0];
    if (!row) return fail(404, "not_found", "Test payout not found.");
    res.json(swish ? await reconcileWalletPayout(pool, swish, row.id) : publicPayout(row));
  });
  const error: ErrorRequestHandler = (err, _req, res, _next) => {
    if (res.headersSent) return;
    if (err instanceof WalletError) { res.status(err.status).json({ error: { code: err.code, message: err.message } }); return; }
    if (err?.type === "entity.parse.failed" || err?.type === "entity.too.large") { res.status(400).json({ error: { code: "invalid_body", message: "Invalid wallet request body." } }); return; }
    res.status(503).json({ error: { code: "wallet_unavailable", message: "Demo wallet is temporarily unavailable." } });
  };
  router.use(error);
  return router;
}
