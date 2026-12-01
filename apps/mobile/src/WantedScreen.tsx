import { useEffect, useMemo, useRef, useState } from "react";
import { Text } from "react-native";
import type { RentalRequestCreate } from "@demo/contracts";
import { useApp } from "./state/AppContext";
import { useColors } from "./theme";
import { Body, Button, Card, EmptyState, ErrorNotice, Field, Loading, Row, Screen, Title } from "./ui";
import { useRemote } from "./useRemote";
import { MarketError, marketRequest } from "./lib/market";
import { getStored, removeStored, setStored } from "./lib/persistence";
import { buildPayload, draftKey, loadWantedState, saveDraftLocked, submitWanted, formFromPayload, isDefiniteRejection, readPending, pendingKey, verifyCreated, emptyForm, hasErrors, listPath, newRequestId, parseDraft, parseRequest, parseRequests, parseSearchSource, validateForm, type SearchSource, type FormErrors, type WantedForm } from "./lib/wanted";

type WantedContext = { query?: unknown; city?: unknown; searchSource?: unknown; category?: unknown; startDate?: unknown; endDate?: unknown };
const text = (v: unknown, max: number) => typeof v === "string" ? v.slice(0, max) : "";

export function WantedScreen() {
  const { user, navigate, route, revision, invalidate } = useApp();
  const colors = useColors();
  const ctx: WantedContext = route.name === "wanted" ? (route as WantedContext) : {};
  const routeSource = parseSearchSource(ctx.searchSource);
  const [draftSource, setDraftSource] = useState<SearchSource | undefined>(undefined);
  const source = routeSource ?? draftSource; // a resumed draft keeps the source it was started with
  const prefill = (): WantedForm => ({ ...emptyForm(), title: text(ctx.query, 160), city: text(ctx.city, 100), category: text(ctx.category, 64), startDate: text(ctx.startDate, 10), endDate: text(ctx.endDate, 10) });
  const userId = user?.id ?? null;
  const userRef = useRef(userId); userRef.current = userId;
  const generation = useRef(0);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; generation.current++; }; }, []);
  const submitLock = useRef(false);
  const [ready, setReady] = useState(false);
  const [blocked, setBlocked] = useState(false);
  const [loadTick, setLoadTick] = useState(0);
  const [form, setForm] = useState<WantedForm>(prefill);
  const [requestId, setRequestId] = useState(() => newRequestId());
  const [errors, setErrors] = useState<FormErrors>({});
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState("");
  const [pending, setPending] = useState<RentalRequestCreate | null>(null);
  const [posted, setPosted] = useState<{ title: string | null } | null>(null);
  const [filterQ, setFilterQ] = useState("");
  const [filterCity, setFilterCity] = useState("");
  const [applied, setApplied] = useState({ q: "", city: "" });
  const draftUser = useRef<string | null>(null);

  // Whenever the signed-in account changes: drop the previous account's form state, then load only this account's draft.
  useEffect(() => {
    generation.current++; draftUser.current = null; setReady(false); setBlocked(false);
    const initial = prefill();
    const prefilled = Object.values(initial).some(Boolean);
    setPending(null); setDraftSource(undefined); setForm(initial); setRequestId(newRequestId()); setErrors({}); setSubmitError(""); setPosted(null); setSubmitting(false);
    if (!userId) return;
    let live = true;
    loadWantedState({ uid: userId, getItem: getStored }).then(({ pending: state, draftRaw }) => {
      if (!live) return;
      if (state.kind === "unreadable") { setBlocked(true); return; } // fail closed: never mint a fresh UUID while an earlier attempt may exist
      if (state.kind === "pending") setPending(state.payload);
      else { const d = parseDraft(draftRaw); if (d && !prefilled) { setForm(d.form); setRequestId(d.requestId); setDraftSource(d.source); } }
      draftUser.current = userId; setReady(true);
    }, () => { if (live) setBlocked(true); });
    return () => { live = false; };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userId, loadTick]);
  useEffect(() => {
    if (!userId || draftUser.current !== userId || posted || pending) return;
    const empty = Object.values(form).every(v => !v);
    const t = setTimeout(() => { void saveDraftLocked({ uid: userId, getItem: getStored, setItem: setStored, removeItem: removeStored }, empty ? null : JSON.stringify({ form, requestId, source })).catch(() => {}); }, 400);
    return () => clearTimeout(t);
  }, [form, requestId, posted, userId, pending, source]);

  const list = useRemote(listPath(applied.q, applied.city), parseRequests, [revision]);
  const set = (k: keyof WantedForm) => (v: string) => { setForm(f => ({ ...f, [k]: v })); setErrors(e => ({ ...e, [k]: undefined })); };
  const items = useMemo(() => list.state.status === "ready" ? list.state.data : [], [list.state]);

  const submit = async () => {
    if (!userId || submitting || !ready || submitLock.current) return;
    submitLock.current = true; // synchronous: a second tap in the same render cannot start another post
    try { await runSubmit(); } finally { submitLock.current = false; }
  };
  const runSubmit = async () => {
    if (!userId) return;
    const uid = userId, gen = generation.current;
    const isCurrent = () => mounted.current && generation.current === gen && userRef.current === uid;
    let payload = pending;
    if (!payload) {
      const found = validateForm(form);
      setErrors(found);
      if (hasErrors(found)) { setSubmitError("Fix the highlighted fields."); return; }
      try { payload = buildPayload(form, requestId, source); } catch { setSubmitError("Check the form and try again."); return; }
      setPending(payload); // freeze the fields immediately, before anything is sent
    }
    setSubmitError(""); setSubmitting(true);
    const outcome = await submitWanted({
      uid, payload, alreadyPersisted: !!pending, isCurrent,
      post: body => marketRequest("/rental-requests", { method: "POST", body, expectedUserId: uid }),
      getItem: getStored, setItem: setStored, removeItem: removeStored,
      rejectionStatus: e => e instanceof MarketError ? { status: e.status, code: e.code } : null,
    });
    if (!isCurrent()) return; // unmounted or account changed: no UI updates, no navigation
    setSubmitting(false);
    if (outcome.kind === "stale") return;
    if (outcome.kind === "conflict") { setSubmitError("A different earlier post is still unconfirmed on this device. Reload this screen to retry that one exactly."); setBlocked(true); }
    else if (outcome.kind === "not-saved") { setPending(null); setSubmitError("Could not save this post on the device, so it was not sent. Try again."); }
    else if (outcome.kind === "posted") { setPending(null); setPosted({ title: outcome.created.title }); setForm(emptyForm()); setRequestId(newRequestId()); invalidate(); }
    else if (outcome.kind === "rejected") { setPending(null); setForm(formFromPayload(payload)); setRequestId(newRequestId()); setSubmitError(outcome.message); }
    else setSubmitError(outcome.reason === "malformed"
      ? "The server replied in an unexpected way, so it is unclear whether your request was posted. Check the list below, or retry: the same post is sent with the same key and cannot be duplicated."
      : "The post may not have reached the server. Check the list below, or retry: the same post is sent with the same key and cannot be duplicated.");
  };
  return (
    <Screen>
      <Title>Wanted</Title>
      <Body muted>Tell the demo community what you want to rent. Requests are fictional, public to demo accounts, and posted only when you press Post.</Body>
      {source ? <Body muted>{source === "ai-search" ? "Started from AI search" : "Started from search"}: this is recorded only as a label on your request.</Body> : null}
      {!user ? (
        <EmptyState title="Sign in to post" body="Browsing wanted requests is open; posting needs a demo account.">
          <Button title="Sign in" onPress={() => navigate({ name: "login" })} />
        </EmptyState>
      ) : blocked ? (
        <Card>
          <ErrorNotice message="Your saved post state could not be read, so posting is paused to avoid a duplicate. Reload it to continue." />
          <Button title="Reload saved state" onPress={() => setLoadTick(t => t + 1)} />
        </Card>
      ) : !ready ? (
        <Loading label="Loading your saved draft…" />
      ) : posted ? (
        <Card>
          <Text style={{ color: colors.success, fontSize: 18, fontWeight: "700" }}>Request posted</Text>
          <Body>{posted.title ? `“${posted.title}” was posted.` : "The server accepted your request but sent an unexpected reply. Check the list below."}</Body>
          <Button title="Post another" secondary onPress={() => setPosted(null)} />
        </Card>
      ) : pending ? (
        <Card>
          <Text style={{ color: colors.ink, fontSize: 18, fontWeight: "700" }}>Post not confirmed</Text>
          <Body>“{pending.title}” · {pending.city} · {pending.startDate} → {pending.endDate}</Body>
          <Body muted>This exact post is saved on the device. Retry sends the same request with the same key, so it cannot be posted twice. The fields stay locked until the server confirms it was posted or rejects it as invalid. The list below only shows what others can see; it cannot tell this attempt apart from an earlier similar post.</Body>
          {submitError ? <ErrorNotice message={submitError} /> : null}
          <Button title="Retry exact post" loading={submitting} onPress={() => void submit()} />
        </Card>
      ) : (
        <Card>
          <Field label="What do you need?" value={form.title} onChangeText={set("title")} error={errors.title} maxLength={160} autoCapitalize="sentences" />
          <Field label="Details" value={form.description} onChangeText={set("description")} error={errors.description} multiline maxLength={2000} style={{ minHeight: 110, textAlignVertical: "top" }} />
          <Field label="City" value={form.city} onChangeText={set("city")} error={errors.city} maxLength={100} />
          <Field label="Category (optional)" value={form.category} onChangeText={set("category")} error={errors.category} maxLength={64} autoCapitalize="none" />
          <Field label="From (YYYY-MM-DD)" value={form.startDate} onChangeText={set("startDate")} error={errors.startDate} keyboardType="numbers-and-punctuation" maxLength={10} autoCorrect={false} />
          <Field label="To (YYYY-MM-DD)" value={form.endDate} onChangeText={set("endDate")} error={errors.endDate} keyboardType="numbers-and-punctuation" maxLength={10} autoCorrect={false} />
          <Body muted>1–30 days, starting today or later. Your draft is saved on this device.</Body>
          {submitError ? <ErrorNotice message={submitError} /> : null}
          <Button title="Post request" loading={submitting} onPress={() => void submit()} />
        </Card>
      )}

      <Title>Open requests</Title>
      <Card>
        <Field label="Search requests" value={filterQ} onChangeText={setFilterQ} maxLength={100} returnKeyType="search" onSubmitEditing={() => setApplied({ q: filterQ, city: filterCity })} />
        <Field label="City filter" value={filterCity} onChangeText={setFilterCity} maxLength={100} returnKeyType="search" onSubmitEditing={() => setApplied({ q: filterQ, city: filterCity })} />
        <Row>
          <Button title="Search" secondary onPress={() => setApplied({ q: filterQ, city: filterCity })} />
          <Button title="Clear" secondary onPress={() => { setFilterQ(""); setFilterCity(""); setApplied({ q: "", city: "" }); }} />
        </Row>
      </Card>
      {list.state.status === "loading" ? <Loading label="Loading requests…" /> : null}
      {list.state.status === "error" ? <Card><ErrorNotice message={list.state.message} /><Button title="Retry" onPress={list.retry} /></Card> : null}
      {list.state.status === "ready" && items.length === 0 ? <EmptyState title="No open requests" body="Nothing matches yet. Post the first one above." /> : null}
      {items.map(r => (
        <Card key={r.id}>
          <Text style={{ color: colors.ink, fontSize: 17, fontWeight: "700" }}>{r.title}</Text>
          <Body muted>{r.city}{r.category ? ` · ${r.category}` : ""} · {r.startDate} → {r.endDate}</Body>
          <Body>{r.description}</Body>
          <Body muted>Posted by {r.owner.name} · replying to requests is paused in this demo</Body>
        </Card>
      ))}
      <Row>
        <Button title="Catalogue" secondary onPress={() => navigate({ name: "catalogue" })} />
        <Button title="Create listing" secondary onPress={() => navigate({ name: "create" })} />
        <Button title="Account" secondary onPress={() => navigate({ name: "account" })} />
      </Row>
    </Screen>
  );
}
export default WantedScreen;
