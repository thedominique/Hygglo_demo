import { generateKeyPairSync } from "node:crypto";
import { SWISH_MAX_AMOUNT_ORE, type SwishCreate, type SwishTransaction } from "@demo/contracts";
import { SwishService } from "../src/swish.ts";
import { CALLBACK_BASE, FIXTURES } from "../src/swishConfig.ts";
import type { SwishConfiguration, SwishSettings } from "../src/swishConfig.ts";
import type { ProviderResult, SwishProvider } from "../src/swishProvider.ts";
import { assertSame, TERMINAL } from "../src/swishRepository.ts";
import type { SwishRepository } from "../src/swishRepository.ts";

// Generated neutral RSA keys; no official certificates, network access or private data in tests.
export const rsa = generateKeyPairSync("rsa", { modulusLength: 2048 });
export const settings: SwishSettings = {
  apiKey: "neutral-test-api-key".padEnd(64, "x"), callbackSecret: "neutral-test-callback".padEnd(64, "x"),
  callbackBase: CALLBACK_BASE, cert: Buffer.alloc(0), key: Buffer.alloc(0), ca: Buffer.alloc(0),
  signingKey: rsa.privateKey, signingSerial: "1234ABCD",
};
export const configuration: SwishConfiguration = {
  public: { environment: "mss", available: true, ...FIXTURES, maxAmountOre: SWISH_MAX_AMOUNT_ORE }, settings,
};
export const created: ProviderResult = { status: "CREATED", paymentReference: null, errorCode: null, errorMessage: null };
export const paid: ProviderResult = { status: "PAID", paymentReference: "TESTREFERENCE", errorCode: null, errorMessage: null };
export function transaction(input: SwishCreate): SwishTransaction {
  return {
    id: input.requestId, environment: "mss", kind: input.kind, amountOre: input.amountOre,
    currency: "SEK", scenario: input.scenario, status: "CREATING", upstreamId: input.requestId.replaceAll("-", "").toUpperCase(),
    paymentReference: null, errorCode: null, errorMessage: null, callbackReceived: false,
    createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
  };
}
export class MemorySwishRepository implements SwishRepository {
  rows = new Map<string, SwishTransaction>();
  refreshed = new Map<string, number>();
  async get(id: string) { const row = this.rows.get(id); return row ? { ...row } : undefined; }
  async reserve(input: SwishCreate) {
    const previous = this.rows.get(input.requestId);
    if (previous) { assertSame(input, previous); return { inserted: false, transaction: { ...previous } }; }
    const row = transaction(input); this.rows.set(row.id, row);
    return { inserted: true, transaction: { ...row } };
  }
  async update(id: string, result: ProviderResult) {
    const row = this.rows.get(id)!;
    if (!TERMINAL.has(row.status)) Object.assign(row, result, { updatedAt: new Date().toISOString() });
    return { ...row };
  }
  async claimRefresh(id: string) {
    const row = this.rows.get(id)!;
    if (TERMINAL.has(row.status) || row.status === "CREATING" || Date.now() - (this.refreshed.get(id) ?? 0) < 12000) return null;
    const claim = Date.now(); this.refreshed.set(id, claim); return String(claim);
  }
  async finishRefresh(id: string, claim: string, unknown: boolean) {
    if (this.refreshed.get(id) === Number(claim)) this.refreshed.set(id, Date.now() - (unknown ? 0 : 10000));
  }
  async callback(id: string) { const row = this.rows.get(id); if (row) row.callbackReceived = true; }
}
export function fixture(provider: SwishProvider = { create: async () => created, get: async () => paid }) {
  const repository = new MemorySwishRepository();
  return { repository, provider, service: new SwishService(configuration, repository, provider) };
}
export const catalogue = { ping: async () => {}, listCategories: async () => [], searchListings: async () => ({ items: [], total: 0 }), getListing: async () => null };
