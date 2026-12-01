import { swishConfigSchema, swishCreateSchema, swishTransactionSchema } from "@demo/contracts";

/** Server-side Swish proxy logic. Pure of Next/env so it can be unit tested. Never imported by client code. */
// Allow a sleeping Fly database to wake before the bounded Swish API call.
export const SWISH_TIMEOUT_MS = 55000;
export const MAX_BODY_BYTES = 2048;
const MAX_UPSTREAM_BYTES = 65536;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface ProxyDeps {
  baseUrl: string;
  apiKey: string | undefined;
  fetcher?: typeof fetch;
}

const HEADERS = { "Cache-Control": "no-store", "Content-Type": "application/json" };

function json(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), { status, headers: HEADERS });
}

export function errorResponse(status: number, code: string, message: string): Response {
  return json({ error: { code, message } }, status);
}

export function proxyDepsFromEnv(): ProxyDeps {
  return { baseUrl: process.env.API_BASE_URL ?? "http://127.0.0.1:4000", apiKey: process.env.DEMO_API_KEY };
}

function upstreamUrl(base: string, path: string): URL {
  const url = new URL(base);
  url.pathname = `${url.pathname.replace(/\/+$/, "")}${path}`;
  url.search = "";
  url.hash = "";
  return url;
}

/** Cross-origin browser POSTs are refused. Origin is compared with the request's own origin only. */
export function isSameOrigin(request: Request): boolean {
  const origin = request.headers.get("origin");
  if (origin === null) return true;
  if (request.headers.get("sec-fetch-site") === "same-origin") return true;
  try { return origin === new URL(request.url).origin; } catch { return false; }
}

async function upstream(deps: ProxyDeps, path: string, init: RequestInit): Promise<{ status: number; body: unknown } | "failed"> {
  try {
    const res = await (deps.fetcher ?? fetch)(upstreamUrl(deps.baseUrl, path), {
      ...init, cache: "no-store", redirect: "error", signal: AbortSignal.timeout(SWISH_TIMEOUT_MS),
    });
    const text = await res.text();
    if (text.length > MAX_UPSTREAM_BYTES) return { status: res.status, body: null };
    try { return { status: res.status, body: JSON.parse(text) }; } catch { return { status: res.status, body: null }; }
  } catch {
    return "failed";
  }
}

const RELAYED_ERRORS = new Set([400, 404, 409, 429, 503]);

function relayError(result: { status: number; body: unknown }): Response {
  const error = (result.body as { error?: { code?: unknown; message?: unknown } } | null)?.error;
  if (RELAYED_ERRORS.has(result.status) && typeof error?.code === "string" && typeof error.message === "string") {
    return errorResponse(result.status, error.code.slice(0, 64), error.message.slice(0, 300));
  }
  if (result.status === 401 || result.status === 403) {
    return errorResponse(502, "upstream_auth", "The test lab is not authorised to reach the payment service.");
  }
  return errorResponse(502, "upstream_error", "The Swish test service returned an unexpected response.");
}

export async function handleConfig(deps: ProxyDeps): Promise<Response> {
  const result = await upstream(deps, "/v1/swish/config", { method: "GET", headers: { Accept: "application/json" } });
  if (result === "failed") return errorResponse(502, "upstream_unavailable", "The Swish test service is unreachable.");
  const parsed = swishConfigSchema.safeParse(result.body);
  if (result.status !== 200 || !parsed.success) return relayError(result);
  if (!deps.apiKey) {
    return json({ ...parsed.data, available: false, reason: "The web server has no DEMO_API_KEY configured, so test transactions are disabled." }, 200);
  }
  return json(parsed.data, 200);
}

export async function handleCreate(request: Request, deps: ProxyDeps): Promise<Response> {
  if (!isSameOrigin(request)) return errorResponse(403, "forbidden_origin", "Cross-origin requests are not allowed.");
  if (!deps.apiKey) return errorResponse(503, "not_configured", "Swish test transactions are disabled: the server has no API key.");
  if (!(request.headers.get("content-type") ?? "").toLowerCase().startsWith("application/json")) {
    return errorResponse(415, "unsupported_media_type", "Send application/json.");
  }
  let raw: string;
  try { raw = await request.text(); } catch { return errorResponse(400, "invalid_request", "The request body could not be read."); }
  if (raw.length > MAX_BODY_BYTES) return errorResponse(413, "payload_too_large", "The request body is too large.");
  let data: unknown;
  try { data = JSON.parse(raw); } catch { return errorResponse(400, "invalid_request", "The request body is not valid JSON."); }
  const input = swishCreateSchema.safeParse(data);
  if (!input.success) return errorResponse(400, "invalid_request", "Check kind, scenario, requestId and an amount of at least 0.01 SEK within the supported numeric range.");
  const result = await upstream(deps, "/v1/swish/transactions", {
    method: "POST",
    headers: { Accept: "application/json", "Content-Type": "application/json", "X-Demo-Api-Key": deps.apiKey },
    body: JSON.stringify(input.data),
  });
  if (result === "failed") {
    return errorResponse(504, "upstream_unknown", "No answer was received. The request may have been recorded; retry with the same request id or check its status.");
  }
  const tx = swishTransactionSchema.safeParse(result.body);
  if (tx.success && result.status >= 200 && result.status < 300) return json(tx.data, 200);
  return relayError(result);
}

export async function handleGet(id: string, deps: ProxyDeps): Promise<Response> {
  if (!UUID.test(id)) return errorResponse(400, "invalid_id", "The transaction id is not valid.");
  if (!deps.apiKey) return errorResponse(503, "not_configured", "Swish test transactions are disabled: the server has no API key.");
  const result = await upstream(deps, `/v1/swish/transactions/${id.toLowerCase()}`, {
    method: "GET", headers: { Accept: "application/json", "X-Demo-Api-Key": deps.apiKey },
  });
  if (result === "failed") return errorResponse(504, "upstream_unknown", "The status could not be retrieved. Try again shortly.");
  const tx = swishTransactionSchema.safeParse(result.body);
  if (tx.success && result.status === 200) return json(tx.data, 200);
  return relayError(result);
}
