import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Alert, Image, Linking, Pressable, Text, TextInput, View } from "react-native";
import * as Crypto from "expo-crypto";
import * as Location from "expo-location";
import { useApp } from "./state/AppContext";
import { useColors } from "./theme";
import { marketRequest, MarketError } from "./lib/market";
import { getStored, removeStored, setStored } from "./lib/persistence";
import { API_BASE_URL } from "./lib/config";
import { Body, Button, Card, Chip, EmptyState, ErrorNotice, Field, Loading, Row, Screen, Title } from "./ui";
import {
  addPhotos, applySuggestion, buildEditPayload, buildPublishPayload, CITY_CENTRES, classifyWriteFailure, draftHasContent, draftStorageKey, editDraftChanged,
  editDraftFrom, emptyDraft, makeCover, MAX_DESCRIPTION, MAX_LISTING_PHOTOS, MAX_PRICE, MIN_PRICE, movePhoto, parseEditableListing, parseStoredDraft, parseSuggestion,
  PhotoProblem, planNextStep, regenerateNeedsConfirm, remainingSlots, removePhotoAt, sameAccount, serializeDraft, step1Error, step2Error, suggestCity,
  suggestionRequest, suggestionSourceLabel, todayUtc, validateAvailability, draftBasis,
  type AvailabilityMode, type CategoryOption, type CreateDraft, type DraftPhoto, type EditableListing, type EditDraft,
} from "./lib/listingDraft";
import { deletePhotoFiles, forgetPhotos, pickPhotos, rememberPhotos, restorePhotos, type PickSource } from "./lib/listingPhotos";
import { CORRUPT_ATTEMPT_MESSAGE, MISSING_PHOTOS_MESSAGE, payloadFromPending, pendingFromPayload, pendingStorageKey, readPending, rebindPendingPhotos, runPublish, type PendingPublish } from "./lib/publishFlow";

type Step = 1 | 2 | 3;
const STEPS = ["Your item", "Description", "Review"] as const;

/** Create (no id) or edit (id) a listing. Owner-only, explicit AI, explicit publish. */
export function CreateListingScreen({ id }: { id?: string }) {
  const { user, sessionLoading, navigate } = useApp();
  if (!user) {
    if (sessionLoading) return <Screen><Loading label="Checking your sign-in…" /></Screen>;
    return <Screen><EmptyState title={id ? "Sign in to edit" : "Sign in to list an item"} body="Only signed-in owners can create or edit listings."><Button title="Sign in" onPress={() => navigate({ name: "login" })} /></EmptyState></Screen>;
  }
  return id ? <EditListing key={`${user.id}:${id}`} id={id} userId={user.id} /> : <CreateListing key={user.id} userId={user.id} />;
}

// ---------- shared ----------

/** Replacement photos for edits live apart from the create draft's photos. */
const editPhotoOwner = (userId: string) => `${userId}-edit`;

function friendlyError(error: unknown, fallback: string): string {
  if (error instanceof PhotoProblem) return error.message;
  if (error instanceof MarketError) {
    if (error.code === "listing_ai_rate_limited" || (error.status === 429)) return "Too many requests right now. Wait a minute and try again.";
    if (error.status === 413) return "These photos are too large together. Remove a photo or choose smaller ones.";
    return error.message;
  }
  return error instanceof Error && error.message ? error.message : fallback;
}

async function loadCategories(signal: AbortSignal): Promise<CategoryOption[]> {
  const raw = await marketRequest<{ items?: unknown }>("/categories", { signal });
  const items = Array.isArray(raw?.items) ? raw.items : [];
  return items.filter((c): c is CategoryOption => !!c && typeof (c as CategoryOption).slug === "string" && typeof (c as CategoryOption).name === "string")
    .map(({ slug, name }) => ({ slug, name }));
}

function confirm(title: string, message: string, action: string, onConfirm: () => void) {
  Alert.alert(title, message, [{ text: "Cancel", style: "cancel" }, { text: action, style: "destructive", onPress: onConfirm }]);
}

function Notice({ children, tone = "muted" }: { children: ReactNode; tone?: "muted" | "warning" | "success" }) {
  const c = useColors();
  const color = tone === "warning" ? c.warning : tone === "success" ? c.success : c.muted;
  return <View accessibilityLiveRegion="polite" style={{ borderRadius: 16, borderWidth: 1, borderColor: c.line, backgroundColor: c.surface, padding: 12 }}><Text style={{ color, fontSize: 14, lineHeight: 20 }}>{children}</Text></View>;
}

function StepHeader({ step }: { step: Step }) {
  const c = useColors();
  return (
    <View accessibilityRole="progressbar" accessibilityLabel={`Step ${step} of 3: ${STEPS[step - 1]}`} style={{ flexDirection: "row", gap: 8 }}>
      {STEPS.map((label, index) => {
        const active = index + 1 === step, done = index + 1 < step;
        return (
          <View key={label} style={{ flex: 1, gap: 6 }}>
            <View style={{ height: 4, borderRadius: 2, backgroundColor: active || done ? c.primary : c.line }} />
            <Text style={{ color: active ? c.ink : c.muted, fontSize: 12, fontWeight: active ? "700" : "500" }}>{index + 1}. {label}</Text>
          </View>
        );
      })}
    </View>
  );
}

function SmallButton({ label, onPress, disabled, accessibilityLabel }: { label: string; onPress: () => void; disabled?: boolean; accessibilityLabel?: string }) {
  const c = useColors();
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={accessibilityLabel ?? label} disabled={disabled} accessibilityState={{ disabled: !!disabled }} onPress={onPress} hitSlop={6}
      style={({ pressed }) => ({ minHeight: 36, minWidth: 36, paddingHorizontal: 10, borderRadius: 999, borderWidth: 1, borderColor: c.line, backgroundColor: c.surface, alignItems: "center", justifyContent: "center", opacity: disabled ? 0.35 : pressed ? 0.6 : 1 })}>
      <Text style={{ color: c.ink, fontSize: 13, fontWeight: "600" }}>{label}</Text>
    </Pressable>
  );
}

/** Native photo manager: pick 1–5, make cover, move left/right (accessible actions too), remove. */
function PhotoManager({ ownerId, photos, onChange, disabled, onError, onBusy, label = "Photos" }: { ownerId: string; photos: DraftPhoto[]; onChange: (photos: DraftPhoto[]) => void; disabled: boolean; onError: (message: string) => void; onBusy: (busy: boolean) => void; label?: string }) {
  const c = useColors();
  const [denied, setDenied] = useState<{ source: PickSource; canAskAgain: boolean } | null>(null);
  const [preparing, setPreparing] = useState(false);
  const latest = useRef(photos);
  latest.current = photos;
  const mounted = useRef(true);
  useEffect(() => () => { mounted.current = false; }, []);

  async function add(source: PickSource) {
    const limit = remainingSlots(latest.current.length);
    if (!limit) { onError("You already have 5 photos. Remove one to add another."); return; }
    setPreparing(true); onBusy(true); onError(""); setDenied(null);
    try {
      const outcome = await pickPhotos(source, limit, ownerId);
      if (!mounted.current) return;
      if (outcome.kind === "denied") { setDenied({ source: outcome.source, canAskAgain: outcome.canAskAgain }); return; }
      if (outcome.kind === "canceled") return;
      if (outcome.photos.length) onChange(addPhotos(latest.current, outcome.photos));
      if (outcome.skipped.length) onError(outcome.skipped.join(" "));
    } catch (error) {
      if (mounted.current) onError(friendlyError(error, "Could not open these photos. Try again."));
    } finally {
      if (mounted.current) { setPreparing(false); onBusy(false); }
    }
  }
  const locked = disabled || preparing;
  const full = photos.length >= MAX_LISTING_PHOTOS;
  return (
    <View style={{ gap: 10 }}>
      <Text style={{ color: c.ink, fontSize: 14, fontWeight: "600" }}>{label} ({photos.length}/{MAX_LISTING_PHOTOS})</Text>
      <Body muted>Add 1–5 photos. The first photo is the cover. Photos are resized to 1200 px JPEG on this device before upload.</Body>
      {photos.length ? (
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 12 }}>
          {photos.map((photo, index) => {
            const name = index === 0 ? "Cover photo" : `Photo ${index + 1}`;
            return (
              <View key={photo.id} accessible accessibilityLabel={`${name} of ${photos.length}`}
                accessibilityActions={[{ name: "activate", label: "Make cover" }, { name: "increment", label: "Move later" }, { name: "decrement", label: "Move earlier" }, { name: "delete", label: "Remove" }]}
                onAccessibilityAction={({ nativeEvent }) => {
                  if (locked) return;
                  if (nativeEvent.actionName === "activate") onChange(makeCover(photos, index));
                  if (nativeEvent.actionName === "increment") onChange(movePhoto(photos, index, index + 1));
                  if (nativeEvent.actionName === "decrement") onChange(movePhoto(photos, index, index - 1));
                  if (nativeEvent.actionName === "delete") onChange(removePhotoAt(photos, index));
                }}
                style={{ width: 148, gap: 6 }}>
                <View>
                  <Image source={{ uri: photo.dataUrl }} accessibilityIgnoresInvertColors style={{ width: 148, height: 111, borderRadius: 16, backgroundColor: c.field, borderWidth: index === 0 ? 2 : 1, borderColor: index === 0 ? c.primary : c.line }} />
                  {index === 0 ? <View style={{ position: "absolute", top: 8, left: 8, backgroundColor: c.primary, borderRadius: 999, paddingHorizontal: 8, paddingVertical: 2 }}><Text style={{ color: c.onPrimary, fontSize: 11, fontWeight: "700" }}>Cover</Text></View> : null}
                </View>
                <View style={{ flexDirection: "row", gap: 6, flexWrap: "wrap" }}>
                  <SmallButton label="←" accessibilityLabel={`Move ${name} earlier`} disabled={locked || index === 0} onPress={() => onChange(movePhoto(photos, index, index - 1))} />
                  <SmallButton label="→" accessibilityLabel={`Move ${name} later`} disabled={locked || index === photos.length - 1} onPress={() => onChange(movePhoto(photos, index, index + 1))} />
                  <SmallButton label="✕" accessibilityLabel={`Remove ${name}`} disabled={locked} onPress={() => onChange(removePhotoAt(photos, index))} />
                </View>
                {index > 0 ? <SmallButton label="Make cover" accessibilityLabel={`Make ${name} the cover`} disabled={locked} onPress={() => onChange(makeCover(photos, index))} /> : null}
              </View>
            );
          })}
        </View>
      ) : null}
      {preparing ? <Loading label="Preparing photos…" /> : null}
      <Row>
        <Button secondary title={photos.length ? "Add from library" : "Choose photos"} disabled={locked || full} onPress={() => void add("library")} />
        <Button secondary title="Take photo" disabled={locked || full} onPress={() => void add("camera")} />
      </Row>
      {denied ? (
        <Notice tone="warning">
          {denied.source === "camera" ? "Camera access is off." : "Photo library access is off."} You can still {denied.source === "camera" ? "choose from your library" : "take a photo with the camera"}.
          {denied.canAskAgain ? " Tap the button again to be asked once more." : " To allow it, open Settings."}
          {!denied.canAskAgain ? <Text onPress={() => void Linking.openSettings()} accessibilityRole="link" style={{ color: c.ink, fontWeight: "700" }}>{"  Open Settings"}</Text> : null}
        </Notice>
      ) : null}
    </View>
  );
}

function AutoGrowField({ label, value, onChangeText, maxLength, editable, hint }: { label: string; value: string; onChangeText: (v: string) => void; maxLength: number; editable: boolean; hint?: string }) {
  const c = useColors();
  const [height, setHeight] = useState(140);
  return (
    <View style={{ gap: 6 }}>
      <Text style={{ color: c.ink, fontSize: 14, fontWeight: "600" }}>{label}</Text>
      <TextInput accessibilityLabel={label} accessibilityHint={hint} multiline value={value} onChangeText={onChangeText} maxLength={maxLength} editable={editable} scrollEnabled={height >= 360}
        onContentSizeChange={(e) => setHeight(Math.min(360, Math.max(140, Math.ceil(e.nativeEvent.contentSize.height) + 24)))}
        placeholderTextColor={c.muted} style={{ height, borderRadius: 14, paddingHorizontal: 14, paddingVertical: 12, borderWidth: 1, borderColor: c.line, backgroundColor: c.field, color: c.ink, fontSize: 16, lineHeight: 22, textAlignVertical: "top" }} />
      <Text style={{ color: value.length > maxLength - 100 ? c.warning : c.muted, fontSize: 12, alignSelf: "flex-end" }}>{value.length}/{maxLength}</Text>
    </View>
  );
}

function DetailsFields({ value, onChange, categories, disabled }: {
  value: { description: string; category: string; price: string; city: string; mode: AvailabilityMode; from: string; until: string };
  onChange: (patch: Partial<{ description: string; category: string; price: string; city: string; cityEdited: boolean; mode: AvailabilityMode; from: string; until: string }>) => void;
  categories: CategoryOption[]; disabled: boolean;
}) {
  const c = useColors();
  const [locating, setLocating] = useState(false);
  const [locationNote, setLocationNote] = useState("");
  async function useLocation() {
    setLocating(true); setLocationNote("");
    try {
      const permission = await Location.requestForegroundPermissionsAsync();
      if (!permission.granted) { setLocationNote("Location access is off. Type your pickup city instead."); return; }
      const position = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced });
      const city = suggestCity(position.coords);
      if (city) { onChange({ city, cityEdited: true }); setLocationNote(`Nearest demo city: ${city}. Your exact position is not saved or sent.`); }
      else setLocationNote("No demo city is within 120 km. Type your pickup city instead.");
    } catch { setLocationNote("Could not get your location. Type your pickup city instead."); }
    finally { setLocating(false); }
  }
  return (
    <>
      <AutoGrowField label="Description" value={value.description} onChangeText={(description) => onChange({ description })} maxLength={MAX_DESCRIPTION} editable={!disabled} hint="Describe condition, what is included and pickup notes." />
      <View style={{ gap: 8 }}>
        <Text style={{ color: c.ink, fontSize: 14, fontWeight: "600" }}>Category</Text>
        <Row>{categories.map((cat) => <Chip key={cat.slug} label={cat.name} selected={value.category === cat.slug} onPress={disabled ? undefined : () => onChange({ category: cat.slug })} />)}</Row>
      </View>
      <Field label={`Daily price (SEK, ${MIN_PRICE}–${MAX_PRICE})`} value={value.price} onChangeText={(price) => onChange({ price: price.replace(/[^\d]/g, "").slice(0, 5) })} keyboardType="number-pad" inputMode="numeric" editable={!disabled} maxLength={5} />
      <Field label="Pickup city" value={value.city} onChangeText={(city) => onChange({ city, cityEdited: true })} editable={!disabled} maxLength={100} autoCapitalize="words" textContentType="addressCity" autoComplete="postal-address-locality" />
      <Row>
        {Object.keys(CITY_CENTRES).map((city) => <Chip key={city} label={city} selected={value.city === city} onPress={disabled ? undefined : () => onChange({ city, cityEdited: true })} />)}
      </Row>
      <Button secondary title="Use my location" loading={locating} disabled={disabled} onPress={() => void useLocation()} />
      {locationNote ? <Body muted>{locationNote}</Body> : null}
      <View style={{ gap: 8 }}>
        <Text style={{ color: c.ink, fontSize: 14, fontWeight: "600" }}>Availability</Text>
        <Row>
          <Chip label="All dates" selected={value.mode === "all"} onPress={disabled ? undefined : () => onChange({ mode: "all" })} />
          <Chip label="Date range" selected={value.mode === "range"} onPress={disabled ? undefined : () => onChange({ mode: "range" })} />
        </Row>
        {value.mode === "range" ? (
          <>
            <Field label="Available from (YYYY-MM-DD)" value={value.from} onChangeText={(from) => onChange({ from: from.replace(/[^\d-]/g, "").slice(0, 10) })} placeholder={todayUtc()} keyboardType="numbers-and-punctuation" editable={!disabled} maxLength={10} />
            <Field label="Available until (YYYY-MM-DD)" value={value.until} onChangeText={(until) => onChange({ until: until.replace(/[^\d-]/g, "").slice(0, 10) })} keyboardType="numbers-and-punctuation" editable={!disabled} maxLength={10} />
            <Body muted>Both days are included. Up to 365 days ahead.</Body>
          </>
        ) : null}
      </View>
    </>
  );
}

function buildReviewFields(draft: CreateDraft) {
  const price = Number(draft.price);
  return { title: draft.title.trim(), description: draft.description.trim(), category: draft.category, city: draft.city.trim(), dailyPriceSek: Number.isFinite(price) ? price : 0, availableFrom: undefined as string | undefined, availableUntil: undefined as string | undefined };
}

function ReviewRow({ label, value }: { label: string; value: string }) {
  const c = useColors();
  return <View style={{ gap: 2 }}><Text style={{ color: c.muted, fontSize: 13 }}>{label}</Text><Text style={{ color: c.ink, fontSize: 16, lineHeight: 22 }}>{value}</Text></View>;
}

// ---------- create ----------

type Busy = null | "restore" | "photo" | "suggest" | "publish";

function CreateListing({ userId }: { userId: string }) {
  const app = useApp();
  const { notify } = app;
  const [draft, setDraft] = useState<CreateDraft>(() => emptyDraft(userId));
  const [step, setStep] = useState<Step>(1);
  const [busy, setBusy] = useState<Busy>("restore");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [categories, setCategories] = useState<CategoryOption[] | null>(null);
  const [categoriesError, setCategoriesError] = useState("");
  // An unconfirmed publish attempt: persisted before the POST, freezes the draft until the server answers.
  const [pending, setPendingState] = useState<PendingPublish | null>(null);
  const pendingRef = useRef<PendingPublish | null>(null);
  const setPending = (next: PendingPublish | null) => { pendingRef.current = next; setPendingState(next); };
  const [publishedId, setPublishedId] = useState<string | null>(null);
  const [blocked, setBlocked] = useState(false);
  const publishing = useRef(false);
  const suggestAbort = useRef<AbortController | null>(null);
  const restored = useRef(false);
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const userRef = useRef(app.user?.id);
  userRef.current = app.user?.id;
  const today = todayUtc();
  useEffect(() => { rememberPhotos(draft.photos); }, [draft.photos]);

  // Categories, saved draft and optional profile city. None of this calls AI.
  useEffect(() => {
    const controller = new AbortController();
    loadCategories(controller.signal).then(setCategories, (e: unknown) => { if (!controller.signal.aborted) setCategoriesError(friendlyError(e, "Could not load categories.")); });
    void (async () => {
      let stored = null;
      try { stored = parseStoredDraft(await getStored(draftStorageKey(userId)), userId); } catch { stored = null; }
      let base = emptyDraft(userId);
      let nextStep: Step = 1;
      if (stored) {
        const { photos, lost } = await restorePhotos(stored.photos);
        if (controller.signal.aborted) return;
        const { v: _v, step: savedStep, photos: _p, ...fields } = stored;
        base = { ...fields, photos };
        nextStep = photos.length ? savedStep : 1;
        setNotice(lost ? `Restored your unsaved draft, but ${lost} ${lost === 1 ? "photo was" : "photos were"} no longer available. Add ${lost === 1 ? "it" : "them"} again.` : "Restored your unsaved draft.");
      }
      let saved: ReturnType<typeof readPending>;
      try { saved = readPending(await getStored(pendingStorageKey(userId)), userId); } catch { saved = { state: "corrupt" }; }
      if (controller.signal.aborted) return;
      if (saved.state === "ok") { setPending(saved.pending); nextStep = 3; setNotice(""); }
      if (saved.state === "corrupt") { setBlocked(true); setNotice(CORRUPT_ATTEMPT_MESSAGE); }
      if (!base.city) {
        try {
          const profile = await marketRequest<{ city?: unknown }>("/profile-location", { expectedUserId: userId, signal: controller.signal });
          if (typeof profile?.city === "string" && profile.city.trim()) base = { ...base, city: profile.city.trim().slice(0, 100) };
        } catch { /* profile city is an optional default */ }
      }
      if (controller.signal.aborted) return;
      restored.current = true;
      setDraft((current) => draftHasContent(current) ? current : base);
      setStep(nextStep);
      setBusy(null);
    })();
    return () => { controller.abort(); suggestAbort.current?.abort(); };
  }, [userId]);

  // Persist text + local photo file references so an interrupted draft is not lost.
  useEffect(() => {
    if (!restored.current) return;
    const timer = setTimeout(() => {
      if (!restored.current || pendingRef.current || publishing.current) return;
      const key = draftStorageKey(userId);
      void (draftHasContent(draft) ? setStored(key, serializeDraft(draft, step)) : removeStored(key)).catch(() => undefined);
    }, 400);
    return () => clearTimeout(timer);
  }, [draft, step, userId]);

  // A frozen attempt keeps every field; only photos lost from disk may be re-added (same request ID).
  const update = useCallback((patch: Partial<CreateDraft>) => {
    const frozen = pendingRef.current;
    if (frozen) {
      if (!patch.photos) return;
      const photos = patch.photos;
      setDraft((current) => "error" in payloadFromPending(frozen, current.photos) ? { ...current, photos } : current);
      return;
    }
    setDraft((current) => ({ ...current, ...patch }));
  }, []);
  const stale = !!draft.suggestion && draft.suggestion.basis !== draftBasis(draft);

  async function requestSuggestion(target: CreateDraft): Promise<boolean> {
    const controller = new AbortController();
    suggestAbort.current?.abort();
    suggestAbort.current = controller;
    setBusy("suggest"); setError("");
    try {
      const body = suggestionRequest(target);
      const raw = await marketRequest("/listings/suggestions", { method: "POST", body, expectedUserId: userId, signal: controller.signal });
      if (controller.signal.aborted || !sameAccount(userId, userRef.current)) return false;
      const parsed = parseSuggestion(raw, categories ?? []);
      setDraft((current) => applySuggestion(current, parsed, draftBasis(target)));
      return true;
    } catch (e) {
      if (!controller.signal.aborted) setError(`${friendlyError(e, "Could not draft a description.")} You can continue and write the description yourself.`);
      return false;
    } finally {
      if (suggestAbort.current === controller) { suggestAbort.current = null; setBusy(null); }
    }
  }

  async function nextFromItem() {
    const problem = step1Error(draft);
    if (problem) { setError(problem); return; }
    setError(""); setNotice("");
    const plan = planNextStep(draft);
    if (plan === "reuse") { setStep(2); return; }
    if (plan === "reuse-stale") {
      setNotice("Your title or photos changed after the description was drafted. Your edits are kept; tap Regenerate if you want a new draft.");
      setStep(2); return;
    }
    if (await requestSuggestion(draft)) setStep(2);
  }
  function continueWithoutAi() { setError(""); setStep(2); }
  function regenerate() {
    const run = () => { setNotice(""); void requestSuggestion(draft); };
    if (regenerateNeedsConfirm(draft)) confirm("Replace your edits?", "Regenerate replaces the description, category and price you edited with a new AI draft.", "Replace", run);
    else run();
  }
  function nextFromDescription() {
    const problem = categories ? step2Error(draft, categories, today) : "Categories are still loading.";
    if (problem) { setError(problem); return; }
    setError(""); setStep(3);
  }

  async function publish() {
    // Synchronous lock before the first await: a double tap can never mint or send a second attempt.
    if (publishing.current) return;
    publishing.current = true;
    try { await publishLocked(); } finally { publishing.current = false; if (alive.current) setBusy((b) => b === "publish" ? null : b); }
  }
  async function publishLocked() {
    if (!sameAccount(draft.ownerId, userRef.current) || !sameAccount(userId, userRef.current)) { setError("The signed-in account changed. This draft can only be published by the account that started it."); return; }
    if (blocked) { setError(CORRUPT_ATTEMPT_MESSAGE); return; }
    let attemptPending = pendingRef.current;
    let payload;
    if (attemptPending) {
      const rebuilt = payloadFromPending(attemptPending, draft.photos);
      if ("error" in rebuilt) {
        const rebound = rebindPendingPhotos(attemptPending, draft.photos);
        if ("error" in rebound) { setError(MISSING_PHOTOS_MESSAGE); return; }
        try { await setStored(draftStorageKey(userId), serializeDraft(draft, 3)); }
        catch { setError("Could not save this draft on the device, so nothing was sent. Free up storage and try again."); return; }
        attemptPending = rebound.pending; payload = rebound.payload;
      } else payload = rebuilt;
    } else {
      if (!categories) return;
      const built = buildPublishPayload(draft, categories, today, Crypto.randomUUID());
      if ("error" in built) { setError(built.error); return; }
      payload = built;
      attemptPending = pendingFromPayload(userId, built, draft.photos);
      if (!attemptPending) { setError("A photo could not be verified on this device. Remove it and add it again, then publish."); return; }
      // The frozen attempt is rebuilt from this exact draft, so it must be on disk before anything is sent.
      try { await setStored(draftStorageKey(userId), serializeDraft(draft, 3)); }
      catch { setError("Could not save this draft on the device, so nothing was sent. Free up storage and try again."); return; }
    }
    setBusy("publish"); setError("");
    const outcome = await runPublish(userId, attemptPending, payload, {
      isCurrent: () => alive.current && sameAccount(userId, userRef.current),
      post: (body) => marketRequest("/listings", { method: "POST", body, expectedUserId: userId }),
      getStored, setStored, removeStored,
    });
    // Storage is already settled for this owner. A replaced/unmounted screen never touches the current session's UI.
    if (!alive.current) return;
    setBusy(null);
    const finish = () => { forgetPhotos(draft.photos.map((p) => p.id)); deletePhotoFiles(draft.photos); setPending(null); setDraft(emptyDraft(userId, { city: draft.city })); setStep(1); };
    switch (outcome.kind) {
      case "not-sent": setError(outcome.message); return;
      case "deferred":
        setPending(attemptPending);
        setError("Publishing paused because your sign-in is being checked. Retry publish sends the same saved request.");
        return;
      case "other-attempt":
        setPending(outcome.pending); setStep(3);
        setError("Another publish attempt for this account is still unconfirmed. Retry it, or check My listings, before starting a new one.");
        return;
      case "uncertain":
        setPending({ ...attemptPending, dispatched: true });
        setError("We could not confirm whether the listing was published. Retry publish sends the exact same request, so it cannot create a duplicate.");
        return;
      case "rejected-after-unknown":
        setPending({ ...attemptPending, dispatched: true });
        setError(`${friendlyError(outcome.error, "The retry was refused.")} An earlier attempt may already have published this listing, so the draft stays locked. Check My listings, or retry publish later; it sends the same request.`);
        return;
      case "rejected": setPending(null); setError(friendlyError(outcome.error, "Could not publish the listing.")); return;
      case "already-published":
        finish();
        if (sameAccount(userId, userRef.current)) app.invalidate();
        setNotice("This listing was already published by an earlier attempt. Find it in My listings.");
        return;
      case "published":
        finish();
        if (!sameAccount(userId, userRef.current)) { setPublishedId(outcome.id); return; }
        app.invalidate();
        notify("Listing published");
        app.goBack();
        app.navigate({ name: "listing", id: outcome.id });
    }
  }

  function discard() {
    confirm("Discard this draft?", "Your title, photos and description will be removed from this device.", "Discard", () => {
      if (!alive.current || !sameAccount(userId, userRef.current) || pendingRef.current || publishing.current) return;
      suggestAbort.current?.abort();
      forgetPhotos(draft.photos.map((p) => p.id));
      deletePhotoFiles(draft.photos);
      setDraft(emptyDraft(userId, { city: draft.city }));
      setStep(1); setError(""); setNotice("");
      void removeStored(draftStorageKey(userId)).catch(() => undefined);
    });
  }

  const locked = busy !== null || pending !== null || blocked;
  const missingPhotos = !!pending && "error" in payloadFromPending(pending, draft.photos);
  if (busy === "restore") return <Screen><Loading label="Opening your draft…" /></Screen>;
  if (publishedId) return <Screen><EmptyState title="Listing published" body="Your listing is live."><Button title="Open listing" onPress={() => app.navigate({ name: "listing", id: publishedId })} /></EmptyState></Screen>;
  // While an attempt is frozen, review shows exactly what will be (re)sent.
  const shown = pending ? pending.fields : buildReviewFields(draft);
  const categoryName = categories?.find((c) => c.slug === shown.category)?.name ?? shown.category;
  const availability = shown.availableFrom && shown.availableUntil ? `${shown.availableFrom} to ${shown.availableUntil} (both days included)`
    : pending ? "All dates" : (() => { const a = validateAvailability({ mode: draft.mode, from: draft.from, until: draft.until }, today); return a.ok ? a.summary : a.error; })();

  return (
    <Screen>
      <Title>List an item</Title>
      <StepHeader step={step} />
      {notice ? <Notice>{notice}</Notice> : null}
      {categoriesError ? <ErrorNotice message={categoriesError} /> : null}
      {step === 1 ? (
        <Card>
          <Field label="Title" value={draft.title} onChangeText={(title) => update({ title })} placeholder="For example: Cordless drill with two batteries" maxLength={160} editable={!locked} returnKeyType="done" autoCapitalize="sentences" />
          <PhotoManager ownerId={userId} photos={draft.photos} onChange={(photos) => update({ photos })} disabled={locked} onError={setError} onBusy={(b) => setBusy(b ? "photo" : null)} />
          <Body muted>Next step drafts a description, category and price from your title and cover photo. Nothing is sent until you tap it.</Body>
          {error ? <ErrorNotice message={error} /> : null}
          <Button title={busy === "suggest" ? "Drafting…" : "Next step"} loading={busy === "suggest"} disabled={locked || !categories} onPress={() => void nextFromItem()} />
          {error && !step1Error(draft) && busy === null ? <Button secondary title="Continue without AI draft" onPress={continueWithoutAi} /> : null}
          {draftHasContent(draft) ? <Button secondary title="Discard draft" disabled={locked} onPress={discard} /> : null}
        </Card>
      ) : null}
      {step === 2 && categories ? (
        <Card>
          {draft.suggestion ? <Notice tone={stale ? "warning" : "muted"}>{stale ? "Drafted before your latest title or photo change. " : ""}{suggestionSourceLabel(draft.suggestion.source)}</Notice> : <Notice>Write your own description, or go back and tap Next step to get an AI draft.</Notice>}
          <DetailsFields value={draft} onChange={update} categories={categories} disabled={locked} />
          {error ? <ErrorNotice message={error} /> : null}
          <Button title="Review" disabled={locked} onPress={nextFromDescription} />
          <Row>
            <Button secondary title="Back" disabled={locked} onPress={() => { setError(""); setStep(1); }} />
            <Button secondary title={busy === "suggest" ? "Regenerating…" : "Regenerate"} loading={busy === "suggest"} disabled={locked || !!step1Error(draft)} onPress={regenerate} />
          </Row>
        </Card>
      ) : null}
      {step === 3 ? (
        <Card>
          {draft.photos[0] ? <Image source={{ uri: draft.photos[0].dataUrl }} accessibilityLabel="Cover photo" style={{ width: "100%", aspectRatio: 4 / 3, borderRadius: 18 }} /> : null}
          <ReviewRow label="Title" value={shown.title} />
          <ReviewRow label="Photos" value={`${draft.photos.length} ${draft.photos.length === 1 ? "photo" : "photos"}, first is the cover`} />
          <ReviewRow label="Description" value={shown.description} />
          <ReviewRow label="Category" value={categoryName} />
          <ReviewRow label="Daily price" value={`${shown.dailyPriceSek} SEK per day`} />
          <ReviewRow label="Pickup city" value={shown.city} />
          <ReviewRow label="Availability" value={availability} />
          {draft.suggestion ? <Body muted>{suggestionSourceLabel(draft.suggestion.source)}</Body> : null}
          {missingPhotos ? <PhotoManager ownerId={userId} photos={draft.photos} onChange={(photos) => update({ photos })} disabled={busy !== null} onError={setError} onBusy={(b) => setBusy(b ? "photo" : null)} /> : null}
          {pending ? (
            <Notice tone="warning">Your last publish attempt was not confirmed. Retry publish sends the exact same request, so it cannot create a duplicate. Editing is paused until the server answers.</Notice>
          ) : <Body muted>Nothing is public until you tap Publish listing.</Body>}
          {error ? <ErrorNotice message={error} /> : null}
          <Button title={pending ? "Retry publish" : "Publish listing"} loading={busy === "publish"} disabled={busy !== null} onPress={() => void publish()} />
          {pending ? (
            <Row>
              <Button secondary title="Check My listings" disabled={busy !== null} onPress={() => app.navigate({ name: "my-listings" })} />
            </Row>
          ) : null}
          <Button secondary title="Back" disabled={locked} onPress={() => { setError(""); setStep(2); }} />
        </Card>
      ) : null}
    </Screen>
  );
}

// ---------- edit ----------

function EditListing({ id, userId }: { id: string; userId: string }) {
  const app = useApp();
  const { notify } = app;
  const c = useColors();
  const [listing, setListing] = useState<EditableListing | null>(null);
  const [draft, setDraft] = useState<EditDraft | null>(null);
  const [photos, setPhotos] = useState<DraftPhoto[] | null>(null);
  const [categories, setCategories] = useState<CategoryOption[]>([]);
  const [busy, setBusy] = useState<null | "load" | "photo" | "save">("load");
  const [loadError, setLoadError] = useState("");
  const [denied, setDenied] = useState(false);
  const [error, setError] = useState("");
  const [conflict, setConflict] = useState(false);
  // After an unconfirmed save the form is frozen and Retry sends the identical body; expectedRevision
  // also makes a later different save fail as stale instead of applying twice.
  const [uncertain, setUncertainState] = useState(false);
  const uncertainRef = useRef(false);
  const setUncertain = (value: boolean) => { uncertainRef.current = value; setUncertainState(value); };
  const frozenPayload = useRef<ReturnType<typeof buildEditPayload> | null>(null);
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const [reload, setReload] = useState(0);
  const attempt = useRef<string | null>(null);
  const userRef = useRef(app.user?.id);
  userRef.current = app.user?.id;

  useEffect(() => {
    const controller = new AbortController();
    setBusy("load"); setLoadError(""); setDenied(false); setConflict(false); setUncertain(false); setError(""); attempt.current = null; frozenPayload.current = null;
    Promise.all([
      marketRequest(`/listings/${encodeURIComponent(id)}/edit`, { expectedUserId: userId, signal: controller.signal }),
      loadCategories(controller.signal),
    ]).then(([raw, cats]) => {
      const parsed = parseEditableListing(raw, id, userId);
      setListing(parsed); setDraft(editDraftFrom(parsed)); setPhotos(null); setCategories(cats); setBusy(null);
    }, (e: unknown) => {
      if (controller.signal.aborted) return;
      if (e instanceof MarketError && (e.status === 403 || e.status === 404)) setDenied(true);
      else setLoadError(friendlyError(e, "Could not load this listing."));
      setBusy(null);
    });
    return () => controller.abort();
  }, [id, userId, reload]);

  const patch = useCallback((next: Partial<EditDraft>) => { if (uncertainRef.current) return; setDraft((current) => current ? { ...current, ...next } : current); attempt.current = null; }, []);
  const changed = useMemo(() => !!draft && !!listing && editDraftChanged(draft, listing, photos), [draft, listing, photos]);

  async function save() {
    if (!draft || !listing) return;
    if (!sameAccount(listing.ownerId, userRef.current)) { setError("The signed-in account changed. Only the owner can save this listing."); return; }
    attempt.current ??= Crypto.randomUUID();
    const payload = uncertainRef.current && frozenPayload.current ? frozenPayload.current : buildEditPayload(draft, listing, photos, categories, todayUtc(), attempt.current);
    if ("error" in payload) { setError(payload.error); return; }
    frozenPayload.current = payload;
    setBusy("save"); setError("");
    try {
      await marketRequest(`/listings/${encodeURIComponent(id)}/edit`, { method: "PUT", body: payload, expectedUserId: userId });
      if (!alive.current) return;
      setUncertain(false); frozenPayload.current = null;
      if (photos) deletePhotoFiles(photos);
      if (!sameAccount(userId, userRef.current)) { setError("The signed-in account changed while saving. Reload before trying again."); return; }
      attempt.current = null;
      app.invalidate();
      notify("Changes saved");
      app.goBack();
      app.navigate({ name: "listing", id });
    } catch (e) {
      if (!alive.current) return;
      const handling = e instanceof MarketError && e.code !== "invalid_response" ? classifyWriteFailure(e.status) : "retry-same";
      if (handling !== "retry-same") { attempt.current = null; frozenPayload.current = null; setUncertain(false); }
      if (e instanceof MarketError && e.code === "stale_listing") { setConflict(true); setError("This listing changed in another session. Reload the latest version before saving; your unsaved edits here will be replaced."); }
      else if (e instanceof MarketError && e.code === "booked_dates") setError("These dates would exclude an active rental request or confirmed booking. Keep those booked dates available.");
      else if (handling === "retry-same") { setUncertain(true); setError("We could not confirm whether your changes were saved. Tap Save again to retry safely."); }
      else setError(friendlyError(e, "Could not save the listing."));
    } finally { if (alive.current) setBusy(null); }
  }

  if (busy === "load") return <Screen><Loading label="Loading listing…" /></Screen>;
  if (denied) return <Screen><EmptyState title="Listing not available to edit" body="Only the owner can edit this listing, or it no longer exists."><Button secondary title="Back" onPress={app.goBack} /></EmptyState></Screen>;
  if (!listing || !draft) return <Screen><EmptyState title="Could not open the editor" body={loadError || "Try again."}><Button title="Reload" onPress={() => setReload((n) => n + 1)} /></EmptyState></Screen>;
  const locked = busy !== null || uncertain;

  return (
    <Screen>
      <Title>Edit listing</Title>
      {uncertain ? <Notice tone="warning">Your last save was not confirmed. Retry save sends the exact same changes; editing is paused until the server answers.</Notice> : null}
      <Card>
        <Field label="Title" value={draft.title} onChangeText={(title) => patch({ title })} maxLength={160} editable={!locked} />
        {photos ? (
          <>
            <Notice tone="warning">These photos will replace your entire gallery when you save. The first is the cover.</Notice>
            <PhotoManager ownerId={editPhotoOwner(userId)} label="Replacement photos" photos={photos} onChange={(next) => { setPhotos(next); attempt.current = null; }} disabled={locked} onError={setError} onBusy={(b) => setBusy(b ? "photo" : null)} />
            <Button secondary title="Keep current photos" disabled={locked} onPress={() => { setPhotos(null); attempt.current = null; }} />
          </>
        ) : (
          <View style={{ gap: 10 }}>
            <Text style={{ color: c.ink, fontSize: 14, fontWeight: "600" }}>Photos ({listing.photoCount})</Text>
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 10 }}>
              {Array.from({ length: listing.photoCount }, (_, index) => (
                <Image key={index} source={{ uri: `${API_BASE_URL}/v1/listings/${encodeURIComponent(id)}/photos/${index}?r=${listing.revision}` }} accessibilityLabel={index === 0 ? "Current cover photo" : `Current photo ${index + 1}`}
                  style={{ width: 104, height: 78, borderRadius: 14, backgroundColor: c.field, borderWidth: index === 0 ? 2 : 1, borderColor: index === 0 ? c.primary : c.line }} />
              ))}
            </View>
            <Body muted>Your current photos and their order stay as they are. To change them, choose a replacement gallery of 1–5 photos.</Body>
            <Button secondary title="Choose replacement photos" disabled={locked} onPress={() => setPhotos([])} />
          </View>
        )}
        <DetailsFields value={draft} onChange={(next) => { const { cityEdited: _ignored, ...rest } = next; patch(rest); }} categories={categories} disabled={locked} />
        <Body muted>Price changes here are saved as entered; no new price estimate is requested.</Body>
        {error ? <ErrorNotice message={error} /> : null}
        {conflict ? <Button secondary title="Reload latest" onPress={() => setReload((n) => n + 1)} /> : null}
        <Button title={uncertain ? "Retry save" : "Save changes"} loading={busy === "save"} disabled={busy !== null || (!uncertain && (!changed || (photos !== null && photos.length === 0)))} onPress={() => void save()} />
        <Button secondary title="Cancel" disabled={busy !== null} onPress={() => {
          if (changed) confirm("Discard changes?", "Your unsaved edits to this listing will be lost.", "Discard", app.goBack);
          else app.goBack();
        }} />
      </Card>
    </Screen>
  );
}
