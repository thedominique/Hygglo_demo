"use client";
/* Read-only view of the latest automated test run, grouped by feature.
 * It only GETs /api/market/test-runs; nothing here can start a test. */
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import type { RegressionReport } from "../lib/regression-report";
import {
  LEVEL_HELP, LEVEL_LABEL, STATUS_ICON, STATUS_LABEL, caseCoverage, countCases, filterGroups, formatAge, formatDuration, fromRecorded,
  groupByFeature, groupSummary, missingCases, parseSnapshot, phaseOf, pollDelay, selectedCase, verdict,
  type DashCase, type DashRun, type FeatureGroup, type Filter, type Phase, type Snapshot, type Verdict,
} from "../lib/test-dashboard";
import styles from "./test-dashboard.module.css";

export const TEST_RUNS_URL = "/api/market/test-runs";
const REQUEST_TIMEOUT_MS = 8000;
type Problem = "unavailable" | "malformed" | null;

const VERDICT: Record<Verdict, { icon: string; text: string }> = {
  running: { icon: "◔", text: "Running now" },
  stale: { icon: "!", text: "No heartbeat: the run may have been interrupted" },
  interrupted: { icon: "!", text: "Run interrupted before it finished" },
  passed: { icon: "✓", text: "All reported cases passed" },
  failed: { icon: "✕", text: "Failures reported" },
  partial: { icon: "–", text: "Partial: some cases have no pass result" },
  empty: { icon: "–", text: "No cases reported, so nothing is claimed as passing" },
};
const GROUP_STATUS: Record<FeatureGroup["status"], { icon: string; text: string }> = {
  failed: { icon: STATUS_ICON.failed, text: "Failed" }, running: { icon: STATUS_ICON.running, text: "Running" },
  queued: { icon: STATUS_ICON.queued, text: "Queued" }, passed: { icon: STATUS_ICON.passed, text: "Passed" },
  not_run: { icon: STATUS_ICON.not_run, text: "Not run" }, partial: { icon: "–", text: "Partial" },
};

const time = (iso: string | null) => {
  if (!iso) return "an unknown time";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "an unknown time" : d.toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "medium" });
};
const visible = () => typeof document === "undefined" || document.visibilityState === "visible";

function caseLabel(c: DashCase, phase: Phase) {
  if (c.status === "running" && phase !== "live") return "Last seen running";
  if (c.status === "queued" && phase !== "live") return "Never started";
  return STATUS_LABEL[c.status];
}

function FeatureCard({ group, phase, open, onToggle, selectedId, detailsId, onSelect }: {
  group: FeatureGroup; phase: Phase; open: boolean; onToggle: () => void;
  selectedId: string | null; detailsId: string; onSelect: (c: DashCase, button: HTMLButtonElement) => void;
}) {
  const id = useId();
  const st = GROUP_STATUS[group.status];
  const shownStatus = phase !== "live" && (group.status === "running" || group.status === "queued") ? { icon: "!", text: "Unfinished" } : st;
  return (
    <li className={styles.card} data-status={group.status} data-feature={group.feature}>
      <h3 className={styles.cardHead}>
        <button type="button" aria-expanded={open} aria-controls={id} onClick={onToggle}>
          <span className={styles.icon} data-status={group.status} data-phase={phase} aria-hidden="true">{shownStatus.icon}</span>
          <span className={styles.cardTitle}>
            <span>{group.label} <span className={styles.featureCount}>{group.cases.length} tests</span></span>
            <span className={styles.cardStatus}>{shownStatus.text}: {groupSummary(group, phase)}</span>
          </span>
          <span className={styles.chev} aria-hidden="true">{open ? "−" : "+"}</span><span className={styles.srOnly}>{open ? "Collapse" : "Expand"} {group.label} tests</span>
        </button>
      </h3>
      <div id={id} className={styles.featureReveal} data-test-feature-reveal data-open={open} inert={!open} aria-hidden={!open}>
        <div className={styles.featureRevealInner}>
          <p className={styles.cardDesc}>{group.description}</p>
          <p className={styles.levels}>{group.levels.map((l) => <span key={l} className={styles.level}>{LEVEL_LABEL[l]}</span>)}</p>
          <ul className={styles.cases}>
            {group.cases.map((c) => (
              <li key={c.id} className={styles.case} data-status={c.status}>
                <button type="button" className={styles.caseButton} data-test-case-button={c.id}
                  aria-pressed={selectedId === c.id} aria-controls={detailsId}
                  onClick={(e) => onSelect(c, e.currentTarget)}>
                  <span className={styles.badge} data-status={c.status} data-phase={phase}><span aria-hidden="true">{STATUS_ICON[c.status]} </span>{caseLabel(c, phase)}</span>
                  <span className={styles.caseBody}>
                    <span className={styles.caseName}>{c.name}</span>
                    <span className={styles.caseMeta}>{LEVEL_LABEL[c.level]}{c.viewport ? ` · ${c.viewport} px` : ""}{c.durationMs !== null ? ` · ${formatDuration(c.durationMs)}` : ""}</span>
                  </span>
                  <span className={styles.rowArrow} aria-hidden="true">›</span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      </div>
    </li>
  );
}

function CaseDetails({ c, run, phase, headingRef, onClose, id }: {
  c: DashCase; run: DashRun; phase: Phase; headingRef: React.RefObject<HTMLHeadingElement | null>;
  onClose: () => void; id: string;
}) {
  return (
    <section id={id} className={styles.details} data-test-case-details aria-labelledby={`${id}-heading`}>
      <button type="button" className={styles.back} onClick={onClose}>← Back to cases</button>
      <p className={styles.detailEyebrow}>Reported case</p>
      <h3 id={`${id}-heading`} ref={headingRef} tabIndex={-1} className={styles.detailHeading}>{c.name}</h3>
      <span className={styles.badge} data-status={c.status} data-phase={phase}><span aria-hidden="true">{STATUS_ICON[c.status]} </span>{caseLabel(c, phase)}</span>
      <h4 className={styles.detailLabel}>Coverage summary</h4>
      <p className={styles.coverage}>{caseCoverage(c)}</p>
      <p className={styles.small}>Feature and test-level summary, not a description of this case’s individual assertions. Detailed assertions are not published.</p>
      <dl className={styles.detailMeta}>
        <div><dt>Level</dt><dd>{LEVEL_LABEL[c.level]} — {LEVEL_HELP[c.level]}</dd></div>
        <div><dt>Duration</dt><dd>{c.durationMs === null ? "Not reported" : formatDuration(c.durationMs)}</dd></div>
        {c.viewport ? <div><dt>Viewport width</dt><dd>{c.viewport} px</dd></div> : null}
        <div><dt>Run</dt><dd>{run.status === "recorded" ? "Older recorded snapshot" : `Run ${run.seq ?? "unknown"}`}<br /><code>{run.id}</code></dd></div>
        <div><dt>Candidate version</dt><dd><code>{run.gitCommit ? run.gitCommit.slice(0, 10) : "Unknown"}</code>{run.dirty ? " with uncommitted changes" : ""}</dd></div>
        <div><dt>Last reported</dt><dd>{time(run.updatedAt)}</dd></div>
      </dl>
      {c.error ? <p className={styles.err}>{c.error}</p>
        : c.status === "not_run" ? <p className={styles.small}>This case was reported as not run. No further reason was published.</p>
        : phase !== "live" && (c.status === "queued" || c.status === "running") ? <p className={styles.small}>This case did not report a completed result. It is not counted as passed.</p>
        : null}
    </section>
  );
}

function RunView({ run, now, live }: { run: DashRun; now: number; live: boolean }) {
  const [filter, setFilter] = useState<Filter>("all");
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const detailsId = useId();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const rowRef = useRef<HTMLButtonElement | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const listPosition = useRef(0);
  const phase = phaseOf(run, now);
  const v = verdict(run, now);
  const counts = countCases(run.cases);
  const groups = useMemo(() => groupByFeature(run.cases), [run.cases]);
  const shown = filterGroups(groups, filter);
  const selected = selectedCase(shown, expanded, selectedId);
  // Resolve the ID from each fresh response, rather than retaining stale status/details.
  useEffect(() => { if (selectedId && !selected) setSelectedId(null); }, [selectedId, selected]);
  useEffect(() => { if (selectedId) headingRef.current?.focus({ preventScroll: true }); }, [selectedId]);
  const select = (c: DashCase, button: HTMLButtonElement) => {
    rowRef.current = button;
    listPosition.current = listRef.current?.scrollTop ?? 0;
    setSelectedId(c.id);
  };
  const close = () => {
    setSelectedId(null);
    requestAnimationFrame(() => {
      if (listRef.current) listRef.current.scrollTop = listPosition.current;
      rowRef.current?.focus({ preventScroll: true });
    });
  };
  const missing = missingCases(run);
  const finished = counts.passed + counts.failed + counts.not_run;
  const pct = counts.total ? Math.round((finished / counts.total) * 100) : 0;
  const levels = [...new Set(run.cases.map((c) => c.level))];
  const n = { all: groups.length, running: filterGroups(groups, "running").length, failed: filterGroups(groups, "failed").length };
  const toggle = (f: string) => setExpanded((s) => { const x = new Set(s); if (x.has(f)) x.delete(f); else x.add(f); return x; });

  return (
    <div className={styles.run} data-phase={phase} data-verdict={v}>
      <section className={`widget ${styles.summary}`} aria-labelledby="run-heading">
        <h2 id="run-heading" className={styles.verdict} data-verdict={v}>
          <span className={styles.icon} data-status={v} data-phase={phase} aria-hidden="true">{VERDICT[v].icon}</span>
          {VERDICT[v].text}
        </h2>
        <p className={styles.phaseNote} role="status">
          {phase === "live" ? `Live run: statuses update every few seconds while this tab is open. Last update ${formatAge(run.updatedAt, now)}.`
            : phase === "stale" ? `The reporter has not sent an update since ${time(run.updatedAt)} (${formatAge(run.updatedAt, now)}). Statuses below are the last reported ones, not live; unfinished cases have no result.`
            : phase === "interrupted" ? `Stopped at ${time(run.updatedAt)}. Cases that did not finish have no result and are not counted as passed.`
            : phase === "recorded" ? `Older recorded snapshot from ${time(run.finishedAt)}.`
            : `Finished ${time(run.finishedAt)} (${formatAge(run.finishedAt, now)}).`}
        </p>
        <div className={styles.progress}>
          <div className={styles.bar} role="progressbar" aria-label="Reported checks with a result" aria-valuemin={0} aria-valuemax={counts.total} aria-valuenow={finished}>
            <span className={styles.barPassed} style={{ width: `${counts.total ? (counts.passed / counts.total) * 100 : 0}%` }} />
            <span className={styles.barFailed} style={{ width: `${counts.total ? (counts.failed / counts.total) * 100 : 0}%` }} />
          </div>
          <span className={styles.progressText}>{finished} of {counts.total} reported checks have a result ({pct}%){phase === "live" ? ". The run reports checks as it reaches them, so the total can still grow." : ""}</span>
        </div>
        <dl className={styles.counts}>
          {(["passed", "failed", "running", "queued", "not_run"] as const).map((s) => (
            <div key={s} data-status={s} data-zero={counts[s] === 0 || undefined}><dt><span aria-hidden="true">{STATUS_ICON[s]} </span>{phase !== "live" && (s === "running" || s === "queued") ? caseLabel({ status: s } as DashCase, phase) : STATUS_LABEL[s]}</dt><dd>{counts[s]}</dd></div>
          ))}
        </dl>
        {missing ? <p className={styles.warn} role="alert">{missing} reported case{missing === 1 ? " is" : "s are"} missing from this response. They are not counted as passed.</p> : null}
        <dl className={styles.meta}>
          <div><dt>Last updated</dt><dd>{time(run.updatedAt)}</dd></div>
          <div><dt>Candidate commit</dt><dd><code>{run.gitCommit ? run.gitCommit.slice(0, 10) : "unknown"}</code>{run.dirty === true ? " with uncommitted changes" : run.dirty === false ? " (clean tree)" : ""}</dd></div>
          <div><dt>Environment</dt><dd>Local developer machine, not the deployed site{run.seq !== null ? ` · run ${run.seq}` : ""}</dd></div>
          {levels.length ? <div><dt>Levels</dt><dd>{levels.map((l) => `${LEVEL_LABEL[l]}: ${LEVEL_HELP[l]}`).join("; ")}</dd></div> : null}
        </dl>
        {live ? null : <p className={styles.small}>The commit is the code under test when the run was made, not proof of what is deployed now.</p>}
      </section>

      <div className={styles.filters} role="group" aria-label="Filter features">
        {(["all", "running", "failed"] as const).map((f) => (
          <button key={f} type="button" className={styles.filter} aria-pressed={filter === f} onClick={() => { setFilter(f); setSelectedId(null); }}>
            {f === "all" ? "All" : f === "running" ? "Running" : "Failed"} <span className={styles.filterCount}>{n[f]}</span>
          </button>
        ))}
      </div>
      <div className={styles.workspace} data-test-workspace data-has-selection={!!selected}>
        <div className={styles.caseList} ref={listRef} data-test-case-list>
          {shown.length ? (
            <ul className={styles.cards} aria-label="Features and reported tests">
              {shown.map((g) => <FeatureCard key={g.feature} group={g} phase={phase} open={expanded.has(g.feature)}
                onToggle={() => toggle(g.feature)} selectedId={selected?.id ?? null} detailsId={detailsId} onSelect={select} />)}
            </ul>
          ) : (
            <p className={`widget ${styles.empty}`}>{groups.length === 0 ? "No cases were reported for this run." : filter === "failed" ? "No feature has a failed case." : "No feature has running or queued cases."}</p>
          )}
        </div>
        <div id={detailsId} className={styles.detailPane}>
          {selected ? <CaseDetails id={`${detailsId}-content`} c={selected} run={run} phase={phase} headingRef={headingRef} onClose={close} /> : null}
        </div>
      </div>
    </div>
  );
}

export function TestDashboard({ recorded }: { recorded: RegressionReport | null }) {
  const [snap, setSnap] = useState<Snapshot | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [problem, setProblem] = useState<Problem>(null);
  const [fetchedAt, setFetchedAt] = useState<number | null>(null);
  const [failedAt, setFailedAt] = useState<number | null>(null);
  const [loading, setLoading] = useState(false);
  const [view, setView] = useState<"latest" | "lastFinished">("latest");
  const [now, setNow] = useState(() => Date.now());
  const refresh = useRef<() => void>(() => {});

  useEffect(() => {
    let alive = true, reqId = 0, timer: ReturnType<typeof setTimeout> | undefined;
    let ctrl: AbortController | null = null;
    const schedule = (p: Parameters<typeof pollDelay>[0]) => {
      clearTimeout(timer);
      const d = pollDelay(p, visible());
      if (d !== null) timer = setTimeout(tick, d);
    };
    async function tick() {
      clearTimeout(timer);
      ctrl?.abort();
      const c = new AbortController(); ctrl = c;
      const id = ++reqId;
      let timedOut = false;
      const to = setTimeout(() => { timedOut = true; c.abort(); }, REQUEST_TIMEOUT_MS);
      setLoading(true);
      let next: Parameters<typeof pollDelay>[0] = "error";
      try {
        const res = await fetch(TEST_RUNS_URL, { signal: c.signal, cache: "no-store", headers: { Accept: "application/json" }, credentials: "omit" });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        let body: unknown = null;
        try { body = await res.json(); } catch { body = undefined; }
        if (!alive || id !== reqId) return;
        const parsed = body === undefined ? null : parseSnapshot(body);
        const t = Date.now();
        setNow(t);
        if (!parsed) { setProblem("malformed"); setFailedAt(t); }
        else {
          setSnap(parsed); setProblem(null); setFetchedAt(t); setFailedAt(null);
          next = parsed.latest ? phaseOf(parsed.latest, t) : "empty";
        }
      } catch {
        // Our own abort (newer request, hidden tab, unmount) is not a failure.
        if (!alive || id !== reqId || (c.signal.aborted && !timedOut)) return;
        setProblem("unavailable"); setFailedAt(Date.now());
      } finally {
        clearTimeout(to);
        if (alive && id === reqId) { setLoaded(true); setLoading(false); }
      }
      if (alive && id === reqId) schedule(next);
    }
    const onVisibility = () => {
      if (visible()) void tick();
      else { clearTimeout(timer); ctrl?.abort(); }
    };
    refresh.current = () => { void tick(); };
    if (visible()) void tick();
    document.addEventListener("visibilitychange", onVisibility);
    return () => { alive = false; clearTimeout(timer); ctrl?.abort(); document.removeEventListener("visibilitychange", onVisibility); };
  }, []);

  const latest = snap?.latest ?? null, lastFinished = snap?.lastFinished ?? null;
  const livePhase = latest ? phaseOf(latest, now) : null;
  // Re-evaluate heartbeat age between polls so a silent reporter turns stale on time.
  useEffect(() => {
    if (livePhase !== "live") return;
    const t = setInterval(() => { if (visible()) setNow(Date.now()); }, 1000);
    return () => clearInterval(t);
  }, [livePhase]);

  const onRefresh = useCallback(() => refresh.current(), []);
  const fallback = useMemo(() => (recorded ? fromRecorded(recorded) : null), [recorded]);
  const otherFinished = lastFinished && latest && lastFinished.id !== latest.id ? lastFinished : null;
  const run = view === "lastFinished" && otherFinished ? otherFinished : latest ?? lastFinished;
  const reason = problem ?? "empty";

  return (
    <div className={styles.dashboard} data-test-dashboard data-source={run ? "live" : loaded ? "recorded" : "loading"}>
      <div className={styles.toolbar}>
        <p className={styles.small}>
          {fetchedAt ? `Checked ${formatAge(new Date(fetchedAt).toISOString(), now)}.` : loaded ? "Live status not available." : "Checking the live test-run status…"}
          {" "}Read only: this page cannot start tests.
        </p>
        <button type="button" className={styles.refresh} onClick={onRefresh} disabled={loading}>{loading ? "Checking…" : "Refresh"}</button>
      </div>

      {run && problem ? (
        <p className={styles.warn} role="alert">
          {problem === "malformed" ? "The latest response could not be read" : "The latest refresh failed"} at {time(failedAt ? new Date(failedAt).toISOString() : null)}. Showing data fetched {formatAge(fetchedAt ? new Date(fetchedAt).toISOString() : null, now)}; it may be out of date.
        </p>
      ) : null}

      {run ? (
        <>
          {otherFinished || view === "lastFinished" ? (
            <div className={styles.toolbar}>
              <p className={styles.small}>{view === "latest" ? `Last finished run: ${otherFinished!.status}, ${time(otherFinished!.finishedAt)}.` : "Showing the last finished run, not the latest one."}</p>
              <button type="button" className={styles.refresh} onClick={() => setView(view === "latest" ? "lastFinished" : "latest")}>{view === "latest" ? "Show last finished run" : "Show latest run"}</button>
            </div>
          ) : null}
          <RunView key={run.id} run={run} now={now} live />
        </>
      ) : loaded ? (
        <>
          <p className={styles.banner} role="status" data-reason={reason}>
            {reason === "malformed" ? "The live test-run service sent data this page could not read, so none of it is shown. "
              : reason === "unavailable" ? "Live test-run status is unavailable right now. "
              : "No automated run has been reported to the live service yet. "}
            {fallback
              ? `Below is the older recorded run from ${time(fallback.finishedAt)}: ${fallback.cases.length} scoped checks (${fallback.cases.filter((c) => c.level === "unit").length} unit, ${fallback.cases.filter((c) => c.level === "browser").length} browser), not the full automated suite.`
              : "No recorded run is available either, so nothing is claimed as passing."}
            {reason !== "empty" ? " The page retries while this tab is visible." : ""}
          </p>
          {fallback ? <RunView key="recorded" run={fallback} now={now} live={false} /> : null}
        </>
      ) : null}
    </div>
  );
}
