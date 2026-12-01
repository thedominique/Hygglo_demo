import type { Metadata } from "next";
import Link from "next/link";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { parseReportText } from "../../../lib/regression-report";
import { ManualTestChecklist } from "../../../components/manual-test-checklist";
import { TestDashboard } from "../../../components/test-dashboard";
import styles from "./tests.module.css";

export const metadata: Metadata = {
  title: "Test results",
  description: "Automated tests grouped by feature, with live status during a run, plus a manual checklist.",
};
export const dynamic = "force-dynamic";

async function load() {
  try { return parseReportText(await readFile(path.join(process.cwd(), "public/test-results/regression.json"), "utf8")); }
  catch { return null; }
}

export default async function TestResultsPage({ searchParams }: { searchParams: Promise<{ tab?: string }> }) {
  const tab = (await searchParams).tab === "manual" ? "manual" : "automated";
  const report = tab === "automated" ? await load() : null;
  return (
    <main id="main-content" className={`wrap ${styles.page}`}>
      <nav aria-label="Breadcrumb"><Link href="/about">← About this demo</Link></nav>
      <header className={styles.hero}>
        <p className={styles.kicker}>Test results</p>
        <h1>{tab === "manual" ? "Manual checklist" : "Automated tests by feature"}</h1>
        <p className={styles.meta}>
          {tab === "manual"
            ? "Mark each demo feature yourself. Your marks stay in this browser."
            : "Every automated case a developer's local run reports, grouped by feature, with its actual status. A run is started on a developer machine; visitors cannot trigger tests, and nothing is shown as passing unless it was reported."}
        </p>
      </header>

      <nav aria-label="Test result views" className={styles.tabs}>
        <Link href="/about/tests" aria-current={tab === "automated" ? "page" : undefined}>Automated tests</Link>
        <Link href="/about/tests?tab=manual" aria-current={tab === "manual" ? "page" : undefined}>Manual checklist</Link>
      </nav>
      {tab === "manual"
        ? <section className={`widget ${styles.scope}`}><ManualTestChecklist /></section>
        : <TestDashboard recorded={report} />}
    </main>
  );
}
