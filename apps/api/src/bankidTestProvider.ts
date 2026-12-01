import https from "node:https";
import { z } from "zod";
import { BANKID_TEST_ORIGIN, type BankidTestSettings } from "./bankidTestConfig.ts";

export type BankidAuth = { orderRef: string; autoStartToken: string };
export type BankidCollect = { orderRef: string; status: "pending" | "failed"; hintCode: string } |
  { orderRef: string; status: "complete"; personalNumber: string; deviceIp: string };
export interface BankidTestProvider {
  auth(endUserIp: string, returnUrl: string): Promise<BankidAuth>;
  collect(orderRef: string): Promise<BankidCollect>;
  cancel(orderRef: string): Promise<void>;
}
export type BankidTransport = (operation: "auth" | "collect" | "cancel", body: object) => Promise<unknown>;
const ref = z.string().uuid();
const authSchema = z.object({ orderRef: ref, autoStartToken: z.string().regex(/^[A-Za-z0-9-]{1,128}$/) });
const collectSchema = z.discriminatedUnion("status", [
  z.object({ orderRef: ref, status: z.literal("pending"), hintCode: z.string().min(1).max(80) }),
  z.object({ orderRef: ref, status: z.literal("failed"), hintCode: z.string().min(1).max(80) }),
  z.object({ orderRef: ref, status: z.literal("complete"), completionData: z.object({
    user: z.object({ personalNumber: z.string().regex(/^\d{12}$/) }), device: z.object({ ipAddress: z.string().min(1).max(45) }),
  }) }),
]);
/** All errors are deliberately neutral: response bodies, certificate details and personal data must not enter logs. */
export class BankidProviderError extends Error { constructor() { super("BankID TEST outcome is not known."); } }
export function createBankidTestTransport(settings: BankidTestSettings): BankidTransport {
  const agent = new https.Agent({ pfx: settings.pfx, passphrase: settings.passphrase, ca: settings.ca,
    minVersion: "TLSv1.2", rejectUnauthorized: true, keepAlive: true, maxSockets: 4 });
  return (operation, body) => new Promise((resolve, reject) => {
    if (!["auth", "collect", "cancel"].includes(operation)) { reject(new BankidProviderError()); return; }
    const payload = JSON.stringify(body);
    let settled = false;
    const finish = (error?: boolean, result?: unknown) => { if (settled) return; settled = true; clearTimeout(timer); error ? reject(new BankidProviderError()) : resolve(result); };
    const request = https.request(`${BANKID_TEST_ORIGIN}/rp/v6.0/${operation}`, {
      method: "POST", agent, minVersion: "TLSv1.2", rejectUnauthorized: true,
      headers: { accept: "application/json", "content-type": "application/json", "content-length": Buffer.byteLength(payload) },
    }, (response) => {
      const chunks: Buffer[] = []; let size = 0;
      response.on("data", (chunk: Buffer) => {
        size += chunk.length;
        if (size > 64 * 1024) { response.destroy(); request.destroy(); finish(true); return; }
        chunks.push(chunk);
      });
      response.on("end", () => {
        if (response.statusCode !== 200) { finish(true); return; }
        try { finish(false, JSON.parse(Buffer.concat(chunks).toString("utf8"))); } catch { finish(true); }
      });
      response.on("error", () => finish(true));
      response.on("aborted", () => finish(true));
    });
    const timer = setTimeout(() => { request.destroy(); finish(true); }, 8000);
    request.on("error", () => finish(true));
    request.end(payload);
  });
}
export function createBankidTestProvider(transport: BankidTransport): BankidTestProvider {
  return {
    async auth(endUserIp, returnUrl) {
      const result = authSchema.safeParse(await transport("auth", { endUserIp, returnUrl,
        userVisibleData: Buffer.from("Identify for a fictional rental demo. BankID TEST only; no payment is made.").toString("base64"),
        userVisibleDataFormat: "simpleMarkdownV1" }));
      if (!result.success) throw new BankidProviderError();
      return result.data;
    },
    async collect(orderRef) {
      if (!ref.safeParse(orderRef).success) throw new BankidProviderError();
      const result = collectSchema.safeParse(await transport("collect", { orderRef }));
      if (!result.success || result.data.orderRef !== orderRef) throw new BankidProviderError();
      const data = result.data;
      return data.status === "complete" ? { orderRef, status: "complete", personalNumber: data.completionData.user.personalNumber, deviceIp: data.completionData.device.ipAddress } : data;
    },
    async cancel(orderRef) {
      if (!ref.safeParse(orderRef).success) throw new BankidProviderError();
      const result = await transport("cancel", { orderRef });
      if (!result || typeof result !== "object" || Array.isArray(result)) throw new BankidProviderError();
    },
  };
}
