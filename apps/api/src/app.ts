import express from "express";
import type { ErrorRequestHandler, RequestHandler } from "express";
import cors from "cors";
import helmet from "helmet";
import { listingQuerySchema, listingSchema } from "@demo/contracts";
import type { Repository } from "./repository.ts";
import { createTestRunsRouter } from "./testRuns.ts";
import { createSwishRouter } from "./swish.ts";
import type { SwishService } from "./swish.ts";
import { loadSwishConfig } from "./swishConfig.ts";
import { createMarketplaceRouter, type MarketplaceOptions } from "./marketplace.ts";
import { BookingPayments } from "./bookingPayments.ts";
import { createListingCreationRouter } from "./listingCreation.ts";
import { createRemovalLifecycleRouter } from "./removalLifecycle.ts";
import { createListingEditRouter } from "./listingEdit.ts";
import { createRentalRequestsRouter } from "./rentalRequests.ts";
import { createWalletRouter } from "./wallet.ts";
import { createSearchAssistantRouter } from "./searchAssistant.ts";
import { createRecommendationsRouter } from "./recommendations.ts";
import { createRecommendationOutcomesRouter } from "./recommendationOutcomes.ts";
import { createCatalogueBrowseRouter } from "./catalogueBrowse.ts";
import { createLocalDemandRouter } from "./localDemand.ts";
import { createProfileLocationRouter } from "./profileLocation.ts";
import { createListingProvenanceRouter } from "./listingProvenance.ts";

export type AppOptions = {
  repository: Repository;
  corsOrigins?: string[];
  readyTimeoutMs?: number;
  swish?: SwishService;
  marketplace?: Omit<MarketplaceOptions, "corsOrigins">;
  /** Server-only publisher key for test-run writes; absent or short disables them. */
  testReportKey?: string;
  /** Receives server-side error details; never sent to clients. */
  logError?: (err: unknown) => void;
};

class HttpError extends Error {
  status: number;
  code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const ALLOWED_LISTING_PARAMS = new Set(["q", "category"]);

/** Strict query parsing: only single string values for q and category. */
export function parseListingQuery(query: Record<string, unknown>) {
  for (const [key, value] of Object.entries(query)) {
    if (!ALLOWED_LISTING_PARAMS.has(key)) throw new HttpError(400, "invalid_query", `Unknown query parameter.`);
    if (typeof value !== "string") throw new HttpError(400, "invalid_query", `Query parameter ${key} must be a single string.`);
    if (value.includes("\u0000")) throw new HttpError(400, "invalid_query", `Query parameter ${key} contains invalid characters.`);
  }
  const parsed = listingQuerySchema.safeParse(query);
  if (!parsed.success) {
    throw new HttpError(400, "invalid_query", "Invalid query parameters: q max 100 characters, category max 64 characters.");
  }
  return { q: parsed.data.q || undefined, category: parsed.data.category || undefined };
}

export function createApp(opts: AppOptions) {
  const { repository } = opts;
  const readyTimeoutMs = opts.readyTimeoutMs ?? 3000;
  const logError = opts.logError ?? ((err) => console.error("request error:", err instanceof Error ? err.message : "unknown"));

  const app = express();
  app.disable("x-powered-by");
  app.set("query parser", "simple");
  app.use(helmet());
  if (opts.corsOrigins && opts.corsOrigins.length > 0) {
    app.use(cors({ origin: opts.corsOrigins, methods: opts.marketplace ? ["GET", "HEAD", "POST", "PUT", "DELETE"] : ["GET", "HEAD"], credentials: Boolean(opts.marketplace), maxAge: 600 }));
  }

  const wrap =
    (fn: RequestHandler): RequestHandler =>
    (req, res, next) => {
      Promise.resolve(fn(req, res, next)).catch(next);
    };

  app.get("/healthz", (_req, res) => {
    res.json({ status: "ok", service: "api" });
  });

  app.get(
    "/readyz",
    wrap(async (_req, res) => {
      let timer: NodeJS.Timeout | undefined;
      try {
        await Promise.race([
          repository.ping(),
          new Promise((_, reject) => {
            timer = setTimeout(() => reject(new Error("readiness timeout")), readyTimeoutMs);
          }),
        ]);
        res.json({ status: "ready", service: "api" });
      } catch (err) {
        logError(err);
        res.status(503).json({ error: { code: "not_ready", message: "Service is not ready." } });
      } finally {
        clearTimeout(timer);
      }
    }),
  );

  app.get(
    "/v1/listings/:id",
    wrap(async (req, res) => {
      const id = String(req.params.id ?? "");
      if (!listingSchema.shape.id.safeParse(id).success) {
        throw new HttpError(400, "invalid_id", "Listing id must be a UUID.");
      }
      const listing = await repository.getListing(id);
      if (!listing) throw new HttpError(404, "not_found", "Listing not found.");
      res.json(listing);
    }),
  );

  app.get(
    "/v1/listings",
    wrap(async (req, res) => {
      const filter = parseListingQuery(req.query as Record<string, unknown>);
      res.json(await repository.searchListings(filter));
    }),
  );

  app.get(
    "/v1/categories",
    wrap(async (_req, res) => {
      res.json({ items: await repository.listCategories() });
    }),
  );

  app.use("/v1", createSearchAssistantRouter({ repository, corsOrigins: opts.corsOrigins }));

  if (opts.marketplace) {
    const pool = opts.marketplace.pool;
    const corsOrigins = opts.corsOrigins ?? [];
    app.use("/v1/test-runs", createTestRunsRouter(pool, opts.testReportKey));
    app.use("/v1", createLocalDemandRouter({ pool, corsOrigins }));
    app.use("/v1", createProfileLocationRouter({ pool, corsOrigins }));
    app.use("/v1", createListingProvenanceRouter({ pool }));
    app.use("/v1", createCatalogueBrowseRouter({ pool }));
    app.use("/v1", createRecommendationsRouter({ pool }));
    app.use("/v1", createRecommendationOutcomesRouter({ pool, corsOrigins }));
    app.use("/v1", createRemovalLifecycleRouter({ pool, corsOrigins, secureCookies: opts.marketplace.secureCookies, logError }));
    app.use("/v1", createListingEditRouter({ pool, corsOrigins, logError }));
    app.use("/v1", createListingCreationRouter({ pool, corsOrigins, logError }));
    app.use("/v1", createRentalRequestsRouter({ pool, corsOrigins, secureCookies: opts.marketplace.secureCookies }));
    app.use("/v1", createWalletRouter({ pool, swish: opts.swish, corsOrigins }));
    app.use("/v1", createMarketplaceRouter({ ...opts.marketplace,
      payments: opts.marketplace.payments ?? new BookingPayments(pool, opts.swish), corsOrigins }));
  }

  if (opts.swish) app.use("/v1/swish", createSwishRouter(opts.swish));
  else {
    app.get("/v1/swish/config", (_req, res) => { res.setHeader("Cache-Control", "no-store"); res.json(loadSwishConfig({}).public); });
    app.use("/v1/swish", (_req, res) => { res.status(503).json({ error: { code: "swish_unavailable", message: "Swish simulator is not configured." } }); });
  }

  app.use((_req, res) => {
    res.status(404).json({ error: { code: "not_found", message: "Resource not found." } });
  });

  const onError: ErrorRequestHandler = (err, _req, res, _next) => {
    if (err instanceof HttpError) {
      res.status(err.status).json({ error: { code: err.code, message: err.message } });
      return;
    }
    logError(err);
    if (res.headersSent) {
      res.destroy();
      return;
    }
    res.status(500).json({ error: { code: "internal_error", message: "Internal server error." } });
  };
  app.use(onError);

  return app;
}
