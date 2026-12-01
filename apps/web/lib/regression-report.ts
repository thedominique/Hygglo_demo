// Schema + reader for the recorded regression run (public/test-results/regression.json).
// Anything missing or malformed reads as "unknown"; nothing here can mark a case passed.
export type CaseStatus = "passed" | "failed" | "not_run";
export type ReportCase = { name: string; viewport: number | null; status: CaseStatus; error: string | null };
export type ReportSuite = { id: string; title: string; cases: ReportCase[]; note: string | null; description: string | null };
export type RegressionReport = {
  schemaVersion: 1;
  generatedAt: string | null;
  source: { commit: string | null; dirty: boolean | null };
  environment: { description: string; node: string | null; browser: string | null; viewports: number[] };
  suites: ReportSuite[];
};
export type Counts = { passed: number; failed: number; notRun: number; total: number };

const STATUSES = new Set(["passed", "failed", "not_run"]);
const str = (v: unknown, max = 300) => (typeof v === "string" ? v.slice(0, max) : null);

export function sanitizeError(message: unknown): string | null {
  const text = str(message, 2000);
  if (!text) return null;
  return text
    .replace(/https?:\/\/[^\s)'"]+/g, "[url]")
    .replace(/(?:\/[\w.@~+-]+){2,}/g, "[path]")
    .replace(/\s+/g, " ").trim().slice(0, 240);
}

export function parseReport(input: unknown): RegressionReport | null {
  if (!input || typeof input !== "object") return null;
  const r = input as Record<string, any>;
  if (r.schemaVersion !== 1 || !Array.isArray(r.suites)) return null;
  const suites: ReportSuite[] = [];
  for (const s of r.suites) {
    if (!s || typeof s !== "object" || !Array.isArray(s.cases) || typeof s.title !== "string") return null;
    const cases: ReportCase[] = [];
    for (const c of s.cases) {
      if (!c || typeof c.name !== "string" || !STATUSES.has(c.status)) return null;
      cases.push({
        name: c.name.slice(0, 400),
        viewport: Number.isInteger(c.viewport) ? c.viewport : null,
        status: c.status,
        error: sanitizeError(c.error),
      });
    }
    suites.push({ id: str(s.id, 60) ?? s.title, title: s.title.slice(0, 120), cases, note: str(s.note), description: str(s.description, 600) });
  }
  const generatedAt = typeof r.generatedAt === "string" && !Number.isNaN(Date.parse(r.generatedAt)) ? r.generatedAt : null;
  const commit = typeof r.source?.commit === "string" && /^[0-9a-f]{7,40}$/.test(r.source.commit) ? r.source.commit : null;
  const env = r.environment ?? {};
  return {
    schemaVersion: 1,
    generatedAt,
    source: { commit, dirty: typeof r.source?.dirty === "boolean" ? r.source.dirty : null },
    environment: {
      description: str(env.description) ?? "",
      node: str(env.node, 40),
      browser: str(env.browser, 80),
      viewports: Array.isArray(env.viewports) ? env.viewports.filter((v: unknown) => Number.isInteger(v)) as number[] : [],
    },
    suites,
  };
}

export function parseReportText(text: string | null): RegressionReport | null {
  if (!text) return null;
  try { return parseReport(JSON.parse(text)); } catch { return null; }
}

export function countCases(cases: ReportCase[]): Counts {
  const c = { passed: 0, failed: 0, notRun: 0, total: cases.length };
  for (const x of cases) { if (x.status === "passed") c.passed++; else if (x.status === "failed") c.failed++; else c.notRun++; }
  return c;
}

/** "unknown" = no cases recorded at all; never inferred as passed. */
export function overallStatus(report: RegressionReport | null): "passed" | "failed" | "partial" | "unknown" {
  if (!report) return "unknown";
  const all = report.suites.flatMap((s) => s.cases);
  if (all.length === 0) return "unknown";
  const c = countCases(all);
  if (c.failed) return "failed";
  return c.notRun ? "partial" : "passed";
}
