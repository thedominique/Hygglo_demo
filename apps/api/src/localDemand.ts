import { Router, json, type ErrorRequestHandler } from "express";
import type pg from "pg";
import { demandCitySchema, demandQuerySchema, demandSignalRequestSchema, type DemandResponse, type CatalogueQuery } from "@demo/contracts";
import { hashToken, sessionToken } from "./auth.ts";
import { browse } from "./catalogueBrowse.ts";
import { listingCalendarBounds } from "./listingAvailability.ts";
import { aggregateDemand, recognizeDemand, type DemandEvidence } from "./localDemandRules.ts";

class DemandError extends Error {
  status: number; code: string;
  constructor(status: number, code: string) { super(code); this.status = status; this.code = code; }
}
export function createLocalDemandRouter({ pool, corsOrigins = [] }: { pool: pg.Pool; corsOrigins?: string[] }) {
  const router = Router(); let active = 0, acquiring = 0;
  router.use((req, res, next) => {
    if (!/^\/(demand|demand-signals)\/?$/.test(req.path)) return next("router");
    res.setHeader("Cache-Control", "private, no-store"); res.vary("Cookie");
    if (req.method === "POST" && req.headers.origin && !corsOrigins.includes(req.headers.origin)) return res.status(403).json({ error: { code: "origin_forbidden", message: "Request origin is not allowed." } });
    next();
  });
  router.use(json({ limit: "4kb", strict: true }));
  router.all(["/demand", "/demand-signals"], async (req, res) => {
    let client: pg.PoolClient | undefined, discard = false;
    if (!((req.path.replace(/\/$/, "") === "/demand" && req.method === "GET") || (req.path.replace(/\/$/, "") === "/demand-signals" && req.method === "POST"))) { res.sendStatus(405); return; }
    const post = req.method === "POST";
    const parsed = post ? demandSignalRequestSchema.safeParse(req.body) : demandQuerySchema.safeParse(req.query);
    if (!parsed.success) { res.status(400).json({ error: { code: "invalid_query", message: "Invalid demand request." } }); return; }
    const token = sessionToken(req.headers.cookie);
    if (!token) { res.status(401).json({ error: { code: "unauthorized", message: "Sign in to view local demand." } }); return; }
    if (active >= 8 || acquiring >= 8) { res.status(503).json({ error: { code: "demand_unavailable", message: "Demand is temporarily unavailable." } }); return; }
    active++;
    const query = <R extends pg.QueryResultRow = pg.QueryResultRow>(text: string, values?: unknown[]) => client!.query<R>({ text, values, query_timeout: 2500 } as pg.QueryConfig & { query_timeout: number });
    try {
      acquiring++; let expired = false; let timer: ReturnType<typeof setTimeout> | undefined;
      const pending = pool.connect().then(c => { if (expired) { c.release(); throw new Error("deadline"); } return c; }).finally(() => { acquiring--; });
      try { client = await Promise.race([pending, new Promise<never>((_resolve, reject) => { timer = setTimeout(() => { expired = true; reject(new Error("deadline")); }, 300); })]); } finally { clearTimeout(timer); }
      await query(post ? "BEGIN" : "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
      await query("SET LOCAL statement_timeout='2s'"); await query("SET LOCAL lock_timeout='300ms'"); await query("SET LOCAL idle_in_transaction_session_timeout='5s'");
      const identity = async (lock = false) => (await query<{ id: string }>(`SELECT u.id FROM demo_sessions s JOIN demo_users u ON u.id=s.user_id WHERE s.token_hash=$1 AND s.expires_at>clock_timestamp() AND u.deleted_at IS NULL${lock ? " FOR UPDATE OF u" : ""}`, [hashToken(token)])).rows[0]?.id;
      const actor = await identity(post); if (!actor) throw new DemandError(401, "unauthorized");
      if (post) {
        const expected = req.get("X-Demo-Expected-User-Id") ?? req.get("X-Demo-Expected-User") ?? req.get("Expected-User-Id");
        if (expected?.toLowerCase() !== actor) throw new DemandError(409, "identity_changed");
        const input = demandSignalRequestSchema.parse(req.body), filters = input.query;
        const bounds = listingCalendarBounds();
        if (filters.startDate && (filters.startDate < bounds.today || filters.endDate > bounds.maxDate)) throw new DemandError(400, "invalid_dates");
        const canonical: CatalogueQuery = { ...filters, sort: "created-desc", offset: 0, limit: 1 };
        // Authoritative same-filter check. A failed query/timeout rolls back; never records a technical failure.
        const result = await browse(query, canonical, actor);
        const intents = recognizeDemand(filters.q);
        const city = demandCitySchema.safeParse(filters.city);
        let outcome = result.total > 0 ? "matches" : "missing";
        if (!result.total && filters.startDate && (await browse(query, { ...canonical, startDate: "", endDate: "" }, actor)).total > 0) outcome = "date_unavailable";
        if (!intents.length) outcome = result.total > 0 ? "matches" : "unclassified";
        if (outcome === "missing" && intents.length) {
          const pattern = intents.map(i => `(${i.pattern.source.replaceAll("\\b", "\\y")})`).join("|");
          const stock = await query(`SELECT 1 FROM listings l LEFT JOIN demo_users u ON u.id=l.owner_id WHERE l.removed_at IS NULL AND (u.id IS NULL OR u.deleted_at IS NULL) AND l.owner_id IS DISTINCT FROM $1::uuid AND (l.title || ' ' || l.description) ~* $2 LIMIT 1`, [actor, pattern]);
          if (stock.rows.length) outcome = "filter_mismatch";
        }
        // Empty/unsupported locations are kept as global-only diagnostics, never local suggestions.
        const approvedCity = city.success && ((["Stockholm", "Göteborg", "Karlstad", "Malmö", "Uppsala", "Östersund"].includes(city.data)) || (await query("SELECT 1 FROM listings l WHERE l.city=$1 AND l.removed_at IS NULL AND NOT EXISTS(SELECT 1 FROM demo_users WHERE id=l.owner_id AND deleted_at IS NOT NULL) LIMIT 1", [city.data])).rows.length > 0);
        const location = city.success && approvedCity ? city.data : "";
        if (!location && outcome === "missing") outcome = "unclassified";
        await query("DELETE FROM demo_demand_searches WHERE ctid IN (SELECT ctid FROM demo_demand_searches WHERE created_at<clock_timestamp()-interval '30 days' LIMIT 200 FOR UPDATE SKIP LOCKED)");
        const cap = (await query<{ count: number }>("SELECT count(*)::int AS count FROM demo_demand_searches WHERE user_id=$1 AND day=(clock_timestamp() AT TIME ZONE 'UTC')::date", [actor])).rows[0]!.count;
        const ids = intents.length ? intents.map(i => i.id) : ["unclassified"];
        const previous = await query<{ intent_id: string }>("SELECT intent_id FROM demo_demand_searches WHERE user_id=$1 AND city=$2 AND day=(clock_timestamp() AT TIME ZONE 'UTC')::date AND intent_id=ANY($3::text[])", [actor, location, ids]);
        const missing = ids.filter(id => !previous.rows.some(row => row.intent_id === id));
        if (cap + missing.length > 20) throw new DemandError(429, "rate_limited");
        let recorded = 0;
        for (const id of missing) recorded += (await query("INSERT INTO demo_demand_searches(user_id,intent_id,city,source,outcome) VALUES($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING", [actor, id, location, input.source, outcome])).rowCount ?? 0;
        if (!await identity()) throw new DemandError(401, "unauthorized");
        await query("COMMIT");
        const reason = !recorded ? "duplicate" : result.total > 0 ? "nonempty" : !location ? "unsupported_location" : outcome === "missing" ? "recorded" : outcome;
        res.json({ recorded: recorded > 0, reason }); return;
      }
      const input = demandQuerySchema.parse(req.query);
      const searches = await query<{ user_id: string; intent_id: string; city: string; source: string; outcome: string; seen: string }>(`SELECT d.user_id,d.intent_id,d.city,d.source,d.outcome,d.created_at::text AS seen FROM demo_demand_searches d JOIN demo_users u ON u.id=d.user_id WHERE u.deleted_at IS NULL AND d.created_at>=clock_timestamp()-interval '30 days' AND ($1::text IS NULL OR d.city=$1) ORDER BY d.created_at DESC LIMIT 10001`, [input.city ?? null]);
      const wanted = await query<{ user_id: string; title: string; description: string; city: string; seen: string }>(`SELECT r.owner_id AS user_id,r.title,r.description,r.city,r.created_at::text AS seen FROM demo_rental_requests r JOIN demo_users u ON u.id=r.owner_id WHERE u.deleted_at IS NULL AND r.end_date>=CURRENT_DATE AND r.created_at>=clock_timestamp()-interval '30 days' AND ($1::text IS NULL OR r.city=$1) ORDER BY r.created_at DESC LIMIT 10001`, [input.city ?? null]);
      if (searches.rows.length > 10000 || wanted.rows.length > 10000) throw new Error("snapshot limit");
      const evidence: DemandEvidence[] = searches.rows.filter(row => row.outcome === "missing" && demandCitySchema.safeParse(row.city).success).map(row => ({ actor: row.user_id, intentId: row.intent_id, city: row.city, source: "search", seen: row.seen }));
      for (const row of wanted.rows) if (demandCitySchema.safeParse(row.city).success) for (const intent of recognizeDemand(`${row.title} ${row.description}`)) evidence.push({ actor: row.user_id, intentId: intent.id, city: row.city, source: "wanted", seen: row.seen });
      const groups = aggregateDemand(evidence), items = groups.slice(input.offset, input.offset + input.limit);
      const counters = new Map<string, number>(); for (const row of searches.rows) { const key = `${row.source}:${row.outcome}`; counters.set(key, (counters.get(key) ?? 0) + 1); }
      const response: DemandResponse = { items, suggestions: groups.filter(g => g.promotable).slice(0, 3), total: groups.length, nextOffset: input.offset + items.length < groups.length ? input.offset + items.length : null, scope: input.city ? "city" : "global", city: input.city ?? null,
        diagnostics: { searches: [...counters].map(([key, count]) => { const [source, outcome] = key.split(":"); return { source, outcome, count } as DemandResponse["diagnostics"]["searches"][number]; }) },
        methodology: { version: "rules-v1", windowDays: 30, minimumDistinctAccounts: 3, signedInOnly: true, sharedDemoAccounts: true, description: "Fixed English/Swedish keyword rules, not paid AI. Only signed-in settled server-validated zero-result searches and current wanted posts count as demand. Distinct demo accounts are deduplicated across sources; shared accounts are not distinct people. Minimum 3 accounts, ranked by support then seven-day recency. Date shortages and filter mismatches are diagnostics only. Source is client-reported (AI search is rule-based), not proof of model use. No raw queries or identities are exposed. Search counters are daily deduplicated intent observations, not exact request totals." } };
      if (!await identity()) throw new DemandError(401, "unauthorized");
      await query("COMMIT"); res.json(response);
    } catch (error) {
      discard = !(error instanceof DemandError); if (client) await query("ROLLBACK").catch(() => { discard = true; });
      res.status(error instanceof DemandError ? error.status : 503).json({ error: { code: error instanceof DemandError ? error.code : "demand_unavailable", message: error instanceof DemandError && error.status === 429 ? "Daily search observation limit reached." : "Demand could not be processed. Sign in again or try later." } });
    } finally { client?.release(discard); active--; }
  });
  const errors: ErrorRequestHandler = (error, _req, res, next) => {
    if (error?.type === "entity.too.large" || error?.type === "entity.parse.failed") {
      res.status(error.type === "entity.too.large" ? 413 : 400).json({ error: { code: "invalid_request", message: "Invalid demand request body." } }); return;
    }
    next(error);
  };
  router.use(errors);
  return router;
}
