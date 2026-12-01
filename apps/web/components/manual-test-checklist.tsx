"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import styles from "./manual-test-checklist.module.css";
import { CHECKLIST_GROUPS, MANUAL_CASES, MAX_NOTE, MAX_RUNS, counts, emptyStore, exportJson, failureStats, load, resetRun, save, setNote, setStatus, willDropOnReset, type CaseStatus, type Store } from "../lib/manual-test-checklist";

const fmt = (iso: string | null | undefined) => { if (!iso) return ""; const d = new Date(iso); return Number.isNaN(d.getTime()) ? "" : d.toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" }); };
const LABEL: Record<CaseStatus, string> = { notrun: "Not run", pass: "Pass", fail: "Fail" };
const ISSUE: Record<string, string> = { corrupt: "Saved checklist data was unreadable and was ignored. A fresh run started; the old data stays untouched until you change something.", version: "Saved checklist data is from an unknown version and was ignored. It stays untouched until you change something." };

export function ManualTestChecklist() {
  const [store, setStore] = useState<Store>(() => emptyStore());
  const [ready, setReady] = useState(false);
  const [persist, setPersist] = useState<{ ok: boolean; at?: string } | null>(null);
  const [issue, setIssue] = useState("none");
  const [confirming, setConfirming] = useState(false);
  const [exportMsg, setExportMsg] = useState("");
  const resetBtn = useRef<HTMLButtonElement>(null);
  const confirmBtn = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    let storage: Storage | null = null;
    try { storage = window.localStorage; } catch { storage = null; }
    const r = load(storage);
    setStore(r.store); setIssue(r.issue);
    setPersist(r.readable ? null : { ok: false });
    setReady(true);
  }, []);
  useEffect(() => { if (confirming) confirmBtn.current?.focus(); }, [confirming]);

  const apply = (next: Store) => {
    setStore(next);
    let storage: Storage | null = null;
    try { storage = window.localStorage; } catch { storage = null; }
    const r = save(storage, next);
    setPersist(r.ok ? { ok: true, at: new Date().toISOString() } : { ok: false });
    if (r.ok) setIssue("none");
  };
  const c = counts(store.current);
  const stats = useMemo(() => failureStats(store), [store]);
  const recurring = stats.filter(s => s.recurring);
  const closeConfirm = () => { setConfirming(false); resetBtn.current?.focus(); };

  const doExport = () => {
    try {
      const blob = new Blob([exportJson(store)], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url; a.download = `manual-test-checklist-${new Date().toISOString().slice(0, 10)}.json`;
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      setExportMsg("Download started.");
    } catch { setExportMsg("Export failed in this browser. Nothing was downloaded."); }
  };

  return (
    <section className={styles.root} aria-labelledby="mtc-h" data-manual-test-checklist>
      <h2 id="mtc-h" className={styles.h}>Manual test checklist</h2>
      <p className={styles.note}>Saved in this browser, not sent to the server. It is not tied to any demo account, so you can switch accounts while testing. Checking a case never performs an action for you.</p>
      {issue in ISSUE && <p className={styles.warn} role="alert">{ISSUE[issue]}</p>}
      {persist && !persist.ok && <p className={styles.warn} role="alert">Could not save in this browser. Your changes exist only until you leave this page.</p>}
      <div className={styles.bar}>
        <p className={styles.counts} role="status" aria-live="polite" data-testid="mtc-counts">Pass {c.pass} · Fail {c.fail} · Not run {c.notrun} of {c.total}</p>
        <p className={styles.saved} aria-live="polite">{!ready ? "Loading…" : persist?.ok ? `Saved in this browser at ${fmt(persist.at)}` : persist ? "Not saved" : "Nothing changed yet"}</p>
        <div className={styles.actions}>
          <button type="button" className={styles.btn} onClick={doExport}>Export JSON</button>
          <button type="button" className={styles.btn} ref={resetBtn} onClick={() => setConfirming(true)} aria-expanded={confirming}>Reset run</button>
        </div>
      </div>
      {exportMsg && <p className={styles.note} role="status">{exportMsg}</p>}
      {confirming && (
        <div className={styles.confirm} role="group" aria-label="Confirm reset" onKeyDown={e => { if (e.key === "Escape") { e.stopPropagation(); closeConfirm(); } }}>
          <p>Start a new run? The current run, even unfinished, is archived with its failures and notes, and every case becomes Not run.{willDropOnReset(store) ? ` History keeps the newest ${MAX_RUNS} runs, so the oldest archived run will be removed and counted. Export first if you need it.` : ""}</p>
          <button type="button" className={styles.btn} ref={confirmBtn} onClick={() => { apply(resetRun(store)); closeConfirm(); }}>Archive and start new run</button>
          <button type="button" className={styles.btn} onClick={closeConfirm}>Cancel</button>
        </div>
      )}
      <p className={styles.note} data-testid="mtc-history">Archived runs: {store.history.length} of {MAX_RUNS} kept{store.droppedRuns ? `; ${store.droppedRuns} older run${store.droppedRuns === 1 ? "" : "s"} removed at the limit` : ""}.</p>

      {CHECKLIST_GROUPS.map(g => (
        <fieldset key={g} className={styles.group}>
          <legend className={styles.legend}>{g}</legend>
          {MANUAL_CASES.filter(k => k.group === g).map(k => {
            const r = store.current.results[k.id]; const st: CaseStatus = r?.status ?? "notrun";
            return (
              <article key={k.id} className={styles.case} data-case={k.id} data-status={st}>
                <h3 className={styles.title}>{k.title}</h3>
                <p><strong>Do:</strong> {k.steps}</p>
                <p><strong>Expect:</strong> {k.expected}</p>
                <p><a href={k.href}>Open {k.linkLabel}</a></p>
                <div className={styles.radios} role="radiogroup" aria-label={`Result for ${k.title}`}>
                  {(["notrun", "pass", "fail"] as CaseStatus[]).map(v => (
                    <label key={v} className={styles.radio} data-on={st === v}>
                      <input type="radio" name={`r-${k.id}`} checked={st === v} onChange={() => apply(setStatus(store, k.id, v))} /> {LABEL[v]}
                    </label>
                  ))}
                </div>
                {r && <p className={styles.meta}>{LABEL[r.status]} recorded {fmt(r.at)}</p>}
                {r?.status === "fail" && (
                  <div className={styles.failbox}>
                    <p className={styles.meta}>Expected: {r.expected}</p>
                    <label>Note (optional, plain text, max {MAX_NOTE})
                      <textarea className={styles.ta} maxLength={MAX_NOTE} value={r.note ?? ""} onChange={e => apply(setNote(store, k.id, e.target.value))} />
                    </label>
                    <p className={styles.meta}>{(r.note ?? "").length}/{MAX_NOTE}</p>
                  </div>
                )}
              </article>
            );
          })}
        </fieldset>
      ))}

      <section aria-labelledby="mtc-f" className={styles.group}>
        <h3 id="mtc-f" className={styles.legend}>Failure history</h3>
        {stats.length === 0 ? <p className={styles.note}>No failures recorded.</p> : (
          <ul className={styles.list} data-testid="mtc-failures">
            {stats.map(s => (
              <li key={s.id} data-recurring={s.recurring} className={s.recurring ? styles.recurring : undefined}>
                <strong>{s.title}</strong>: failed in {s.failedRuns} run{s.failedRuns === 1 ? "" : "s"}, last {fmt(s.lastAt)}.
                {s.recurring && <> <em>Recurring. Candidate for an automated test (a suggestion only; nothing is created automatically).</em></>}
                {s.notes.length > 0 && <ul>{s.notes.map((n, i) => <li key={i} className={styles.pre}>{n}</li>)}</ul>}
              </li>
            ))}
          </ul>
        )}
        {recurring.length > 0 && <p className={styles.note}>{recurring.length} case{recurring.length === 1 ? "" : "s"} failed in two or more distinct runs. Clicking a result again does not add to the count.</p>}
      </section>
    </section>
  );
}
