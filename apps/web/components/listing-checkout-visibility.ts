export type WalletVisibility = { showCheckbox: boolean; showContribution: boolean; showRetry: boolean };

// balanceOre null = unknown/loading/error: never treated as zero. requestWalletOre is the
// wallet amount of an already-saved request, which must stay visible.
export function walletVisibility(signedIn: boolean, balanceOre: number | null, requestWalletOre: number | null, useBalance: boolean): WalletVisibility {
  const saved = (requestWalletOre ?? 0) > 0;
  const hasCredit = balanceOre !== null && balanceOre > 0;
  return {
    showCheckbox: signedIn && (hasCredit || saved || (useBalance && balanceOre === null && requestWalletOre !== null)),
    showContribution: saved || (hasCredit && useBalance),
    showRetry: signedIn && balanceOre === null && !saved,
  };
}

export function showWalletUsedRow(walletAppliedOre: number): boolean { return walletAppliedOre > 0; }
