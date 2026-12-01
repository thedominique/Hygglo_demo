/* View model for the /about/tests automated dashboard. Pure functions only, so
 * the polling client and the unit tests share the same rules:
 * - the live response is validated with the shared contract; anything else is
 *   "malformed" and never shown as passing;
 * - counts are recomputed from the cases actually present; a missing case is
 *   reported as missing, never inferred as passed;
 * - a "running" run whose heartbeat is old is stale, not live (no spinner). */
import { testRunsResponseSchema, type TestRun, type TestRunCase } from "@demo/contracts";
import { sanitizeError, type RegressionReport } from "./regression-report";

export type CaseStatus = TestRunCase["status"];
export type Level = TestRunCase["level"];
export type DashCase = {
  id: string; feature: string; featureLabel: string; level: Level; name: string;
  status: CaseStatus; durationMs: number | null; error: string | null; viewport: number | null;
};
export type Phase = "live" | "stale" | "interrupted" | "finished" | "recorded";
export type DashRun = {
  id: string; seq: number | null; status: TestRun["status"] | "recorded";
  startedAt: string | null; updatedAt: string | null; finishedAt: string | null;
  gitCommit: string | null; dirty: boolean | null; environment: string;
  serverStale: boolean; reportedTotal: number; cases: DashCase[];
};
export type Snapshot = { generatedAt: string; latest: DashRun | null; lastFinished: DashRun | null };
export type Counts = { total: number; queued: number; running: number; passed: number; failed: number; not_run: number };

/** Heartbeat age after which a "running" run is shown as stale even if the server still says live. */
export const STALE_AFTER_MS = 90_000;
export const POLL_LIVE_MS = 4_000;
export const POLL_STALE_MS = 15_000;
export const POLL_IDLE_MS = 30_000;
export const POLL_ERROR_MS = 20_000;

export const LEVEL_LABEL: Record<Level, string> = { unit: "Unit", typecheck: "Typecheck", build: "Build", integration: "Integration", browser: "Browser" };
export const LEVEL_HELP: Record<Level, string> = {
  unit: "logic only, no browser or server",
  typecheck: "TypeScript compiles without errors",
  build: "production build succeeds",
  integration: "API against an isolated test database",
  browser: "production build in headless Chromium with mocked APIs",
};
export const LEVEL_ORDER: Level[] = ["unit", "typecheck", "build", "integration", "browser"];
export const STATUS_LABEL: Record<CaseStatus, string> = { queued: "Queued", running: "Running", passed: "Passed", failed: "Failed", not_run: "Not run" };
/** Icons are paired with text everywhere; colour is never the only signal. */
export const STATUS_ICON: Record<CaseStatus, string> = { queued: "○", running: "◔", passed: "✓", failed: "✕", not_run: "–" };

// Defence in depth on top of the contract's character whitelist.
const PRIVATE = /@|https?:|\b(?:bearer|token|secret|password|api[_-]?key)\b|[A-Za-z0-9+_-]{32,}/i;
const safeText = (s: string, fallback: string) => (PRIVATE.test(s) ? fallback : s);

function fromCase(c: TestRunCase): DashCase {
  return {
    id: c.id, feature: c.feature, featureLabel: safeText(c.featureLabel, c.feature), level: c.level,
    name: safeText(c.name, "Unnamed case (label withheld)"), status: c.status,
    durationMs: c.durationMs, error: c.error, viewport: c.viewport ?? null,
  };
}
function fromRun(r: TestRun): DashRun {
  return {
    id: r.id, seq: r.seq, status: r.status, startedAt: r.startedAt, updatedAt: r.updatedAt, finishedAt: r.finishedAt,
    gitCommit: r.gitCommit, dirty: r.dirty, environment: r.environment, serverStale: r.stale,
    reportedTotal: r.totals.total, cases: r.cases.map(fromCase),
  };
}

/** Validates an unknown JSON body. null = malformed (caller shows an error, not a pass). */
export function parseSnapshot(input: unknown): Snapshot | null {
  const parsed = testRunsResponseSchema.safeParse(input);
  if (!parsed.success) return null;
  const d = parsed.data;
  return { generatedAt: d.generatedAt, latest: d.latest && fromRun(d.latest), lastFinished: d.lastFinished && fromRun(d.lastFinished) };
}

/** Static, authored copy per feature slug: what the automated tests in that group check.
 * Slugs follow the reporter's registry; an unknown slug shows a plain "no description" line. */
export const FEATURE_COPY: Record<string, { label: string; description: string }> = {
  catalogue: { label: "Catalogue and search", description: "Browsing, filters, sorting, fuzzy and AI-assisted search, and that related results stay separate from matches." },
  bookings: { label: "Bookings and availability", description: "Date selection, blocked days, booking requests and owner approval, including that a confirmed booking is never treated as paid." },
  payments: { label: "Payments and Swish", description: "Checkout and the test-only Swish simulator flow: idempotent requests, unknown outcomes stay unknown, and closing never pays." },
  account: { label: "Account and profile", description: "Sign-in with demo accounts, profile and avatar, account requests and account deletion safeguards." },
  listings: { label: "Listings and photos", description: "Creating, editing and removing listings, cover photos, and owner-only controls on a listing page." },
  messaging: { label: "Messaging", description: "Owner and renter contact rules, and that removed chat routes lead to account requests." },
  recommendations: { label: "Recommendations", description: "Personalised suggestions, impression reporting limits and fixture slots for recommendation caps." },
  wallet: { label: "Wallet and pricing", description: "Wallet balance, payouts and price calculation, in whole kronor and öre." },
  navigation: { label: "Navigation and tour", description: "Top navigation, scrolling, focus handling and the Test steps tour targets." },
  location: { label: "Location and currency", description: "Profile city, location-aware results and currency display." },
  reporting: { label: "Test reporting", description: "The test harness itself: fixture isolation, blocked external requests and the published result format." },
  other: { label: "Other", description: "Cases the reporter did not assign to a feature." },
};
export const featureCopy = (slug: string, label: string) =>
  FEATURE_COPY[slug] ?? { label, description: "No description has been written for this feature yet." };

/** Public feature/level metadata only. The reporter does not publish per-case assertions. */
export function caseCoverage(c: DashCase): string {
  const feature = featureCopy(c.feature, c.featureLabel);
  return `${feature.description} ${LEVEL_LABEL[c.level]} coverage: ${LEVEL_HELP[c.level]}.`;
}

/** Resolve against the currently visible, expanded groups on every poll; never cache a case object. */
export function selectedCase(groups: FeatureGroup[], expanded: Set<string>, id: string | null): DashCase | null {
  if (id === null) return null;
  for (const group of groups) {
    if (expanded.has(group.feature)) {
      const found = group.cases.find((c) => c.id === id);
      if (found) return found;
    }
  }
  return null;
}

const FALLBACK_FEATURES: [RegExp, string][] = [
  [/^catalogue\b/i, "catalogue"],
  [/\b(dates?|calendar|approval)\b/i, "bookings"],
  [/^checkout\b/i, "payments"],
  [/^listing\b/i, "listings"],
  [/\bchats?\b/i, "messaging"],
  [/^fixture isolation/i, "reporting"],
];
/** Maps the older recorded regression.json onto the same view. Status comes from the file only. */
export function fromRecorded(report: RegressionReport): DashRun {
  const cases: DashCase[] = [];
  report.suites.forEach((s, si) => s.cases.forEach((c, ci) => {
    const name = c.name.replace(/^regression:\s*/i, "");
    // Order matters: "catalogue: Any dates" is catalogue; "a fresh catalogue never selects dates" is a date rule.
    const hit = FALLBACK_FEATURES.find(([re]) => re.test(name));
    cases.push({
      id: `${s.id}-${si}-${ci}`, feature: hit?.[1] ?? "other", featureLabel: FEATURE_COPY[hit?.[1] ?? "other"]!.label,
      level: s.id === "browser" ? "browser" : "unit", name: safeText(name, "Unnamed case (label withheld)"),
      status: c.status, durationMs: null, error: c.error ? sanitizeError(c.error) : null, viewport: c.viewport,
    });
  }));
  return {
    id: "recorded", seq: null, status: "recorded", startedAt: null, updatedAt: report.generatedAt, finishedAt: report.generatedAt,
    gitCommit: report.source.commit, dirty: report.source.dirty, environment: "local", serverStale: false,
    reportedTotal: cases.length, cases,
  };
}

export function phaseOf(run: DashRun, now: number): Phase {
  if (run.status === "recorded") return "recorded";
  if (run.status === "interrupted") return "interrupted";
  if (run.status !== "running") return "finished";
  const age = run.updatedAt ? now - Date.parse(run.updatedAt) : Infinity;
  return run.serverStale || !(age <= STALE_AFTER_MS) ? "stale" : "live";
}

/** Next read-only poll delay; null = do not poll (tab hidden). */
export function pollDelay(phase: Phase | "error" | "empty", visible: boolean): number | null {
  if (!visible) return null;
  if (phase === "live") return POLL_LIVE_MS;
  if (phase === "stale") return POLL_STALE_MS;
  if (phase === "error") return POLL_ERROR_MS;
  return POLL_IDLE_MS;
}

export function countCases(cases: DashCase[]): Counts {
  const c: Counts = { total: cases.length, queued: 0, running: 0, passed: 0, failed: 0, not_run: 0 };
  for (const x of cases) c[x.status]++;
  return c;
}
/** Reported cases that the response did not include. Shown, never counted as passed. */
export const missingCases = (run: DashRun) => Math.max(0, run.reportedTotal - run.cases.length);

export type Verdict = "running" | "stale" | "interrupted" | "passed" | "failed" | "partial" | "empty";
export function verdict(run: DashRun, now: number): Verdict {
  const p = phaseOf(run, now), c = countCases(run.cases);
  if (p === "live") return "running";
  if (p === "stale") return "stale";
  if (p === "interrupted") return "interrupted";
  if (c.total === 0) return "empty";
  if (c.failed > 0) return "failed";
  if (c.passed === c.total && missingCases(run) === 0 && run.status !== "failed") return "passed";
  return "partial";
}

export type FeatureGroup = {
  feature: string; label: string; cases: DashCase[]; counts: Counts; levels: Level[];
  description: string; status: "failed" | "running" | "queued" | "passed" | "not_run" | "partial";
};
export function groupByFeature(cases: DashCase[]): FeatureGroup[] {
  const map = new Map<string, DashCase[]>();
  for (const c of cases) map.set(c.feature, [...(map.get(c.feature) ?? []), c]);
  const groups = [...map].map(([feature, list]): FeatureGroup => {
    const counts = countCases(list);
    const status = counts.failed ? "failed" : counts.running ? "running" : counts.queued ? "queued"
      : counts.passed === counts.total ? "passed" : counts.passed === 0 ? "not_run" : "partial";
    const levels = LEVEL_ORDER.filter((l) => list.some((c) => c.level === l));
    const copy = featureCopy(feature, list[0]!.featureLabel);
    return { feature, label: copy.label, description: copy.description, cases: list, counts, levels, status };
  });
  const rank = { failed: 0, running: 1, queued: 2, partial: 3, not_run: 4, passed: 5 };
  return groups.sort((a, b) => rank[a.status] - rank[b.status] || a.label.localeCompare(b.label));
}

export type Filter = "all" | "running" | "failed";
export function filterGroups(groups: FeatureGroup[], f: Filter): FeatureGroup[] {
  if (f === "failed") return groups.filter((g) => g.counts.failed > 0);
  if (f === "running") return groups.filter((g) => g.counts.running + g.counts.queued > 0);
  return groups;
}

/** Short human summary for a feature card; text always accompanies the icon. */
export function groupSummary(g: FeatureGroup, phase: Phase): string {
  const c = g.counts, parts: string[] = [];
  if (c.failed) parts.push(`${c.failed} failed`);
  if (c.running) parts.push(phase === "live" ? `${c.running} running` : `${c.running} last seen running`);
  if (c.queued) parts.push(`${c.queued} queued`);
  if (c.passed) parts.push(`${c.passed} passed`);
  if (c.not_run) parts.push(`${c.not_run} not run`);
  return `${parts.join(" · ")} of ${c.total}`;
}

export function formatDuration(ms: number | null): string {
  if (ms === null) return "";
  if (ms < 1000) return `${Math.round(ms)} ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)} s`;
  return `${Math.floor(ms / 60_000)} min ${Math.round((ms % 60_000) / 1000)} s`;
}
export function formatAge(iso: string | null, now: number): string {
  if (!iso) return "unknown";
  const s = Math.max(0, Math.round((now - Date.parse(iso)) / 1000));
  if (s < 60) return `${s} s ago`;
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return `${Math.round(s / 86400)} days ago`;
}
