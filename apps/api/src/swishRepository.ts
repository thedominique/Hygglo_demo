import type pg from "pg";
import type { SwishCreate, SwishTransaction } from "@demo/contracts";
import type { ProviderResult } from "./swishProvider.ts";

export class SwishHttpError extends Error {
  status: number;
  code: string;
  constructor(status: number, code: string, message: string) {
    super(message); this.status = status; this.code = code;
  }
}
export const TERMINAL = new Set(["PAID", "DECLINED", "ERROR", "CANCELLED"]);
export interface SwishRepository {
  get(id: string): Promise<SwishTransaction | undefined>;
  reserve(input: SwishCreate): Promise<{ inserted: boolean; transaction: SwishTransaction }>;
  update(id: string, result: ProviderResult): Promise<SwishTransaction>;
  claimRefresh(id: string): Promise<string | null>;
  finishRefresh(id: string, claim: string, unknown: boolean): Promise<void>;
  callback(id: string): Promise<void>;
}

type Row = {
  id: string; kind: SwishTransaction["kind"]; amount_ore: number; scenario: SwishTransaction["scenario"];
  status: SwishTransaction["status"]; upstream_id: string; payment_reference: string | null;
  error_code: string | null; error_message: string | null; callback_received: boolean;
  created_at: Date; updated_at: Date;
};
function map(row: Row): SwishTransaction {
  return {
    id: row.id, environment: "mss", kind: row.kind, amountOre: row.amount_ore, currency: "SEK",
    scenario: row.scenario, status: row.status, upstreamId: row.upstream_id,
    paymentReference: row.payment_reference, errorCode: row.error_code, errorMessage: row.error_message,
    callbackReceived: row.callback_received, createdAt: row.created_at.toISOString(), updatedAt: row.updated_at.toISOString(),
  };
}
export function assertSame(input: SwishCreate, transaction: SwishTransaction) {
  if (input.kind !== transaction.kind || input.amountOre !== transaction.amountOre || input.scenario !== transaction.scenario) {
    throw new SwishHttpError(409, "idempotency_conflict", "This request ID was already used with different transaction data.");
  }
}

export function createSwishRepository(pool: pg.Pool): SwishRepository {
  return {
    async get(id) {
      const result = await pool.query<Row>("SELECT * FROM swish_transactions WHERE id=$1", [id]);
      return result.rows[0] ? map(result.rows[0]) : undefined;
    },
    async reserve(input) {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        // Shared by every API instance: serialize only the short DB reservation, never network IO.
        await client.query("SELECT pg_advisory_xact_lock(7312002)");
        const existing = (await client.query<Row>("SELECT * FROM swish_transactions WHERE id=$1", [input.requestId])).rows[0];
        if (existing) {
          const transaction = map(existing);
          assertSame(input, transaction);
          await client.query("COMMIT");
          return { inserted: false, transaction };
        }
        const count = (await client.query<{ n: number }>("SELECT count(*)::int AS n FROM swish_transactions WHERE created_at > clock_timestamp() - interval '1 minute'")).rows[0]!.n;
        if (count >= 10) throw new SwishHttpError(429, "rate_limited", "Too many test transactions. Please wait a minute.");
        const result = await client.query<Row>(`INSERT INTO swish_transactions (id,kind,amount_ore,scenario,upstream_id)
          VALUES ($1,$2,$3,$4,$5) RETURNING *`, [input.requestId, input.kind, input.amountOre, input.scenario, input.requestId.replaceAll("-", "").toUpperCase()]);
        await client.query("COMMIT");
        return { inserted: true, transaction: map(result.rows[0]!) };
      } catch (error) {
        await client.query("ROLLBACK").catch(() => undefined);
        throw error;
      } finally { client.release(); }
    },
    async update(id, result) {
      // Terminal values are immutable, including when an older in-flight request finishes later.
      await pool.query(`UPDATE swish_transactions SET status=$2, payment_reference=COALESCE($3,payment_reference),
        error_code=$4, error_message=$5, updated_at=clock_timestamp()
        WHERE id=$1 AND status NOT IN ('PAID','DECLINED','ERROR','CANCELLED')`,
      [id, result.status, result.paymentReference, result.errorCode, result.errorMessage]);
      const row = (await pool.query<Row>("SELECT * FROM swish_transactions WHERE id=$1", [id])).rows[0];
      if (!row) throw new Error("Transaction disappeared");
      return map(row);
    },
    async claimRefresh(id) {
      // Also provides a cross-instance lease. A live create has its own 10s deadline; crash residues become reconcilable.
      const result = await pool.query<{ claim: string }>(`UPDATE swish_transactions SET last_refresh_at=clock_timestamp()
        WHERE id=$1 AND status NOT IN ('PAID','DECLINED','ERROR','CANCELLED')
        AND (status <> 'CREATING' OR created_at < clock_timestamp() - interval '15 seconds')
        AND (last_refresh_at IS NULL OR last_refresh_at < clock_timestamp() - interval '12 seconds')
        RETURNING last_refresh_at::text AS claim`, [id]);
      // Text preserves PostgreSQL's microseconds; a JS Date would truncate the ownership token.
      return result.rows[0]?.claim ?? null;
    },
    async finishRefresh(id, claim, unknown) {
      // last_refresh_at doubles as a 12s crash/in-flight lease. Once IO has finished,
      // move it back by 10s for a 2s pending throttle; UNKNOWN retains a 12s backoff.
      // An expired worker can never release a successor's lease.
      await pool.query(`UPDATE swish_transactions SET last_refresh_at=clock_timestamp()-$3*interval '1 second'
        WHERE id=$1 AND last_refresh_at=$2::timestamptz`, [id, claim, unknown ? 0 : 10]);
    },
    async callback(id) {
      await pool.query("UPDATE swish_transactions SET callback_received=true, updated_at=clock_timestamp() WHERE id=$1 AND NOT callback_received", [id]);
    },
  };
}
