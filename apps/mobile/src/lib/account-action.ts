export type AccountActionOptions = { method: "POST" | "PUT" | "DELETE"; body?: unknown; expectedUserId: string; signal: AbortSignal };
export type AccountActionTransport = (path: string, options: AccountActionOptions) => Promise<unknown>;

/** Check both sides of an awaited mutation; stale success must never update a different account. */
export async function performAccountAction({ path, userId, method, body, signal, isCurrent, request, parse }: {
  path: string; userId: string; method: AccountActionOptions["method"]; body?: unknown; signal: AbortSignal;
  isCurrent: () => boolean; request: AccountActionTransport; parse?: (raw: unknown) => unknown;
}): Promise<boolean> {
  if (signal.aborted || !isCurrent()) return false;
  const result = await request(path, { method, body, expectedUserId: userId, signal });
  if (signal.aborted || !isCurrent()) return false;
  if (parse) parse(result);
  return true;
}
