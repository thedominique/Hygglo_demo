import { z } from "zod";
import {
  bookingPaymentChallengeInspectSchema, bookingPaymentChallengeResolveSchema, bookingPaymentChallengeSchema, bookingPaymentChallengeMintSchema,
  bookingPaymentBankidStartSchema, bookingPaymentBankidCollectSchema, bookingPaymentBankidCancelSchema, bookingPaymentBankidStartResponseSchema,
  demandQuerySchema, demandResponseSchema, demandSignalRequestSchema, demandSignalResponseSchema,
  profileLocationSchema, profileLocationUpdateSchema, listingProvenanceSummarySchema,
  availabilitySchema, testRunsResponseSchema, bookingSchema, bookingsResponseSchema, conversationSchema,
  conversationsResponseSchema, listingSchema, messageSchema,
  messagesResponseSchema, sessionResponseSchema, rentalRequestsResponseSchema,
  rentalRequestSchema, rentalRepliesResponseSchema, rentalReplySchema, rentalInboxSchema,
  walletResponseSchema, walletPayoutSchema, notificationsResponseSchema, searchAssistResponseSchema, recommendationsResponseSchema, catalogueQuerySchema, catalogueResponseSchema, recommendationImpressionsRequestSchema, recommendationImpressionsResponseSchema, recommendationStatsSchema,
} from "@demo/contracts";

import { bankidBindingCookie, bankidClientIp, validBankidSetCookie, type BankidProxyConfig } from "./bankid-proxy";

export type MarketProxyDeps = BankidProxyConfig & { baseUrl: string; fetcher?: typeof fetch };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HEADERS = { "Cache-Control": "no-store", "Content-Type": "application/json", Vary: "Cookie, Origin, X-Demo-Expected-User, X-Demo-Expected-User-Id" };
const suggestionSchema = z.object({ description: z.string().min(1).max(2000), category: z.string().min(1).max(64), dailyPriceSek: z.number().int().min(1).max(10000), source: z.enum(["title", "vision"]), suggestionReceipt: z.string().uuid().optional() });
function json(body: unknown, status = 200, cookie?: string): Response {
  const headers = new Headers(HEADERS);
  if (cookie && (cookie.startsWith("demo_session=") || validBankidSetCookie(cookie))) headers.set("Set-Cookie", cookie);
  return new Response(JSON.stringify(body), { status, headers });
}
function error(status: number, code: string, message: string) { return json({ error: { code, message } }, status); }
/** Account deletion names the user who confirmed it; the API refuses it for any other session identity. */
export const EXPECTED_USER_HEADER = "X-Demo-Expected-User";
const OUTCOME_USER_HEADER = "X-Demo-Expected-User-Id";
const outcomePath = (path: string[]) => path.length === 1 && ["recommendation-impressions", "recommendation-stats", "demand-signals", "listing-provenance-summary"].includes(path[0]!);
function accountDeletion(path: string[]): boolean { return path.length === 2 && path[0] === "auth" && path[1] === "account"; }
/** Owner listing removal and own-account deletion: exact DELETE, no query, no body. */
export function removalPath(path: string[]): boolean {
  return (path.length === 2 && path[0] === "auth" && path[1] === "account") || (path.length === 2 && path[0] === "listings" && UUID.test(path[1]!));
}
function photoPath(path: string[]): boolean {
  return path[0] === "listings" && UUID.test(path[1] ?? "") && ((path.length === 3 && path[2] === "photo") || (path.length === 4 && path[2] === "photos" && /^[0-4]$/.test(path[3]!)));
}

/** Each operation and query is enumerated; never proxy an arbitrary URL. */
export function marketPathAllowed(path: string[], method: string): boolean {
  if (path.length === 1 && ["catalogue", "my-listings", "demand", "listing-provenance-summary"].includes(path[0]!)) return method === "GET";
  if (path.length === 1 && path[0] === "test-runs") return method === "GET";
  if (path.length === 1 && path[0] === "demand-signals") return method === "POST";
  if (path.length === 1 && path[0] === "profile-location") return method === "GET" || method === "PUT";
  if (path.length === 2 && path[0] === "search") return (path[1] === "config" && method === "GET") || (path[1] === "assist" && method === "POST");
  if (removalPath(path)) return method === "DELETE";
  if (path.length === 2 && path[0] === "auth") return (path[1] === "session" && method === "GET") || (["login", "logout", "register"].includes(path[1]!) && method === "POST");
  if (photoPath(path)) return method === "GET" || method === "HEAD";
  if (path.length === 3 && path[0] === "listings" && UUID.test(path[1]!) && path[2] === "availability") return method === "GET";
  if (path.length === 3 && path[0] === "listings" && UUID.test(path[1]!) && path[2] === "edit") return method === "GET" || method === "PUT";
  if (path[0] === "listings" && (path.length === 1 || (path.length === 2 && path[1] === "suggestions"))) return method === "POST";
  if (path.length === 2 && path[0] === "booking-payment-challenges" && ["inspect", "resolve"].includes(path[1]!)) return method === "POST";
  if (path.length === 3 && path[0] === "booking-payment-challenges" && path[1] === "bankid" && ["start", "collect", "cancel"].includes(path[2]!)) return method === "POST";
  if (path.length === 3 && path[0] === "bookings" && UUID.test(path[1]!) && path[2] === "payment-challenge") return method === "POST";
  if (path.length === 1 && path[0] === "bookings") return ["GET", "POST"].includes(method);
  if (path.length === 2 && path[0] === "bookings" && UUID.test(path[1]!)) return method === "GET";
  if (path.length === 3 && path[0] === "bookings" && UUID.test(path[1]!) && ["cancel", "cancel-payment", "approve", "decline", "complete", "replace"].includes(path[2]!)) return method === "POST";
  if (path.length === 1 && ["recommendations", "recommendation-stats"].includes(path[0]!)) return method === "GET";
  if (path.length === 1 && path[0] === "recommendation-impressions") return method === "POST";
  if (path.length === 1 && path[0] === "notifications") return method === "GET";
  if (path.length === 3 && path[0] === "notifications" && UUID.test(path[1]!) && path[2] === "read") return method === "POST";
  if (path.length === 1 && path[0] === "wallet") return method === "GET";
  if (path[0] === "wallet" && path[1] === "payouts") return (path.length === 2 && method === "POST") || (path.length === 3 && UUID.test(path[2]!) && method === "GET");
  if (path[0] === "rental-requests") return (path.length === 1 && ["GET", "POST"].includes(method)) || (path.length === 2 && UUID.test(path[1]!) && method === "GET");
  // Favourites are retired: legacy rows stay stored privately, but no favourite route is proxied.
  // Chat and wanted-request reply data remain stored, but are not exposed by this demo UI.
  return false;
}
function allowedQuery(request: Request, path: string[]): URLSearchParams | null {
  const input = new URL(request.url).searchParams;
  const output = new URLSearchParams();
  if (path.length === 1 && ["catalogue", "my-listings"].includes(path[0]!)) {
    if (request.method !== "GET" || [...input.keys()].some((key) => input.getAll(key).length !== 1)) return null;
    const parsed = catalogueQuerySchema.safeParse(Object.fromEntries(input));
    if (!parsed.success) return null;
    for (const [key, value] of Object.entries(parsed.data)) if (value !== "") output.set(key, String(value));
    return output;
  }
  if (path.length === 1 && path[0] === "demand") {
    if ([...input.keys()].some((key) => input.getAll(key).length !== 1)) return null;
    const parsed = demandQuerySchema.safeParse(Object.fromEntries(input));
    if (!parsed.success) return null;
    for (const [key, value] of Object.entries(parsed.data)) output.set(key, String(value));
    return output;
  }
  for (const key of input.keys()) {
    if (input.getAll(key).length !== 1 || request.method !== "GET") return null;
    const value = input.get(key)!;
    if (path[0] === "rental-requests" && path.length === 1 && ["q", "city"].includes(key) && value.length <= 100 && !value.includes("\0")) output.set(key, value);
    else if (path[0] === "rental-requests" && path.length === 3 && path[2] === "replies" && key === "threadId" && UUID.test(value)) output.set(key, value);
    else return null;
  }
  return output;
}

class BodyLimitError extends Error {}
async function readBytes(stream: ReadableStream<Uint8Array> | null, max: number): Promise<Uint8Array<ArrayBuffer>> {
  if (!stream) return new Uint8Array(0);
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > max) { await reader.cancel(); throw new BodyLimitError(); }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  return bytes;
}
async function readLimited(stream: ReadableStream<Uint8Array> | null, max: number): Promise<string> {
  return new TextDecoder().decode(await readBytes(stream, max));
}
const TEST_RUN_MAX_BYTES = 768 * 1024;
function validatedPayload(path: string[], method: string, payload: unknown): unknown {
  if (path[0] === "test-runs") {
    const parsed = testRunsResponseSchema.parse(payload);
    for (const run of [parsed.latest, parsed.lastFinished]) if (run && new TextEncoder().encode(JSON.stringify(run)).byteLength > TEST_RUN_MAX_BYTES) throw new Error();
    return parsed;
  }
  if (path[0] === "demand") return demandResponseSchema.parse(payload);
  if (path[0] === "demand-signals") return demandSignalResponseSchema.parse(payload);
  if (path[0] === "profile-location") return profileLocationSchema.parse(payload);
  if (path[0] === "listing-provenance-summary") return listingProvenanceSummarySchema.parse(payload);
  if (path[0] === "catalogue" || path[0] === "my-listings") return catalogueResponseSchema.parse(payload);
  if (path[0] === "recommendations") return recommendationsResponseSchema.parse(payload);
  if (path[0] === "recommendation-impressions") return recommendationImpressionsResponseSchema.parse(payload);
  if (path[0] === "recommendation-stats") return recommendationStatsSchema.parse(payload);
  if (path[0] === "search") return path[1] === "config" ? z.object({ aiAvailable: z.boolean() }).strict().parse(payload) : searchAssistResponseSchema.parse(payload);
  if (removalPath(path)) {
    if (typeof payload !== "object" || payload === null || Array.isArray(payload) || Object.keys(payload).length !== 1 || (payload as { ok?: unknown }).ok !== true) throw new Error();
    return { ok: true };
  }
  if (path[0] === "auth") {
    if (path[1] === "logout") { if ((payload as { ok?: unknown } | null)?.ok !== true) throw new Error(); return { ok: true }; }
    return sessionResponseSchema.parse(payload);
  }
  if (path[0] === "listings") {
    if (path[2] === "availability") return availabilitySchema.parse(payload);
    return path[1] === "suggestions" ? suggestionSchema.parse(payload) : listingSchema.parse(payload);
  }
  if (path[0] === "booking-payment-challenges") return path[2] === "start" ? bookingPaymentBankidStartResponseSchema.parse(payload) : bookingPaymentChallengeSchema.parse(payload);
  if (path[0] === "bookings" && path[2] === "payment-challenge") return bookingPaymentChallengeMintSchema.parse(payload);
  if (path[0] === "bookings") return method === "GET" && path.length === 1 ? bookingsResponseSchema.parse(payload) : bookingSchema.parse(payload);
  if (path[0] === "notifications") {
    if (method === "GET") return notificationsResponseSchema.parse(payload);
    if ((payload as { ok?: unknown } | null)?.ok !== true) throw new Error();
    return { ok: true };
  }
  if (path[0] === "wallet") return path.length === 1 ? walletResponseSchema.parse(payload) : walletPayoutSchema.parse(payload);
  if (path[0] === "my-rental-requests") return rentalInboxSchema.parse(payload);
  if (path[0] === "rental-requests") {
    if (path[2] === "replies") return method === "GET" ? rentalRepliesResponseSchema.parse(payload) : rentalReplySchema.parse(payload);
    return path.length === 1 && method === "GET" ? rentalRequestsResponseSchema.parse(payload) : rentalRequestSchema.parse(payload);
  }
  if (path.length === 3 && path[2] === "read") {
    if ((payload as { ok?: unknown } | null)?.ok !== true) throw new Error();
    return { ok: true };
  }
  if (path.length === 3) return method === "GET" ? messagesResponseSchema.parse(payload) : messageSchema.parse(payload);
  return method === "GET" ? conversationsResponseSchema.parse(payload) : conversationSchema.parse(payload);
}

/** Pin browser writes to one exact origin; proxy/Host headers never expand trust. */
export function marketOriginAllowed(request: Request, publicOrigin?: string): boolean {
  try {
    const allowed = publicOrigin ?? new URL(request.url).origin;
    const url = new URL(allowed);
    if (!["http:", "https:"].includes(url.protocol) || url.origin !== allowed) return false;
    return request.headers.get("origin") === allowed;
  } catch { return false; }
}

export async function handleMarketProxy(request: Request, path: string[], deps: MarketProxyDeps): Promise<Response> {
  const method = request.method.toUpperCase();
  if (!marketPathAllowed(path, method)) return error(404, "not_found", "Unknown demo operation.");
  const query = allowedQuery(request, path);
  if (!query) return error(400, "invalid_query", "Unsupported or invalid query parameters.");
  const write = !["GET", "HEAD"].includes(method);
  const photo = photoPath(path);
  const removal = removalPath(path);
  if (write) {
    if (!marketOriginAllowed(request, deps.publicOrigin)) return error(403, "forbidden_origin", "Only requests from this demo website are allowed.");
    if (!removal && !(request.headers.get("content-type") ?? "").toLowerCase().startsWith("application/json")) return error(415, "unsupported_media_type", "Send application/json.");
  }
  let body: string | undefined;
  const expectedUser = request.headers.get(EXPECTED_USER_HEADER);
  const replace = method === "POST" && path[0] === "bookings" && path[2] === "replace";
  const bookingIdentity = path[0] === "bookings" && (replace || path[2] === "cancel-payment" || path[2] === "payment-challenge" || expectedUser !== null);
  if (bookingIdentity && !UUID.test(expectedUser ?? "")) return error(400, "invalid_expected_user", "Refresh the current account before managing your request.");
  if (accountDeletion(path) && !UUID.test(expectedUser ?? "")) return error(400, "invalid_expected_user", "Confirm the current account before deleting it.");
  if (path[0] === "profile-location" && !UUID.test(expectedUser ?? "")) return error(400, "invalid_expected_user", "Refresh the current account before managing your city.");
  const outcomeUser = request.headers.get(OUTCOME_USER_HEADER);
  if (outcomePath(path) && !UUID.test(outcomeUser ?? "")) return error(400, "invalid_expected_user", "Refresh the current account before continuing.");
  if (removal) {
    try { await readLimited(request.body, 0); }
    catch { return error(400, "unexpected_body", "This request takes no body."); }
  } else if (write) {
    const limit = path[0] === "listings" ? 7 * 1024 * 1024 : path[0] === "profile-location" ? 1024 : ["recommendation-impressions", "demand-signals"].includes(path[0]!) ? 4096 : 8192;
    try { body = await readLimited(request.body, limit); JSON.parse(body); }
    catch (err) { return err instanceof BodyLimitError ? error(413, "body_too_large", "The request is too large.") : error(400, "invalid_json", "Send valid JSON."); }
    if (path[0] === "booking-payment-challenges") {
      const schema = path[1] === "inspect" ? bookingPaymentChallengeInspectSchema : path[1] === "resolve" ? bookingPaymentChallengeResolveSchema : path[2] === "start" ? bookingPaymentBankidStartSchema : path[2] === "collect" ? bookingPaymentBankidCollectSchema : bookingPaymentBankidCancelSchema;
      if (!schema.safeParse(JSON.parse(body)).success) return error(400, "invalid_request", "Invalid simulator request.");
    }
    if (path[0] === "bookings" && ["payment-challenge", "cancel-payment"].includes(path[2] ?? "") && !z.object({}).strict().safeParse(JSON.parse(body)).success) return error(400, "invalid_request", "Invalid simulator request.");
    if (path[0] === "demand-signals" && !demandSignalRequestSchema.safeParse(JSON.parse(body)).success) return error(400, "invalid_request", "Invalid search observation.");
    if (path[0] === "profile-location" && !profileLocationUpdateSchema.safeParse(JSON.parse(body)).success) return error(400, "invalid_request", "Choose a city or clear it.");
    if (path[0] === "recommendation-impressions" && !recommendationImpressionsRequestSchema.safeParse(JSON.parse(body)).success) {
      return error(400, "invalid_request", "Invalid impression report.");
    }
  }
  try {
    const base = new URL(deps.baseUrl);
    if (!["http:", "https:"].includes(base.protocol) || base.username || base.password || base.search || base.hash) throw new Error("Invalid API configuration");
    base.pathname = `${base.pathname.replace(/\/$/, "")}/v1/${path.map(encodeURIComponent).join("/")}`;
    base.search = query.toString();
    const headers = new Headers({ Accept: photo ? "image/jpeg" : "application/json" });
    // The browser origin was checked above. This is a trusted server-to-server
    // hop, not a browser request from the API's independently configured origin.
    if (write && !removal) headers.set("Content-Type", "application/json");
    if (accountDeletion(path) || path[0] === "profile-location" || bookingIdentity) headers.set(EXPECTED_USER_HEADER, expectedUser!.toLowerCase());
    if (outcomePath(path)) headers.set(OUTCOME_USER_HEADER, outcomeUser!.toLowerCase());
    const cookies = (request.headers.get("cookie") ?? "").split(";").map((part) => part.trim()).filter((part) => /^demo_session=[A-Za-z0-9_-]{32,512}$/.test(part));
    if (!photo && path[0] !== "search" && path[0] !== "test-runs" && path[0] !== "booking-payment-challenges" && cookies.length === 1) headers.set("Cookie", cookies[0]!);
    if (path[0] === "booking-payment-challenges") {
      const ip = bankidClientIp(request, deps);
      const key = deps.apiKey && deps.apiKey.length >= 32 ? deps.apiKey : null;
      // Anonymous legacy token inspection/resolution stays available without configuration.
      // New BankID operations and nonce return inspection fail closed at this hop.
      if ((path[1] === "bankid" || (body && "returnNonce" in JSON.parse(body))) && (!ip || !key)) return error(503, "bankid_unavailable", "BankID TEST is unavailable on this connection. Return to the original checkout tab.");
      if (key && ip) { headers.set("X-Demo-Api-Key", key); headers.set("X-Demo-BankID-Client-IP", ip); }
      const binding = bankidBindingCookie(request.headers.get("cookie"));
      const hasBinding = (request.headers.get("cookie") ?? "").split(";").some(part => part.trim().split("=", 1)[0] === "__Host-demo_bankid");
      if (!binding && (hasBinding || (body && "returnNonce" in JSON.parse(body)))) return error(403, "bankid_binding_required", "Return to the original checkout tab. This browser cannot recover that verification.");
      if (binding) headers.set("Cookie", binding);
    }
    const response = await (deps.fetcher ?? fetch)(base, { method, headers, body, cache: "no-store", redirect: "error", signal: AbortSignal.timeout(12000) });
    if (photo && response.ok) {
      if (response.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() !== "image/jpeg") return error(502, "invalid_response", "The demo service returned an invalid photo.");
      const bytes = method === "HEAD" ? null : await readBytes(response.body, 1_100_000);
      return new Response(bytes, { status: 200, headers: { "Content-Type": "image/jpeg", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", "Content-Disposition": "inline" } });
    }
    const payload: unknown = JSON.parse(await readLimited(response.body, path[0] === "test-runs" ? 2 * 1024 * 1024 : 512_000));
    if (path[0] === "test-runs" && !response.ok) return error(502, "upstream_error", "Test progress is temporarily unavailable.");
    if (!response.ok) {
      const detail = (payload as { error?: { code?: unknown; message?: unknown } } | null)?.error;
      if ([400, 401, 403, 404, 409, 410, 413, 415, 422, 429, 503].includes(response.status) && typeof detail?.code === "string" && typeof detail.message === "string") {
        const bankidErrors: Record<string, string> = {
          bankid_unavailable: "BankID TEST is unavailable. Your verification choice has not changed.",
          identity_required: "Complete BankID TEST verification before choosing a simulator result.",
          bankid_binding_required: "Return to the original checkout tab. This browser cannot recover that verification.",
          bankid_proxy_required: "BankID TEST is unavailable on this connection. Return to the original checkout tab.",
        };
        if (path[0] === "booking-payment-challenges" && Object.hasOwn(bankidErrors, detail.code)) return error(response.status, detail.code, bankidErrors[detail.code]!);
        return path[0] === "booking-payment-challenges" ? error(response.status, "simulator_request_failed", response.status === 410 ? "This simulator link has expired. Return to checkout for a new link." : "The simulator request could not be completed. Check its status before retrying.") : error(response.status, detail.code.slice(0, 64), detail.message.slice(0, 300));
      }
      return error(502, "upstream_error", "The demo service could not complete the request.");
    }
    let result: unknown;
    try {
      result = validatedPayload(path, method, payload);
      if (path[0] === "listings" && path[2] === "availability" && (result as { bankidTestAvailable?: boolean }).bankidTestAvailable === true && (!bankidClientIp(request, deps) || !deps.apiKey || deps.apiKey.length < 32)) {
        result = { ...(result as object), bankidTestAvailable: false };
      }
    }
    catch { return error(502, "invalid_response", "The demo service returned an invalid response."); }
    // A late account-deletion answer must never touch whichever session the browser holds by then.
    const cookie = path[0] === "auth" && !accountDeletion(path) ? response.headers.get("set-cookie") ?? undefined
      : path[0] === "booking-payment-challenges" && path[2] === "start" ? validBankidSetCookie(response.headers.get("set-cookie")) ?? undefined : undefined;
    return json(result, response.status, cookie);
  } catch {
    return error(write ? 504 : 503, write ? "request_uncertain" : "service_unavailable", write
      ? "The response was interrupted. Refresh to check the result before retrying."
      : "The demo service is temporarily unavailable. Please try again.");
  }
}
