import { bookingPaymentBankidStartResponseSchema, bookingPaymentChallengeSchema, type BookingPaymentChallenge } from "@demo/contracts";

export type PhoneCredential = { token: string; returnNonce?: never } | { returnNonce: string; token?: never };
export type PhoneAction = "inspect" | "resolve" | "bankid/start" | "bankid/collect" | "bankid/cancel";
export function phoneCredentialFromFragment(hash: string): PhoneCredential | null {
  const params = new URLSearchParams(hash.replace(/^#/, ""));
  if ([...params.keys()].length !== 1) return null;
  const token = params.get("token"), nonce = params.get("bankidNonce");
  if (token && /^[a-f0-9]{64}$/.test(token)) return { token };
  if (nonce && /^[a-f0-9]{64}$/.test(nonce)) return { returnNonce: nonce };
  return null;
}
export function identityAllowsSimulation(state: BookingPaymentChallenge): boolean {
  return state.status === "waiting" && (!state.identity || state.identity.status === "verified");
}
/** Inspect first (including app returns), and inspect again once MSS was chosen.
 * Collect only advances a known active identity order, never a payment result.
 */
export function phonePollAction(state: BookingPaymentChallenge | null): "inspect" | "bankid/collect" {
  return state?.status === "waiting" && state.identity && ["starting", "pending", "unknown"].includes(state.identity.status) ? "bankid/collect" : "inspect";
}
/** Browser errors are a fixed allowlist too: never echo provider/person/order details. */
function phoneError(status: number, code: unknown): string {
  if (code === "bankid_binding_required") return "Return to the original checkout tab. This browser cannot recover that BankID TEST verification. Do not start another payment.";
  if (code === "bankid_unavailable" || code === "bankid_proxy_required") return "BankID TEST is unavailable on this connection. Return to the original checkout tab; your verification choice has not changed.";
  if (code === "identity_required") return "Complete BankID TEST verification before choosing a simulator result.";
  return [404, 410].includes(status) ? "This simulator link is invalid or expired. Return to the original checkout to check status or refresh its QR code." : "The server could not confirm the result. Check status before retrying; no payment is assumed.";
}
export async function phoneRequest(action: PhoneAction, credential: PhoneCredential, signal: AbortSignal, scenario?: "success" | "error", fetcher: typeof fetch = fetch) {
  if (action === "bankid/start" && !("token" in credential)) throw new Error("Return to the original checkout tab to start BankID TEST.");
  const response = await fetcher(`/api/market/booking-payment-challenges/${action}`, {
    method: "POST", credentials: "same-origin", cache: "no-store", referrerPolicy: "no-referrer", signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]),
    headers: { "Content-Type": "application/json", Accept: "application/json" }, body: JSON.stringify({ ...credential, ...(scenario ? { scenario } : {}) }),
  });
  const payload: unknown = await response.json();
  if (!response.ok) throw new Error(phoneError(response.status, (payload as { error?: { code?: unknown } } | null)?.error?.code));
  return action === "bankid/start" ? bookingPaymentBankidStartResponseSchema.parse(payload) : bookingPaymentChallengeSchema.parse(payload);
}
