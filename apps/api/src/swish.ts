import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import express from "express";
import type { ErrorRequestHandler } from "express";
import { swishCreateSchema } from "@demo/contracts";
import type { SwishCreate, SwishTransaction } from "@demo/contracts";
import type { SwishConfiguration } from "./swishConfig.ts";
import type { SwishProvider } from "./swishProvider.ts";
import { unknownResult } from "./swishProvider.ts";
import { assertSame, SwishHttpError, TERMINAL } from "./swishRepository.ts";
import type { SwishRepository } from "./swishRepository.ts";

export function safeEqual(actual: string, expected: string): boolean {
  return timingSafeEqual(createHash("sha256").update(actual).digest(), createHash("sha256").update(expected).digest());
}
export function callbackToken(id: string, secret: string): string {
  return createHmac("sha256", secret).update(`swish-callback:${id}`).digest("hex");
}
export class SwishService {
  config: SwishConfiguration;
  repository: SwishRepository;
  provider?: SwishProvider;
  private inFlight = new Map<string, Promise<SwishTransaction>>();
  private starts: number[] = [];
  constructor(config: SwishConfiguration, repository: SwishRepository, provider?: SwishProvider) {
    this.config = config; this.repository = repository; this.provider = provider;
  }
  async create(input: SwishCreate): Promise<SwishTransaction> {
    const pending = this.inFlight.get(input.requestId);
    if (pending) { const row = await pending; assertSame(input, row); return row; }
    const operation = this.createOnce(input);
    this.inFlight.set(input.requestId, operation);
    try { return await operation; } finally { this.inFlight.delete(input.requestId); }
  }
  private async createOnce(input: SwishCreate): Promise<SwishTransaction> {
    const previous = await this.repository.get(input.requestId);
    if (previous) { assertSame(input, previous); return previous; }
    const now = Date.now();
    this.starts = this.starts.filter((time) => time > now - 60_000);
    if (this.starts.length >= 10) throw new SwishHttpError(429, "rate_limited", "Too many test transactions. Please wait a minute.");
    this.starts.push(now);
    const reserved = await this.repository.reserve(input);
    if (!reserved.inserted) return reserved.transaction;
    const settings = this.config.settings!;
    const callbackUrl = `${settings.callbackBase}/v1/swish/callbacks/${reserved.transaction.id}/${callbackToken(reserved.transaction.id, settings.callbackSecret)}`;
    let result;
    try { result = await this.provider!.create(input, reserved.transaction.upstreamId, callbackUrl); }
    catch { result = unknownResult(); }
    // An ambiguous result never causes a second create. GET alone reconciles it.
    return this.repository.update(reserved.transaction.id, result);
  }
  async get(id: string): Promise<SwishTransaction> {
    const row = await this.repository.get(id);
    if (!row) throw new SwishHttpError(404, "not_found", "Test transaction not found.");
    if (TERMINAL.has(row.status)) return row;
    const claim = await this.repository.claimRefresh(id);
    if (claim === null) return row;
    let result;
    try { result = await this.provider!.get(row.kind, row.upstreamId, row.amountOre); }
    catch { result = unknownResult(); }
    const updated = await this.repository.update(id, result);
    await this.repository.finishRefresh(id, claim, result.status === "UNKNOWN");
    return updated;
  }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export function createSwishRouter(service: SwishService) {
  const router = express.Router();
  router.use((_req, res, next) => {
    res.setHeader("Cache-Control", "no-store");
    const timer = setTimeout(() => {
      if (!res.headersSent) res.status(503).json({ error: { code: "request_timeout", message: "Test transaction request timed out. Retrieve its status before retrying." } });
    }, 15_000);
    timer.unref();
    res.on("finish", () => clearTimeout(timer));
    res.on("close", () => clearTimeout(timer));
    next();
  });
  router.get("/config", (_req, res) => { res.json(service.config.public); });
  router.use((req, _res, next) => {
    if (!service.config.settings || !service.provider || !service.config.public.available) throw new SwishHttpError(503, "swish_unavailable", "Swish simulator is not configured.");
    if (!req.path.startsWith("/callbacks/")) {
      const key = req.get("X-Demo-Api-Key") ?? "";
      if (!safeEqual(key, service.config.settings.apiKey)) throw new SwishHttpError(401, "unauthorized", "A valid demo API key is required.");
    }
    next();
  });
  router.post("/transactions", express.json({ limit: "16kb", strict: true }), async (req, res) => {
    const input = swishCreateSchema.safeParse(req.body);
    if (!input.success || Object.keys(req.query).length) throw new SwishHttpError(400, "invalid_body", "Expected requestId, kind, amountOre within the supported numeric range, and scenario only.");
    // UUID case does not create a second provider instruction or a second idempotency key.
    input.data.requestId = input.data.requestId.toLowerCase();
    const transaction = await service.create(input.data);
    if (!res.headersSent) res.status(200).json(transaction);
  });
  router.get("/transactions/:id", async (req, res) => {
    if (!UUID.test(req.params.id) || Object.keys(req.query).length) throw new SwishHttpError(400, "invalid_request", "A transaction UUID is required.");
    const transaction = await service.get(req.params.id.toLowerCase());
    if (!res.headersSent) res.json(transaction);
  });
  router.post("/callbacks/:id/:token", express.json({ limit: "16kb", strict: true }), async (req, res) => {
    const id = req.params.id.toLowerCase();
    if (!UUID.test(id) || !/^[a-f0-9]{64}$/.test(req.params.token) || !safeEqual(req.params.token, callbackToken(id, service.config.settings!.callbackSecret))) {
      throw new SwishHttpError(404, "not_found", "Resource not found.");
    }
    // Ignore the whole notification body. It has no authority to change status or trigger a create.
    await service.repository.callback(id);
    if (!res.headersSent) res.status(200).end();
  });
  const error: ErrorRequestHandler = (err, _req, res, _next) => {
    if (res.headersSent) return;
    if (err instanceof SwishHttpError) {
      res.status(err.status).json({ error: { code: err.code, message: err.message } }); return;
    }
    if (err?.type === "entity.too.large") {
      res.status(413).json({ error: { code: "body_too_large", message: "Request body exceeds 16KB." } }); return;
    }
    if (err?.type === "entity.parse.failed") {
      res.status(400).json({ error: { code: "invalid_body", message: "Invalid JSON body." } }); return;
    }
    // No TLS errors, URLs, raw provider text, tokens, certificate data or stack traces escape.
    res.status(503).json({ error: { code: "swish_unavailable", message: "Swish simulator is temporarily unavailable." } });
  };
  router.use(error);
  return router;
}
