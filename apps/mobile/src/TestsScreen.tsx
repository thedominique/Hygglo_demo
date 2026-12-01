import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Alert, Share, Text, View } from "react-native";
import { useApp, type MobileRoute } from "./state/AppContext";
import { useColors } from "./theme";
import { Body, Button, Card, Chip, EmptyState, ErrorNotice, Field, Loading, Row, Screen, Title } from "./ui";
import { useRemote } from "./useRemote";
import { getStored, setStored } from "./lib/persistence";
import { BUCKET_LABELS, BUCKET_ORDER, RUN_STATUS_LABEL, formatDuration, formatTimestamp, groupByFeature, groupVerdict, overallCounts, parseTestRuns, shortRevision, shownRun } from "./lib/testRuns";
import { CHECKLIST_GROUPS, MANUAL_CASES, STORAGE_KEY, counts, emptyStore, exportJson, failureStats, hydrate, resetRun, serialize, setNote, setStatus, willDropOnReset, type CaseStatus, type Store } from "./lib/manualChecklist";

function Automated() {
  const { revision } = useApp();
  const colors = useColors();
  const { state, retry, refresh } = useRemote("/test-runs", parseTestRuns, [revision]);
  const active = state.status === "ready" && (() => { const r = shownRun(state.data); return !!r && r.status === "running" && !r.stale; })();
  useEffect(() => {
    if (!active) return;
    const t = setInterval(refresh, 5000);
    return () => clearInterval(t);
  }, [active, refresh]);
  const [openFeature, setOpenFeature] = useState<string | null>(null);
  if (state.status === "loading") return <Loading label="Loading test report…" />;
  if (state.status === "error") return <Card><ErrorNotice message={state.message} /><Button title="Retry" onPress={retry} /></Card>;
  const run = shownRun(state.data);
  if (!run) return <EmptyState title="No test run reported yet" body="The server has not received a run from the developer machine. Nothing is shown as passed until it does."><Button title="Refresh" secondary onPress={retry} /></EmptyState>;
  const groups = groupByFeature(run.cases);
  const totals = overallCounts(run.cases);
  const tone = (b: string) => b === "passed" ? colors.success : b === "failed" ? colors.error : colors.muted;
  return (
    <>
      <Card>
        <Text style={{ color: colors.ink, fontSize: 18, fontWeight: "700" }}>{RUN_STATUS_LABEL[run.status]}{run.stale ? " · stale" : ""}</Text>
        <Body muted>Revision {shortRevision(run)} · reported by the developer's local test run, not run by this app</Body>
        <Body muted>Started {formatTimestamp(run.startedAt)} · updated {formatTimestamp(run.updatedAt)}{run.finishedAt ? ` · finished ${formatTimestamp(run.finishedAt)}` : ""}</Body>
        {active ? <Body muted>Updating every 5 seconds while the run is active.</Body> : null}
        <Body muted>Report generated {formatTimestamp(state.data.generatedAt)}</Body>
        {run.stale ? <Body>This run stopped updating; its running cases may never finish.</Body> : null}
        {run.status === "interrupted" ? <Body>This run was interrupted before it finished.</Body> : null}
        <Row>{BUCKET_ORDER.map(b => <Text key={b} style={{ color: tone(b), fontWeight: "700" }}>{BUCKET_LABELS[b]} {totals[b]}</Text>)}</Row>
        {run.cases.length === 0 ? <Body muted>The run reported no cases.</Body> : null}
        <Button title="Refresh" secondary onPress={retry} />
      </Card>
      {groups.map(g => {
        const v = groupVerdict(g), expanded = openFeature === g.feature;
        return (
          <Card key={g.feature}>
            <Text accessibilityRole="button" accessibilityState={{ expanded }} onPress={() => setOpenFeature(expanded ? null : g.feature)} style={{ color: colors.ink, fontSize: 17, fontWeight: "700", minHeight: 32 }}>{g.label} — {BUCKET_LABELS[v]} {expanded ? "−" : "+"}</Text>
            <Row>{BUCKET_ORDER.map(b => <Text key={b} style={{ color: tone(b) }}>{BUCKET_LABELS[b]} {g.counts[b]}</Text>)}</Row>
            {expanded ? g.cases.map(c => (
              <View key={c.id} style={{ gap: 2, paddingTop: 6 }}>
                <Body>{c.name}</Body>
                <Text style={{ color: tone(c.status === "passed" ? "passed" : c.status === "failed" ? "failed" : "x"), fontSize: 13 }}>{c.status === "not_run" ? "Not run" : c.status === "queued" ? "Not run (queued)" : c.status[0].toUpperCase() + c.status.slice(1)} · {c.level} · {formatDuration(c.durationMs)}{c.error ? ` · ${c.error}` : ""}</Text>
              </View>
            )) : null}
          </Card>
        );
      })}
    </>
  );
}

function Manual() {
  const { navigate } = useApp();
  const colors = useColors();
  const [store, setStore] = useState<Store | null>(null);
  const [issue, setIssue] = useState("");
  const [saveError, setSaveError] = useState("");
  const [group, setGroup] = useState<string>(CHECKLIST_GROUPS[0]);
  const [shareError, setShareError] = useState("");
  const loaded = useRef(false);
  useEffect(() => {
    let live = true;
    getStored(STORAGE_KEY).then(raw => {
      if (!live) return;
      const h = hydrate(raw); loaded.current = true; setStore(h.store);
      if (h.issue === "corrupt" || h.issue === "version") setIssue("Saved checklist data could not be read, so a fresh run was started.");
    }, () => { if (!live) return; loaded.current = true; setStore(emptyStore()); setIssue("Saved checklist data could not be read, so a fresh run was started."); });
    return () => { live = false; };
  }, []);
  const update = useCallback((fn: (s: Store) => Store) => {
    setStore(prev => {
      if (!prev || !loaded.current) return prev;
      const next = fn(prev);
      if (next !== prev) setStored(STORAGE_KEY, serialize(next)).then(() => setSaveError(""), () => setSaveError("Could not save on this device. Your changes are kept only until you leave this screen."));
      return next;
    });
  }, []);
  const stats = useMemo(() => store ? failureStats(store) : [], [store]);
  if (!store) return <Loading label="Loading checklist…" />;
  const c = counts(store.current);
  const cases = MANUAL_CASES.filter(k => k.group === group);
  const confirmReset = () => {
    const msg = `Archive this run (${c.pass} passed, ${c.fail} failed, ${c.notrun} not run) and start a fresh one?${willDropOnReset(store) ? " The oldest archived run will be dropped (counted)." : ""}`;
    Alert.alert("Start a new run", msg, [{ text: "Cancel", style: "cancel" }, { text: "New run", onPress: () => update(s => resetRun(s)) }]);
  };
  const share = async () => {
    setShareError("");
    try { await Share.share({ message: exportJson(store), title: "Manual test checklist" }); } catch { setShareError("Sharing is not available on this device."); }
  };
  return (
    <>
      <Card>
        <Body>Manual checks of this app. Mark each Pass or Fail yourself; the app never runs tests or marks anything for you. Results stay on this device.</Body>
        <Text style={{ color: colors.ink, fontWeight: "700" }}>Current run: {c.pass} passed · {c.fail} failed · {c.notrun} not run of {c.total}</Text>
        <Body muted>Run started {formatTimestamp(store.current.startedAt)} · {store.history.length} archived{store.droppedRuns ? ` (${store.droppedRuns} older dropped)` : ""}</Body>
        {issue ? <Body muted>{issue}</Body> : null}
        {saveError ? <ErrorNotice message={saveError} /> : null}
        {shareError ? <ErrorNotice message={shareError} /> : null}
        <Row>
          <Button title="New run" secondary onPress={confirmReset} />
          <Button title="Share JSON" secondary onPress={() => void share()} />
        </Row>
      </Card>
      {stats.length ? (
        <Card>
          <Text style={{ color: colors.ink, fontSize: 16, fontWeight: "700" }}>Frequent failures</Text>
          {stats.slice(0, 8).map(f => <Body key={f.id}>{f.title} — failed in {f.failedRuns} {f.failedRuns === 1 ? "run" : "runs"}{f.recurring ? " (recurring)" : ""}</Body>)}
        </Card>
      ) : null}
      <Row>{CHECKLIST_GROUPS.map(g => <Chip key={g} label={g} selected={g === group} onPress={() => setGroup(g)} />)}</Row>
      {cases.map(k => {
        const r = store.current.results[k.id];
        const status: CaseStatus = r?.status ?? "notrun";
        return (
          <Card key={k.id}>
            <Text style={{ color: colors.ink, fontSize: 16, fontWeight: "700" }}>{k.title}</Text>
            <Body>{k.steps}</Body>
            <Body muted>Expected: {k.expected}</Body>
            <Row>
              <Chip label="Pass" selected={status === "pass"} onPress={() => update(s => setStatus(s, k.id, status === "pass" ? "notrun" : "pass"))} />
              <Chip label="Fail" selected={status === "fail"} onPress={() => update(s => setStatus(s, k.id, status === "fail" ? "notrun" : "fail"))} />
              <Text style={{ color: status === "pass" ? colors.success : status === "fail" ? colors.error : colors.muted }}>{status === "pass" ? "Passed" : status === "fail" ? "Failed" : "Not run"}</Text>
            </Row>
            {status === "fail" ? <Field label="Note (optional)" value={r?.note ?? ""} onChangeText={t => update(s => setNote(s, k.id, t))} multiline maxLength={1000} /> : null}
            <Button title={`Open ${k.linkLabel}`} secondary onPress={() => navigate({ name: k.route } as MobileRoute)} />
          </Card>
        );
      })}
    </>
  );
}

export function TestsScreen() {
  const { navigate } = useApp();
  const [tab, setTab] = useState<"auto" | "manual">("auto");
  return (
    <Screen>
      <Title>Tests</Title>
      <Body muted>Read-only view of the automated run reported by the server, plus your own manual checklist. This app never runs tests.</Body>
      <Row>
        <Chip label="Automated" selected={tab === "auto"} onPress={() => setTab("auto")} />
        <Chip label="Manual checklist" selected={tab === "manual"} onPress={() => setTab("manual")} />
      </Row>
      {tab === "auto" ? <Automated /> : <Manual />}
      <Row>
        <Button title="Catalogue" secondary onPress={() => navigate({ name: "catalogue" })} />
        <Button title="About" secondary onPress={() => navigate({ name: "about" })} />
      </Row>
    </Screen>
  );
}
export default TestsScreen;
