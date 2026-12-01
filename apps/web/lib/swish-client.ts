import { swishConfigSchema, swishTransactionSchema, type SwishConfig, type SwishCreate, type SwishTransaction } from "@demo/contracts";

export type ClientFailure = { ok: false; code: string; message: string; ambiguous: boolean };
export type ClientResult<T> = { ok: true; value: T } | ClientFailure;

async function readJson(res: Response): Promise<unknown> {
  try { return await res.json(); } catch { return null; }
}

function failure(body: unknown, status: number): ClientFailure {
  const error = (body as { error?: { code?: unknown; message?: unknown } } | null)?.error;
  const code = typeof error?.code === "string" ? error.code : "bad_response";
  const message = typeof error?.message === "string" ? error.message : "The Swish test service returned an unexpected response.";
  // 5xx/timeouts mean the backend may or may not have recorded the request.
  return { ok: false, code, message, ambiguous: status >= 500 };
}

export async function fetchConfig(signal?: AbortSignal): Promise<ClientResult<SwishConfig>> {
  try {
    const res = await fetch("/api/swish/config", { cache: "no-store", signal });
    const body = await readJson(res);
    const parsed = swishConfigSchema.safeParse(body);
    return res.ok && parsed.success ? { ok: true, value: parsed.data } : failure(body, res.status);
  } catch {
    return { ok: false, code: "network", message: "The test lab could not be reached.", ambiguous: false };
  }
}

export async function createTransaction(input: SwishCreate, signal?: AbortSignal): Promise<ClientResult<SwishTransaction>> {
  try {
    const res = await fetch("/api/swish/transactions", {
      method: "POST", cache: "no-store", signal,
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify(input),
    });
    const body = await readJson(res);
    const parsed = swishTransactionSchema.safeParse(body);
    return res.ok && parsed.success ? { ok: true, value: parsed.data } : failure(body, res.status);
  } catch {
    return { ok: false, code: "network", message: "The connection failed before a result was received. The request may or may not have been recorded.", ambiguous: true };
  }
}

export async function getTransaction(id: string, signal?: AbortSignal): Promise<ClientResult<SwishTransaction>> {
  try {
    const res = await fetch(`/api/swish/transactions/${encodeURIComponent(id)}`, { cache: "no-store", signal, headers: { Accept: "application/json" } });
    const body = await readJson(res);
    const parsed = swishTransactionSchema.safeParse(body);
    return res.ok && parsed.success ? { ok: true, value: parsed.data } : failure(body, res.status);
  } catch {
    return { ok: false, code: "network", message: "Status could not be checked.", ambiguous: true };
  }
}
