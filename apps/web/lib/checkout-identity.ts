/** Identity policy is a reviewed choice, never inferred from availability or an old booking. */
export function checkoutIdentity(optedIn: boolean, useBalance: boolean, available: boolean): { paymentIdentity?: "bankid-test" } {
  if (!optedIn) return {};
  if (useBalance) throw new Error("BankID TEST verification is only available with Swish. Review your payment method.");
  if (!available) throw new Error("BankID TEST is no longer available. Review your verification choice before paying.");
  return { paymentIdentity: "bankid-test" };
}
export const BANKID_TEST_LABEL = "Verify with BankID (test)";
export const BANKID_TEST_DETAIL = "Requires an issued test identity and a configured BankID test app. Never enter a BankID PIN on this website. No real money moves.";
