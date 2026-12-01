import { API_BASE_URL } from "./config";

export class MarketError extends Error {
  constructor(public readonly code: string, public readonly status: number, message = "The demo request could not be completed.") {
    super(message); this.name = "MarketError";
  }
}
export type MarketOptions = { method?: "GET" | "POST" | "PUT" | "DELETE"; body?: unknown; expectedUserId?: string; signal?: AbortSignal };
type Fetcher = (input: string, init?: RequestInit) => Promise<Response>;

/** Native fetch uses the platform HttpOnly cookie jar. Never extract or persist cookies in JS. */
export function createMarketRequest(fetcher: Fetcher, baseUrl = API_BASE_URL) {
  return async function request<T = unknown>(path: string, options: MarketOptions = {}): Promise<T> {
    if (!path.startsWith("/") || path.startsWith("//") || /[\\\u0000-\u0020#]/.test(path) || path.split("?")[0].split("/").some(part => part === "." || part === "..")) {
      throw new MarketError("invalid_path", 400, "Invalid demo request.");
    }
    const controller = new AbortController();
    const abort = () => controller.abort();
    if (options.signal?.aborted) controller.abort();
    options.signal?.addEventListener("abort", abort, { once: true });
    const timeout = setTimeout(abort, 15_000);
    const headers: Record<string, string> = { Accept: "application/json" };
    if (options.body !== undefined) headers["Content-Type"] = "application/json";
    if (options.expectedUserId) {
      headers["X-Demo-Expected-User"] = options.expectedUserId;
      headers["X-Demo-Expected-User-Id"] = options.expectedUserId;
    }
    try {
      const response = await fetcher(`${baseUrl}${path.startsWith("/v1/") ? path : `/v1${path}`}`, {
        method: options.method ?? "GET", headers, credentials: "include", signal: controller.signal,
        ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
      });
      let payload: unknown;
      try { payload = await response.json(); } catch { throw new MarketError("invalid_response", response.status, "The demo service returned an unreadable response."); }
      if (!response.ok) {
        const raw = (payload as { error?: { code?: unknown } } | null)?.error?.code;
        const code = typeof raw === "string" && /^[a-z0-9_-]{1,80}$/i.test(raw) ? raw : "request_failed";
        const message = response.status === 401 ? "Please sign in again to continue."
          : code === "session_changed" || code === "user_mismatch" || code === "account_changed" ? "The active demo account changed. Refresh before trying again."
          : response.status === 403 ? "This action is not available for this demo account."
          : response.status === 429 ? "Too many demo requests. Please wait and try again."
          : response.status === 409 ? "The item changed. Refresh to check its current status."
          : response.status === 400 ? "Check the entered details and try again."
          : "The demo request could not be completed. Refresh to check its status before retrying.";
        throw new MarketError(code, response.status, message);
      }
      return payload as T;
    } catch (error) {
      if (error instanceof MarketError || options.signal?.aborted) throw error;
      throw new MarketError("network_error", 0, "The response was interrupted. Refresh to check the result before retrying.");
    } finally { clearTimeout(timeout); options.signal?.removeEventListener("abort", abort); }
  };
}
export const marketRequest = createMarketRequest((input, init) => fetch(input, init));
