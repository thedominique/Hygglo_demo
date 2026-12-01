import { createHash, sign } from "node:crypto";
import https from "node:https";
import type { SwishCreate, SwishStatus } from "@demo/contracts";
import { FIXTURES, MSS_BASE_PATH, MSS_ORIGIN } from "./swishConfig.ts";
import type { SwishSettings } from "./swishConfig.ts";

export type ProviderResult = {
  status: SwishStatus;
  paymentReference: string | null;
  errorCode: string | null;
  errorMessage: string | null;
};
export type TransportResponse = { status: number; body: unknown };
export type SwishTransport = (method: "GET" | "PUT" | "POST", path: string, body?: string) => Promise<TransportResponse>;
export interface SwishProvider {
  create(input: SwishCreate, upstreamId: string, callbackUrl: string): Promise<ProviderResult>;
  get(kind: SwishCreate["kind"], upstreamId: string, amountOre: number): Promise<ProviderResult>;
}
export const unknownResult = (): ProviderResult => ({ status: "UNKNOWN", paymentReference: null, errorCode: null, errorMessage: "Simulator outcome is not yet known." });
const createdResult = (): ProviderResult => ({ status: "CREATED", paymentReference: null, errorCode: null, errorMessage: null });
const MAX_RESPONSE_BYTES = 128 * 1024;

/** Native HTTPS never follows redirects. Origin/path and TLS policy cannot be supplied by a client or environment. */
export function createSwishTransport(settings: SwishSettings): SwishTransport {
  const agent = new https.Agent({ cert: settings.cert, key: settings.key, ca: settings.ca, minVersion: "TLSv1.2", rejectUnauthorized: true, keepAlive: true, maxSockets: 5 });
  return (method, path, body) => new Promise((resolve, reject) => {
    if (!/^\/api\/(?:v2\/paymentrequests|v1\/(?:paymentrequests|payouts))(?:\/[A-F0-9]{32})?$/.test(path)) {
      reject(new Error("Invalid simulator path")); return;
    }
    const req = https.request(`${MSS_ORIGIN}${MSS_BASE_PATH}${path}`, {
      method, agent, rejectUnauthorized: true, minVersion: "TLSv1.2",
      headers: { accept: "application/json", ...(body === undefined ? {} : { "content-type": "application/json", "content-length": Buffer.byteLength(body) }) },
    }, (res) => {
      const chunks: Buffer[] = [];
      let bytes = 0;
      res.on("data", (chunk: Buffer) => {
        bytes += chunk.length;
        if (bytes > MAX_RESPONSE_BYTES) { res.destroy(new Error("Simulator response exceeded limit")); return; }
        chunks.push(chunk);
      });
      res.on("error", () => { clearTimeout(deadline); reject(new Error("Simulator response failed")); });
      res.on("aborted", () => { clearTimeout(deadline); reject(new Error("Simulator response aborted")); });
      res.on("end", () => {
        clearTimeout(deadline);
        try {
          const text = Buffer.concat(chunks).toString("utf8");
          resolve({ status: res.statusCode ?? 0, body: text ? JSON.parse(text) as unknown : null });
        } catch { reject(new Error("Invalid simulator response")); }
      });
    });
    // Absolute deadline, not an inactivity timeout: response trickling cannot extend it.
    const deadline = setTimeout(() => req.destroy(new Error("Simulator deadline exceeded")), 10_000);
    req.on("error", () => { clearTimeout(deadline); reject(new Error("Simulator transport failed")); });
    if (body !== undefined) req.write(body);
    req.end();
  });
}

function object(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}
function failure(body: unknown): ProviderResult {
  const row = object(Array.isArray(body) ? body[0] : body);
  const code = row?.errorCode;
  return { status: "ERROR", paymentReference: null,
    errorCode: typeof code === "string" && /^[A-Z0-9_]{1,40}$/.test(code) ? code : "SIMULATOR_REJECTED",
    // Never persist or expose provider free text (it may echo credentials or submitted payloads).
    errorMessage: "Simulator rejected the test transaction.",
  };
}
export function amountString(amountOre: number): string { return (amountOre / 100).toFixed(2); }

export function payoutPayload(input: SwishCreate, id: string, serial: string, now: Date) {
  return {
    payoutInstructionUUID: id,
    payerPaymentReference: id,
    payerAlias: FIXTURES.merchantAlias,
    payeeAlias: FIXTURES.testPayeeAlias,
    payeeSSN: FIXTURES.testPayeeSsn,
    amount: amountString(input.amountOre),
    currency: "SEK",
    payoutType: "PAYOUT",
    message: input.scenario === "error" ? "ACMT03" : "Dominique demo",
    instructionDate: now.toISOString().slice(0, 19),
    signingCertificateSerialNumber: serial,
  };
}

/** MSS payout protocol hashes payload UTF-8, then SHA512withRSA signs that digest (intentional double hash). */
export function createSwishProvider(settings: SwishSettings, transport: SwishTransport = createSwishTransport(settings), now = () => new Date()): SwishProvider {
  return {
    async create(input, id, callbackUrl) {
      try {
        let response: TransportResponse;
        if (input.kind === "payment") {
          response = await transport("PUT", `/api/v2/paymentrequests/${id}`, JSON.stringify({
            payeeAlias: FIXTURES.merchantAlias, payerAlias: FIXTURES.testPayerAlias,
            amount: amountString(input.amountOre), currency: "SEK", callbackUrl,
            payeePaymentReference: id, message: input.scenario === "error" ? "RF07" : "Dominique demo",
          }));
        } else {
          const payload = payoutPayload(input, id, settings.signingSerial, now());
          const digest = createHash("sha512").update(JSON.stringify(payload), "utf8").digest();
          const signature = sign("RSA-SHA512", digest, settings.signingKey).toString("base64");
          response = await transport("POST", "/api/v1/payouts", JSON.stringify({ payload, signature, callbackUrl }));
        }
        if (response.status === 201) return createdResult();
        if (response.status >= 400 && response.status < 500) return failure(response.body);
        return unknownResult();
      } catch { return unknownResult(); }
    },
    async get(kind, id, amountOre) {
      try {
        const response = await transport("GET", `/api/v1/${kind === "payment" ? "paymentrequests" : "payouts"}/${id}`);
        if (response.status !== 200) return unknownResult();
        const row = object(response.body);
        // Treat malformed/mismatched resource responses as ambiguous, never as paid.
        const returnedId = kind === "payment" ? row?.id : row?.payoutInstructionUUID;
        const returnedAmount = row?.amount;
        const correctAmount = (typeof returnedAmount === "number" && Number.isFinite(returnedAmount) && returnedAmount === amountOre / 100)
          || (typeof returnedAmount === "string" && /^\d+(?:\.\d{1,2})?$/.test(returnedAmount) && Number(returnedAmount) === amountOre / 100);
        if (!row || returnedId !== id || row.currency !== "SEK" || !correctAmount) return unknownResult();
        const status = row.status;
        if (status !== "CREATED" && status !== "PAID" && status !== "DECLINED" && status !== "ERROR" && status !== "CANCELLED") return unknownResult();
        const result = status === "ERROR" || status === "DECLINED" || status === "CANCELLED" ? failure(row) : createdResult();
        result.status = status;
        result.paymentReference = typeof row.paymentReference === "string" && /^[A-Za-z0-9-]{1,64}$/.test(row.paymentReference) ? row.paymentReference : null;
        return result;
      } catch { return unknownResult(); }
    },
  };
}
