/** Public, shared demo API. Overridable at bundle time with EXPO_PUBLIC_API_BASE_URL. */
export const DEFAULT_API_BASE_URL = "https://dominique-hygglo-demo-api.fly.dev";

/**
 * Normalise an API base URL. Only http(s) origins (with optional path) are accepted;
 * anything else falls back to the public default so a typo cannot point the app at
 * an unexpected scheme. Credentials in the URL are rejected: EXPO_PUBLIC values ship
 * inside the app bundle and must never contain secrets.
 */
export function resolveApiBaseUrl(raw: string | undefined, fallback = DEFAULT_API_BASE_URL): string {
  const value = raw?.trim();
  if (!value) return fallback;
  const match = /^(https?):\/\/([^/?#]+)(\/[^?#]*)?$/i.exec(value);
  if (!match || match[2].includes("@")) return fallback;
  return `${match[1].toLowerCase()}://${match[2]}${(match[3] ?? "").replace(/\/+$/, "")}`;
}

// Expo inlines EXPO_PUBLIC_* only for static `process.env.NAME` member access.
export const API_BASE_URL = resolveApiBaseUrl(process.env.EXPO_PUBLIC_API_BASE_URL);

/** Public website hosting the phone-side Merchant Swish Simulator page (/pay). */
export const DEFAULT_WEB_BASE_URL = "https://dominique-hygglo-demo.fly.dev";
export const WEB_BASE_URL = resolveApiBaseUrl(process.env.EXPO_PUBLIC_WEB_BASE_URL, DEFAULT_WEB_BASE_URL);
