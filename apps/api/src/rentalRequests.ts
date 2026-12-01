import { randomBytes, randomUUID } from "node:crypto";
import { Router, json, type ErrorRequestHandler, type Request, type RequestHandler } from "express";
import type pg from "pg";
import { z } from "zod";
import {
  rentalRegisterSchema, rentalReplyCreateSchema, rentalRequestCreateSchema, calendarDateSchema,
  type DemoUser, type RentalReply, type RentalRequest, type RentalThread,
} from "@demo/contracts";
import { activeSession, hashPassword, hashToken, sessionCookie, sessionToken, SESSION_SECONDS } from "./auth.ts";

export class RentalRequestError extends Error {
  status: number;
  code: string;
  constructor(status: number, code: string, message: string) { super(message); this.status = status; this.code = code; }
}
const fail = (status: number, code: string, message: string): never => { throw new RentalRequestError(status, code, message); };
const parse = <T>(schema: z.ZodType<T>, input: unknown): T => {
  const result = schema.safeParse(input);
  return result.success ? result.data : fail(400, "invalid_request", "Invalid request details.");
};
const uuid = (value: unknown) => parse(z.string().uuid(), value).toLowerCase();
const DAY = 86_400_000;
export function rentalRequestDays(start: string, end: string, now = new Date()): number {
  if (!calendarDateSchema.safeParse(start).success || !calendarDateSchema.safeParse(end).success) fail(400, "invalid_dates", "Use valid calendar dates.");
  const today = now.toISOString().slice(0, 10);
  const days = (Date.parse(end) - Date.parse(start)) / DAY + 1;
  if (days < 1 || days > 30 || start < today || Date.parse(end) > Date.parse(today) + 365 * DAY) {
    fail(400, "invalid_dates", "Choose 1–30 inclusive days from today through the next 365 days.");
  }
  return days;
}
async function transaction<T>(pool: pg.Pool, fn: (client: pg.PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try { await client.query("BEGIN"); const result = await fn(client); await client.query("COMMIT"); return result; }
  catch (error) { await client.query("ROLLBACK").catch(() => undefined); throw error; }
  finally { client.release(); }
}
const person = (alias: string) => `json_build_object('id',${alias}.id,'name',${alias}.name)`;
const requestSelect = `SELECT json_strip_nulls(json_build_object('id',r.id,'title',r.title,'description',r.description,
  'city',r.city,'category',r.category,'searchSource',r.search_source,'startDate',r.start_date::text,'endDate',r.end_date::text,
  'owner',${person("u")},'createdAt',r.created_at)) AS data FROM demo_rental_requests r JOIN demo_users u ON u.id=r.owner_id`;
const replySelect = `SELECT json_build_object('id',m.id,'threadId',m.thread_id,'sender',${person("u")},'body',m.body,
  'listingId',m.listing_id,'createdAt',m.created_at) AS data FROM demo_rental_replies m JOIN demo_users u ON u.id=m.sender_id`;
export type RentalRequestsOptions = { pool: pg.Pool; corsOrigins?: string[]; secureCookies?: boolean };
/** Mount before the marketplace router so /auth/register reaches this narrow router. */
export function createRentalRequestsRouter(opts: RentalRequestsOptions) {
  const { pool } = opts;
  const router = Router();
  const wrap = (fn: RequestHandler): RequestHandler => (req, res, next) => { Promise.resolve(fn(req, res, next)).catch(next); };
  router.use((req, res, next) => {
    if (!/^\/(rental-requests|my-rental-requests)(\/|$)/.test(req.path) && !/^\/auth\/register\/?$/.test(req.path)) return next("router");
    res.setHeader("Cache-Control", "no-store");
    if (!["GET", "HEAD", "OPTIONS"].includes(req.method) && req.headers.origin && !(opts.corsOrigins ?? []).includes(req.headers.origin)) {
      return next(new RentalRequestError(403, "origin_forbidden", "Request origin is not allowed."));
    }
    next();
  });
  // Never consumes photo uploads or another plugin's request body.
  router.use(json({ limit: "12kb", strict: true }));
  const authenticate = async (req: Request): Promise<DemoUser> => {
    const token = sessionToken(req.headers.cookie);
    if (!token) return fail(401, "unauthorized", "Sign in to post or respond.");
    const result = await pool.query<DemoUser>(`SELECT u.id,u.name,u.email FROM demo_sessions s JOIN demo_users u ON u.id=s.user_id
      WHERE s.token_hash=$1 AND s.expires_at>now() AND u.deleted_at IS NULL`, [hashToken(token)]);
    return result.rows[0] ?? fail(401, "unauthorized", "Sign in to post or respond.");
  };
  // Bounded process-local IP/global caps supplement persisted per-user write caps.
  const attempts = new Map<string, { count: number; until: number }>();
  let global = { count: 0, until: 0 };
  router.use((req, res, next) => {
    if (req.method !== "POST") return next();
    const now = Date.now();
    for (const [key, entry] of attempts) if (entry.until <= now) attempts.delete(key);
    if (global.until <= now) global = { count: 0, until: now + 60_000 };
    const key = req.ip ?? "unknown";
    const entry = attempts.get(key) ?? { count: 0, until: now + 60_000 };
    if (++global.count > 120 || ++entry.count > 30) {
      res.setHeader("Retry-After", "60"); return next(new RentalRequestError(429, "rate_limited", "Too many attempts. Try again shortly."));
    }
    attempts.set(key, entry);
    next();
  });
  const requestFor = async (id: string, client: pg.Pool | pg.PoolClient = pool) => {
    const result = await client.query<{ data: RentalRequest }>(`${requestSelect} WHERE r.id=$1 AND u.deleted_at IS NULL`, [id]);
    return result.rows[0]?.data ?? fail(404, "not_found", "Rental request not found.");
  };
  router.post("/auth/register", wrap(async (req, res) => {
    const input = parse(rentalRegisterSchema, req.body);
    const passwordHash = await hashPassword(input.password);
    const token = randomBytes(32).toString("hex");
    const user = await transaction(pool, async (client) => {
      // A fictional account, not an email-verification or real identity claim.
      const result = await client.query<DemoUser>(`INSERT INTO demo_users(id,name,email,password_hash) VALUES ($1,$2,$3,$4)
        ON CONFLICT(email) DO NOTHING RETURNING id,name,email`, [randomUUID(), input.name, input.email, passwordHash]);
      const row = result.rows[0] ?? fail(409, "registration_unavailable", "Could not create this demo account. Try signing in instead.");
      const previous = sessionToken(req.headers.cookie);
      if (previous) await client.query("DELETE FROM demo_sessions WHERE token_hash=$1", [hashToken(previous)]);
      await client.query("INSERT INTO demo_sessions(token_hash,user_id,expires_at) VALUES ($1,$2,now()+$3*interval '1 second')", [hashToken(token), row.id, SESSION_SECONDS]);
      return row;
    });
    res.setHeader("Set-Cookie", sessionCookie(token, opts.secureCookies ?? process.env.NODE_ENV === "production"));
    res.status(201).json({ user });
  }));
  router.get("/rental-requests", wrap(async (req, res) => {
    const query = parse(z.object({ q: z.string().trim().max(100).optional(), city: z.string().trim().max(100).optional() }).strict(), req.query);
    // Literal substring matching; %, _ and backslash are not SQL wildcard controls.
    const result = await pool.query<{ data: RentalRequest }>(`${requestSelect} WHERE u.deleted_at IS NULL AND r.end_date>=CURRENT_DATE
      AND ($1='' OR strpos(lower(r.title || ' ' || r.description),lower($1))>0)
      AND ($2='' OR lower(r.city)=lower($2)) ORDER BY r.created_at DESC,r.id LIMIT 100`, [query.q ?? "", query.city ?? ""]);
    res.json({ items: result.rows.map((row) => row.data) });
  }));
  router.post("/rental-requests", wrap(async (req, res) => {
    const user = await authenticate(req);
    const expectedUser = (userId: string) => {
      const header = req.headers["x-demo-expected-user"];
      if (header === undefined) return;
      const parsed = z.string().uuid().safeParse(header);
      if (!parsed.success) fail(400, "invalid_request", "A valid expected account is required.");
      if (parsed.data!.toLowerCase() !== userId) fail(409, "account_changed", "Your signed-in account changed. Reload before continuing.");
    };
    expectedUser(user.id);
    const input = parse(rentalRequestCreateSchema, req.body);
    const result = await transaction(pool, async (client) => {
      await client.query("SELECT id FROM demo_users WHERE id=$1 FOR UPDATE", [user.id]);
      const currentUser = (await activeSession(client, req.headers.cookie)) ?? fail(401, "unauthorized", "Sign in to continue.");
      if (currentUser.id !== user.id) fail(409, "account_changed", "Your signed-in account changed. Reload before continuing.");
      expectedUser(currentUser.id);
      const previous = await client.query<{ id: string }>("SELECT id FROM demo_rental_requests WHERE owner_id=$1 AND request_id=$2", [user.id, input.requestId]);
      if (previous.rows[0]) {
        const old = await requestFor(previous.rows[0].id, client);
        if (old.title !== input.title || old.description !== input.description || old.city !== input.city || old.category !== input.category || old.startDate !== input.startDate || old.endDate !== input.endDate || old.searchSource !== input.searchSource) fail(409, "idempotency_conflict", "This retry key was already used for different details.");
        return old;
      }
      rentalRequestDays(input.startDate, input.endDate);
      const count = await client.query<{ count: number }>("SELECT count(*)::int AS count FROM demo_rental_requests WHERE owner_id=$1 AND created_at>now()-interval '1 day'", [user.id]);
      if (count.rows[0]!.count >= 10) fail(429, "rate_limited", "Limit of ten requests per day reached.");
      const id = randomUUID();
      await client.query(`INSERT INTO demo_rental_requests(id,owner_id,request_id,title,description,city,category,start_date,end_date,search_source)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`, [id, user.id, input.requestId, input.title, input.description, input.city, input.category ?? null, input.startDate, input.endDate, input.searchSource ?? null]);
      return requestFor(id, client);
    });
    res.json(result);
  }));
  router.get("/my-rental-requests", wrap(async (req, res) => {
    const user = await authenticate(req);
    const result = await pool.query<{ data: RentalRequest; role: "requester" | "responder"; unread: number }>(`SELECT entries.data,
      CASE WHEN r.owner_id=$1 THEN 'requester' ELSE 'responder' END AS role,
      (SELECT count(*)::int FROM demo_rental_threads t JOIN demo_rental_replies m ON m.thread_id=t.id
        WHERE t.rental_request_id=r.id AND (r.owner_id=$1 OR t.responder_id=$1) AND m.sender_id<>$1
        AND m.seq>CASE WHEN r.owner_id=$1 THEN t.owner_seen ELSE t.responder_seen END) AS unread
      FROM demo_rental_requests r JOIN (${requestSelect}) entries ON (entries.data->>'id')::uuid=r.id
      WHERE r.owner_id=$1 OR EXISTS(SELECT 1 FROM demo_rental_threads t WHERE t.rental_request_id=r.id AND t.responder_id=$1)
      ORDER BY r.created_at DESC,r.id LIMIT 100`, [user.id]);
    res.json({ items: result.rows.map((row) => ({ request: row.data, role: row.role, unread: row.unread })) });
  }));
  router.get("/rental-requests/:id", wrap(async (req, res) => { res.json(await requestFor(uuid(req.params.id))); }));
  router.get("/rental-requests/:id/replies", wrap(async (req, res) => {
    const user = await authenticate(req); const id = uuid(req.params.id);
    const query = parse(z.object({ threadId: z.string().uuid().optional() }).strict(), req.query);
    const result = await transaction(pool, async (client) => {
      await client.query("SELECT id FROM demo_rental_requests WHERE id=$1 FOR UPDATE", [id]);
      if (!(await activeSession(client, req.headers.cookie, true))) fail(401, "unauthorized", "Sign in to continue.");
      const wanted = await requestFor(id, client);
      if (query.threadId) {
        const found = await client.query("SELECT id FROM demo_rental_threads WHERE id=$1 AND rental_request_id=$2 AND ($3::uuid=$4::uuid OR responder_id=$3)", [query.threadId, id, user.id, wanted.owner.id]);
        if (!found.rows.length) fail(403, "forbidden", "This private thread is not yours.");
      }
      const threads = await client.query<{ data: RentalThread }>(`SELECT json_build_object('id',t.id,'otherUser',
        CASE WHEN $2::uuid=$3::uuid THEN ${person("other")} ELSE ${person("owner")} END,'updatedAt',t.updated_at,
        'lastMessage',COALESCE((SELECT body FROM demo_rental_replies WHERE thread_id=t.id ORDER BY seq DESC LIMIT 1),''),
        'unread',(SELECT count(*)::int FROM demo_rental_replies WHERE thread_id=t.id AND sender_id<>$2
        AND seq>CASE WHEN $2=$3 THEN t.owner_seen ELSE t.responder_seen END)) AS data
        FROM demo_rental_threads t JOIN demo_users other ON other.id=t.responder_id JOIN demo_users owner ON owner.id=$3
        WHERE t.rental_request_id=$1 AND ($2=$3 OR t.responder_id=$2) ORDER BY t.updated_at DESC,t.id`, [id, user.id, wanted.owner.id]);
      const messages = await client.query<{ data: RentalReply }>(`${replySelect} JOIN demo_rental_threads t ON t.id=m.thread_id
        WHERE t.rental_request_id=$1 AND ($2::uuid=$3::uuid OR t.responder_id=$2) AND ($4::uuid IS NULL OR t.id=$4)
        AND ($2::uuid<>$3::uuid OR $4::uuid IS NOT NULL) ORDER BY m.seq DESC LIMIT 500`, [id, user.id, wanted.owner.id, query.threadId ?? null]);
      // Only acknowledge messages actually returned, never a concurrently arriving or truncated message.
      const seen = user.id === wanted.owner.id ? "owner_seen" : "responder_seen";
      await client.query(`UPDATE demo_rental_threads t SET ${seen}=GREATEST(${seen},COALESCE((SELECT max(seq)
        FROM demo_rental_replies WHERE id=ANY($1::uuid[]) AND thread_id=t.id),0)) WHERE t.rental_request_id=$2
        AND ($3::uuid=$4::uuid OR t.responder_id=$3)`, [messages.rows.map((row) => row.data.id), id, user.id, wanted.owner.id]);
      return { threads: threads.rows.map((row) => row.data), items: messages.rows.reverse().map((row) => row.data) };
    });
    res.json(result);
  }));
  router.post("/rental-requests/:id/replies", wrap(async (req, res) => {
    const user = await authenticate(req); const id = uuid(req.params.id); const input = parse(rentalReplyCreateSchema, req.body);
    const result = await transaction(pool, async (client) => {
      await client.query("SELECT id FROM demo_rental_requests WHERE id=$1 FOR UPDATE", [id]);
      const wanted = await requestFor(id, client);
      let threadId = input.threadId;
      if (threadId) {
        const thread = await client.query<{ responder_id: string }>("SELECT responder_id FROM demo_rental_threads WHERE id=$1 AND rental_request_id=$2", [threadId, id]);
        if (!thread.rows[0] || (wanted.owner.id !== user.id && thread.rows[0].responder_id !== user.id)) fail(403, "forbidden", "This private thread is not yours.");
      } else {
        if (wanted.owner.id === user.id) fail(400, "thread_required", "Choose a responder's private thread before replying.");
        const thread = await client.query<{ id: string }>(`INSERT INTO demo_rental_threads(id,rental_request_id,responder_id) VALUES ($1,$2,$3)
          ON CONFLICT(rental_request_id,responder_id) DO UPDATE SET responder_id=EXCLUDED.responder_id RETURNING id`, [randomUUID(), id, user.id]);
        threadId = thread.rows[0]!.id;
      }
      // Serialize each sender's idempotency keys and persisted daily cap across requests.
      await client.query("SELECT id FROM demo_users WHERE id=$1 FOR UPDATE", [user.id]);
      if (!(await activeSession(client, req.headers.cookie))) fail(401, "unauthorized", "Sign in to continue.");
      const old = await client.query<{ data: RentalReply }>(`${replySelect} WHERE m.sender_id=$1 AND m.request_id=$2`, [user.id, input.requestId]);
      if (old.rows[0]) {
        const reply = old.rows[0].data;
        if (reply.threadId !== threadId || reply.body !== input.body || reply.listingId !== (input.listingId ?? null)) fail(409, "idempotency_conflict", "This retry key was already used for different details.");
        return reply;
      }
      if (wanted.endDate < new Date().toISOString().slice(0, 10)) fail(400, "request_expired", "This request's dates have passed.");
      if (input.listingId) {
        const listing = await client.query("SELECT id FROM listings WHERE id=$1 AND owner_id=$2 AND removed_at IS NULL", [input.listingId, user.id]);
        if (!listing.rows.length) fail(400, "invalid_listing", "Only link one of your own listings.");
      }
      const count = await client.query<{ count: number }>("SELECT count(*)::int AS count FROM demo_rental_replies WHERE sender_id=$1 AND created_at>now()-interval '1 day'", [user.id]);
      if (count.rows[0]!.count >= 100) fail(429, "rate_limited", "Daily message limit reached.");
      const replyId = randomUUID();
      await client.query("INSERT INTO demo_rental_replies(id,thread_id,sender_id,request_id,body,listing_id) VALUES ($1,$2,$3,$4,$5,$6)", [replyId, threadId, user.id, input.requestId, input.body, input.listingId ?? null]);
      await client.query("UPDATE demo_rental_threads SET updated_at=clock_timestamp() WHERE id=$1", [threadId]);
      return (await client.query<{ data: RentalReply }>(`${replySelect} WHERE m.id=$1`, [replyId])).rows[0]!.data;
    });
    res.json(result);
  }));
  const errors: ErrorRequestHandler = (error, _req, res, next) => {
    if (error instanceof RentalRequestError) { res.status(error.status).json({ error: { code: error.code, message: error.message } }); return; }
    if (error?.type === "entity.too.large" || error?.type === "entity.parse.failed") {
      res.status(error.type === "entity.too.large" ? 413 : 400).json({ error: { code: "invalid_request", message: "Invalid request body." } }); return;
    }
    next(error);
  };
  router.use(errors);
  return router;
}
