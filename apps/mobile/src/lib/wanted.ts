// Pure helpers for the native Wanted form (POST /rental-requests) and list (GET /rental-requests).
import { calendarDateSchema, rentalRequestCreateSchema, rentalRequestSchema, rentalRequestsResponseSchema, type RentalRequest, type RentalRequestCreate } from "@demo/contracts";

export type SearchSource = "traditional" | "ai-search";
export const parseSearchSource = (v: unknown): SearchSource | undefined => v === "traditional" || v === "ai-search" ? v : undefined;
export type WantedForm = { title: string; description: string; city: string; category: string; startDate: string; endDate: string };
export const emptyForm = (): WantedForm => ({ title: "", description: "", city: "", category: "", startDate: "", endDate: "" });
export type FormErrors = Partial<Record<keyof WantedForm, string>>;
const DAY = 86400000;
export const todayIso = (now: Date = new Date()) => now.toISOString().slice(0, 10);
export const addDays = (iso: string, n: number) => new Date(Date.parse(iso) + n * DAY).toISOString().slice(0, 10);

/** Same rules as the API: 1–30 inclusive days, starting today or later, ending within 365 days. */
export function validateForm(f: WantedForm, now: Date = new Date()): FormErrors {
  const e: FormErrors = {};
  const t = f.title.trim(), d = f.description.trim(), c = f.city.trim();
  if (t.length < 5) e.title = "Use at least 5 characters."; else if (t.length > 160) e.title = "Use at most 160 characters.";
  if (d.length < 10) e.description = "Describe what you need in at least 10 characters."; else if (d.length > 2000) e.description = "Use at most 2000 characters.";
  if (c.length < 2) e.city = "Enter a city."; else if (c.length > 100) e.city = "Use at most 100 characters.";
  if (f.category.trim().length > 64) e.category = "Use at most 64 characters.";
  const sOk = calendarDateSchema.safeParse(f.startDate.trim()).success, eOk = calendarDateSchema.safeParse(f.endDate.trim()).success;
  if (!sOk) e.startDate = "Use YYYY-MM-DD."; if (!eOk) e.endDate = "Use YYYY-MM-DD.";
  if (sOk && eOk) {
    const s = f.startDate.trim(), en = f.endDate.trim(), today = todayIso(now);
    const days = (Date.parse(en) - Date.parse(s)) / DAY + 1;
    if (s < today) e.startDate = "Start today or later.";
    else if (days < 1) e.endDate = "End on or after the start date.";
    else if (days > 30) e.endDate = "Choose at most 30 days.";
    else if (Date.parse(en) > Date.parse(today) + 365 * DAY) e.endDate = "End within the next 365 days.";
  }
  return e;
}
export const hasErrors = (e: FormErrors) => Object.keys(e).length > 0;

/** Build the request body. requestId makes retries idempotent; searchSource is only sent when the user arrived from a search. */
export function buildPayload(f: WantedForm, requestId: string, source?: SearchSource): RentalRequestCreate {
  const body: RentalRequestCreate = { title: f.title.trim(), description: f.description.trim(), city: f.city.trim(), startDate: f.startDate.trim(), endDate: f.endDate.trim(), requestId };
  if (f.category.trim()) body.category = f.category.trim();
  if (source) body.searchSource = source;
  return rentalRequestCreateSchema.parse(body);
}
export function newRequestId(rand: () => number = Math.random): string {
  const c = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
  if (c?.randomUUID) return c.randomUUID();
  const h = (n: number) => Array.from({ length: n }, () => Math.floor(rand() * 16).toString(16)).join("");
  return `${h(8)}-${h(4)}-4${h(3)}-${"89ab"[Math.floor(rand() * 4)]}${h(3)}-${h(12)}`;
}
export function parseRequests(raw: unknown): { ok: true; data: RentalRequest[] } | { ok: false; message: string } {
  const r = rentalRequestsResponseSchema.safeParse(raw);
  return r.success ? { ok: true, data: r.data.items } : { ok: false, message: "The server sent wanted requests in an unexpected format." };
}
export function listPath(q: string, city: string): string {
  const p: string[] = [];
  if (q.trim()) p.push(`q=${encodeURIComponent(q.trim().slice(0, 100))}`);
  if (city.trim()) p.push(`city=${encodeURIComponent(city.trim().slice(0, 100))}`);
  return `/rental-requests${p.length ? `?${p.join("&")}` : ""}`;
}
/** Drafts are stored per account so switching users never exposes another user's text. */
export const draftKey = (userId: string) => `wanted-draft:v2:${userId}`;
export type Draft = { form: WantedForm; requestId: string; source?: SearchSource };
/** Draft holds no secrets; malformed storage yields null. */
export function parseDraft(raw: string | null): Draft | null {
  if (!raw) return null;
  try {
    const p = JSON.parse(raw) as { form?: Record<string, unknown>; requestId?: unknown; source?: unknown };
    if (!p.form || typeof p.requestId !== "string" || !/^[0-9a-f-]{36}$/i.test(p.requestId)) return null;
    const s = (k: string) => typeof p.form![k] === "string" ? (p.form![k] as string).slice(0, 2000) : "";
    return { requestId: p.requestId, source: parseSearchSource(p.source), form: { title: s("title"), description: s("description"), city: s("city"), category: s("category"), startDate: s("startDate"), endDate: s("endDate") } };
  } catch { return null; }
}
export const parseRequest = (raw: unknown): RentalRequest | null => { const r = rentalRequestSchema.safeParse(raw); return r.success ? r.data : null; };

/** The exact payload (incl. UUID and source) is persisted BEFORE posting; it is only cleared on a verified outcome. */
export const pendingKey = (userId: string) => `wanted-pending:v1:${userId}`;
export function parsePending(raw: string | null): RentalRequestCreate | null {
  if (!raw) return null;
  try { const r = rentalRequestCreateSchema.safeParse(JSON.parse(raw)); return r.success ? r.data : null; } catch { return null; }
}
export type PendingState = { kind: "none" } | { kind: "pending"; payload: RentalRequestCreate } | { kind: "unreadable" };
/** Fail closed: only a truly absent value (null) means no earlier attempt; unreadable data blocks posting. */
export function readPending(raw: string | null): PendingState {
  if (raw === null) return { kind: "none" };
  const payload = parsePending(raw);
  return payload ? { kind: "pending", payload } : { kind: "unreadable" };
}
/** Only pre-write validation refusals (400 invalid_request / invalid_dates) prove nothing was created. 401/403/404/409/429/5xx never resolve an earlier ambiguous POST. */
export const isDefiniteRejection = (status: number, code: string) => status === 400 && (code === "invalid_request" || code === "invalid_dates");
/** A 2xx counts as success only if it is a valid request owned by this user that matches what was sent. */
export function verifyCreated(raw: unknown, sent: RentalRequestCreate, userId: string): RentalRequest | null {
  const c = parseRequest(raw);
  if (!c || c.owner.id !== userId) return null;
  return c.title === sent.title && c.description === sent.description && c.city === sent.city && c.startDate === sent.startDate && c.endDate === sent.endDate
    && (c.category ?? undefined) === (sent.category ?? undefined) && (c.searchSource ?? undefined) === (sent.searchSource ?? undefined) ? c : null;
}
export const formFromPayload = (p: RentalRequestCreate): WantedForm => ({ title: p.title, description: p.description, city: p.city, category: p.category ?? "", startDate: p.startDate, endDate: p.endDate });

export type SubmitDeps = {
  uid: string; payload: RentalRequestCreate; alreadyPersisted: boolean;
  post: (payload: RentalRequestCreate) => Promise<unknown>;
  getItem: (key: string) => Promise<string | null>; setItem: (key: string, value: string) => Promise<void>; removeItem: (key: string) => Promise<void>;
  /** False once the screen unmounted or the account changed: late results must not touch UI or navigation. */
  isCurrent: () => boolean;
  /** Error class check, injected so this stays free of React Native imports. */
  rejectionStatus: (error: unknown) => { status: number; code: string } | null;
};
export type SubmitOutcome =
  | { kind: "not-saved" }
  | { kind: "conflict" }
  | { kind: "stale" }
  | { kind: "posted"; created: RentalRequest; current: boolean }
  | { kind: "rejected"; message: string; current: boolean }
  | { kind: "unknown"; reason: "malformed" | "failed"; current: boolean };
/** Durable-intent submit: persist exact body first; only a verified 2xx or definite 4xx clears it. */
export async function submitWanted(d: SubmitDeps): Promise<SubmitOutcome> {
  const persisted = await persistIntent(d);
  if (persisted !== "ok") return { kind: persisted };
  // Account switched or screen unmounted during the durable write: do not dispatch. The saved intent stays frozen for the owner to retry.
  if (!d.isCurrent()) return { kind: "stale" };
  try {
    const raw = await d.post(d.payload);
    const created = verifyCreated(raw, d.payload, d.uid);
    if (!created) return { kind: "unknown", reason: "malformed", current: d.isCurrent() };
    await clearIfSame(d, d.payload).catch(() => {});
    return { kind: "posted", created, current: d.isCurrent() };
  } catch (e) {
    const info = d.rejectionStatus(e);
    if (info && isDefiniteRejection(info.status, info.code)) {
      await clearIfSame(d, d.payload, true).catch(() => {});
      return { kind: "rejected", message: e instanceof Error ? e.message : "The request was rejected.", current: d.isCurrent() };
    }
    return { kind: "unknown", reason: "failed", current: d.isCurrent() };
  }
}

/** Compare-and-delete: a late response for an old intent must never clear a newer pending intent or draft of the same account. */
async function clearIfSame(d: SubmitDeps, payload: RentalRequestCreate, pendingOnly = false): Promise<void> {
  await withAccountLock(d.uid, async () => {
    const pk = pendingKey(d.uid);
    const stored = parsePending(await d.getItem(pk));
    if (stored && stored.requestId === payload.requestId) await d.removeItem(pk);
    if (pendingOnly) return;
    const dk = draftKey(d.uid);
    const draft = parseDraft(await d.getItem(dk));
    if (draft && draft.requestId === payload.requestId) await d.removeItem(dk);
  });
}

const lockTails = new Map<string, Promise<unknown>>();
/** Serialises every read/modify/write of one account's wanted storage keys (restore, persist, save draft, compare-delete). */
export function withAccountLock<T>(uid: string, fn: () => Promise<T>): Promise<T> {
  const prev = lockTails.get(uid) ?? Promise.resolve();
  const run = prev.then(fn, fn);
  const tail = run.then(() => undefined, () => undefined);
  lockTails.set(uid, tail);
  void tail.then(() => { if (lockTails.get(uid) === tail) lockTails.delete(uid); });
  return run;
}
type StoreDeps = Pick<SubmitDeps, "uid" | "getItem" | "setItem" | "removeItem">;
/** Read the frozen intent first: refuse to write a different one, accept exactly the same one. Unreadable storage blocks. */
async function persistIntent(d: SubmitDeps): Promise<"ok" | "not-saved" | "conflict"> {
  return withAccountLock(d.uid, async () => {
    try {
      const existing = readPending(await d.getItem(pendingKey(d.uid)));
      const json = JSON.stringify(d.payload);
      if (existing.kind === "unreadable") return "not-saved";
      if (existing.kind === "pending") return JSON.stringify(existing.payload) === json ? "ok" : "conflict";
      await d.setItem(pendingKey(d.uid), json);
      return "ok";
    } catch { return "not-saved"; }
  });
}
/** Restore on mount: pending intent and draft read together under the lock. Throws if storage cannot be read (caller fails closed). */
export function loadWantedState(d: Pick<StoreDeps, "uid" | "getItem">): Promise<{ pending: PendingState; draftRaw: string | null }> {
  return withAccountLock(d.uid, async () => {
    const pending = readPending(await d.getItem(pendingKey(d.uid)));
    let draftRaw: string | null = null;
    try { draftRaw = await d.getItem(draftKey(d.uid)); } catch { draftRaw = null; }
    return { pending, draftRaw };
  });
}
/** Draft writes never run while a frozen intent exists and never resurrect a cleared one. */
export function saveDraftLocked(d: StoreDeps, json: string | null): Promise<void> {
  return withAccountLock(d.uid, async () => {
    if (readPending(await d.getItem(pendingKey(d.uid))).kind !== "none") return;
    if (json === null) await d.removeItem(draftKey(d.uid)); else await d.setItem(draftKey(d.uid), json);
  });
}
