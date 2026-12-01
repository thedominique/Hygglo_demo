export class MarketApiError extends Error {
  constructor(public readonly status: number, public readonly code: string, message: string) {
    super(message);
    this.name = "MarketApiError";
  }
}

/** Only local return paths are accepted; never turn sign-in into an open redirect. */
export function safeReturnTo(value: string | null | undefined): string {
  if (!value || !value.startsWith("/") || value.startsWith("//") || /[\\\u0000-\u001f]/.test(value)) return "/account";
  try {
    const url = new URL(value, "https://demo.invalid");
    if (url.origin !== "https://demo.invalid" || url.pathname === "/login") return "/account";
    return url.pathname + url.search + url.hash;
  } catch { return "/account"; }
}

export function loginHref(returnTo: string): string {
  return `/login?next=${encodeURIComponent(safeReturnTo(returnTo))}`;
}

/** Same-origin browser requests only. Session credentials never enter JS storage. */
export async function marketRequest<T>(path: string, options: RequestInit = {}): Promise<T> {
  if (!path.startsWith("/") || path.startsWith("//") || /[\\\u0000-\u001f]/.test(path)) {
    throw new MarketApiError(400, "invalid_path", "Invalid demo request.");
  }
  const headers = new Headers(options.headers);
  headers.set("Accept", "application/json");
  if (options.body !== undefined && options.body !== null) headers.set("Content-Type", "application/json");
  const timeout = AbortSignal.timeout(10_000);
  const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
  let response: Response;
  try {
    response = await fetch(`/api/market${path}`, { ...options, headers, signal, credentials: "same-origin", cache: "no-store" });
  } catch (error) {
    if (options.signal?.aborted) throw error;
    throw new MarketApiError(0, "network_error", "The response was interrupted. Refresh to check the result before retrying.");
  }
  let payload: unknown;
  try { payload = await response.json(); } catch {
    throw new MarketApiError(response.status, "invalid_response", "The demo service returned an unreadable response.");
  }
  if (!response.ok) {
    const error = (payload as { error?: { code?: unknown; message?: unknown } } | null)?.error;
    throw new MarketApiError(response.status, typeof error?.code === "string" ? error.code : "request_failed",
      typeof error?.message === "string" ? error.message : "The demo request could not be completed.");
  }
  return payload as T;
}
