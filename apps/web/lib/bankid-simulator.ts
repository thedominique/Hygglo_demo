import type { PaymentChallenge } from "./payment-challenge";

export type DemoPaymentOutcome = "success" | "error";

/** A local demo screen is never identity proof, nor a substitute for a server identity gate. */
export function canShowBankidSimulator(state: PaymentChallenge | null, submitted: DemoPaymentOutcome | null): boolean {
  return state?.status === "waiting" && !state.identity && state.scenario === null && submitted === null;
}
