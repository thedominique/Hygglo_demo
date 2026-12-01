import { z } from "zod";

// Public fixture metadata only. Never include stdout, assertion payloads, paths or credentials.
export const TEST_RUN_MAX_BYTES = 768 * 1024;
export const TEST_RUN_MAX_CASES = 2000;
export const TEST_FEATURES = {
  catalogue: "Catalogue and search", bookings: "Bookings and availability", payments: "Payments and Swish",
  account: "Account and profile", listings: "Listings and photos", messaging: "Messaging",
  recommendations: "Recommendations", wallet: "Wallet and pricing", navigation: "Navigation and tour",
  location: "Location and currency", reporting: "Test reporting", other: "Other",
} as const;
// Authored coverage labels. Selection uses source/module identity, never runtime fixture values.
export const TEST_CHECKS = {
  catalogue: { feature: "catalogue", label: "Catalogue filtering, paging and search preserve matching results" },
  search: { feature: "catalogue", label: "AI search validates mocked provider responses and safe fallbacks" },
  booking: { feature: "bookings", label: "Booking requests validate dates, ownership and state transitions" },
  availability: { feature: "bookings", label: "Availability rejects overlapping or unavailable rental dates" },
  payment: { feature: "payments", label: "Booking payments reconcile simulator outcomes without real money" },
  swish: { feature: "payments", label: "Swish simulator requests validate authentication and uncertain outcomes" },
  account: { feature: "account", label: "Account views protect sessions and summarize fictional activity" },
  profile: { feature: "account", label: "Profile location respects explicit preference and safe evidence" },
  listing: { feature: "listings", label: "Listing creation and edits validate ownership and item fields" },
  photos: { feature: "listings", label: "Listing photos preserve gallery order and cover selection" },
  ai: { feature: "listings", label: "Listing AI enforces budgets with mocked providers" },
  provenance: { feature: "listings", label: "Imported listings retain clear source and demo provenance" },
  removal: { feature: "listings", label: "Removal preserves rental history and hides removed items" },
  messaging: { feature: "messaging", label: "Marketplace conversations enforce participant access and read state" },
  recommendation: { feature: "recommendations", label: "Recommendations rank eligible items and record descriptive outcomes" },
  demand: { feature: "recommendations", label: "Local demand aggregates fictional signals without exposing accounts" },
  wallet: { feature: "wallet", label: "Wallet totals and fee breakdowns reconcile simulated balances" },
  navigation: { feature: "navigation", label: "Navigation and guided test steps preserve expected routes and focus" },
  checklist: { feature: "navigation", label: "Manual checklist state persists safely without claiming automation" },
  currency: { feature: "location", label: "Currency display and location choices use bounded safe fallbacks" },
  reporting: { feature: "reporting", label: "Test reports validate outcomes, progress, privacy and interrupted runs" },
  proxy: { feature: "account", label: "API proxies validate requests and keep server credentials private" },
  database: { feature: "other", label: "Isolated PostgreSQL migrations and constraints preserve fixture integrity" },
  browser: { feature: "navigation", label: "Browser regressions verify real pages against isolated mocked APIs" },
  build: { feature: "other", label: "Production build prepares the local mocked browser regression" },
  other: { feature: "other", label: "Other automated assertions verify application behavior" },
} as const;
export function publicTestCaseName(check: keyof typeof TEST_CHECKS, ordinal: number): string {
  return `${TEST_CHECKS[check].label} — case ${ordinal}`;
}
export const testCaseStatusSchema = z.enum(["queued", "running", "passed", "failed", "not_run"]);
export const testRunStatusSchema = z.enum(["running", "passed", "failed", "interrupted"]);
export const testRunErrorSchema = z.enum([
  "Test failed. Inspect the private local output.",
  "Test process stopped before reporting a result.",
  "Suite could not start. Inspect the private local output.",
  "Browser regression failed. Inspect the private local output.",
]);
const label = z.string().min(1).max(180).regex(/^[\p{L}\p{N} _.,:;!?()'’"+&=<>%#—–-]+$/u);
export const testRunCaseSchema = z.object({
  id: z.string().regex(/^[a-zA-Z0-9_-]{1,100}$/),
  feature: z.string().regex(/^[a-z0-9-]{1,64}$/),
  featureLabel: label,
  level: z.enum(["unit", "browser", "integration", "build", "typecheck"]),
  name: label,
  status: testCaseStatusSchema,
  durationMs: z.number().finite().min(0).max(86400000).nullable(),
  error: testRunErrorSchema.nullable(),
  viewport: z.number().int().min(240).max(4096).optional(),
}).strict();
export const testRunSnapshotSchema = z.object({
  id: z.string().uuid(),
  seq: z.number().int().min(0).max(1000000),
  status: testRunStatusSchema,
  gitCommit: z.string().regex(/^[0-9a-f]{40}$/).nullable(),
  dirty: z.boolean().nullable(),
  environment: z.literal("local"),
  startedAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
  finishedAt: z.iso.datetime().nullable(),
  cases: z.array(testRunCaseSchema).max(TEST_RUN_MAX_CASES),
}).strict().superRefine((run, ctx) => {
  if (new Set(run.cases.map(c => c.id)).size !== run.cases.length)
    ctx.addIssue({ code: "custom", message: "Duplicate case IDs." });
  if (Date.parse(run.updatedAt) < Date.parse(run.startedAt) ||
      (run.finishedAt !== null && run.finishedAt !== run.updatedAt) ||
      (run.status === "running") !== (run.finishedAt === null))
    ctx.addIssue({ code: "custom", message: "Invalid run timestamps." });
});
export const testRunTotalsSchema = z.object({
  total: z.number().int().nonnegative(), queued: z.number().int().nonnegative(),
  running: z.number().int().nonnegative(), passed: z.number().int().nonnegative(),
  failed: z.number().int().nonnegative(), not_run: z.number().int().nonnegative(),
}).strict();
export const testRunSchema = testRunSnapshotSchema.safeExtend({
  stale: z.boolean(), totals: testRunTotalsSchema,
});
export const testRunsResponseSchema = z.object({
  generatedAt: z.iso.datetime(), latest: testRunSchema.nullable(), lastFinished: testRunSchema.nullable(),
}).strict();
// Singular alias kept for clients referring to the response by resource name.
export const testRunResponseSchema = testRunsResponseSchema;
export type TestRunCase = z.infer<typeof testRunCaseSchema>;
export type TestRunSnapshot = z.infer<typeof testRunSnapshotSchema>;
export type TestRun = z.infer<typeof testRunSchema>;
export type TestRunsResponse = z.infer<typeof testRunsResponseSchema>;
