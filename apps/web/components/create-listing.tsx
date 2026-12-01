"use client";

import { ProviderLogo } from "./provider-logo";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { listingSchema, type Category, type Listing } from "@demo/contracts";
import { useSession } from "./session-provider";
import { loginHref, marketRequest, MarketApiError } from "../lib/market-client";
import { prepareListingPhotos } from "./create-listing-photo";
import { PHOTO_DRAG_TYPE, makeCover, movePhoto } from "../lib/listing-photo-order";
import { todayUtc } from "../lib/catalogue-search";
import { InfoTip } from "./info-tip";
import { useLocation } from "./location-provider";
import { PUBLISHED_MARKER, acceptSuggestedCity, addDays, applyLocationCity, buildPublishInput, cityError, editCity, initialCityState, MAX_AVAILABILITY_DAYS, suggestCity, validateAvailability, type AvailabilityMode, type PublishInput } from "./create-listing-form";
import styles from "./create-listing.module.css";

type Suggestion = { description: string; category: string; dailyPriceSek: number; source: "title" | "vision"; suggestionReceipt?: string };
const steps = ["Your item", "Description", "Review"];
function SparkleIcon() {
  return <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m12 3 2.5 6.5L21 12l-6.5 2.5L12 21l-2.5-6.5L3 12l6.5-2.5L12 3Z" /></svg>;
}
function StepIcon({ step }: { step: number }) {
  return <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{step === 1 ? <><rect x="3" y="3" width="18" height="18" rx="3" /><circle cx="8" cy="8" r="1.5" /><path d="m3 17 5-5 4 4 4-6 5 7" /></> : step === 2 ? <><path d="m12 3 2.5 6.5L21 12l-6.5 2.5L12 21l-2.5-6.5L3 12l6.5-2.5L12 3Z" /><path d="m20 3 1 1m-18 16 1 1" /></> : <><rect x="5" y="3" width="14" height="18" rx="2" /><path d="m8 11 3 3 5-5M9 18h6" /></>}</svg>;
}
export function CreateListing({ categories }: { categories: Category[] }) {
  const { user, loading, error: sessionError } = useSession();
  const router = useRouter();
  const [step, setStep] = useState(1);
  const [title, setTitle] = useState("");
  const [photos, setPhotos] = useState<string[]>([]);
  const [description, setDescription] = useState("");
  const [category, setCategory] = useState(categories[0]?.slug ?? "");
  const [cityState, setCityState] = useState(initialCityState);
  const [mode, setMode] = useState<AvailabilityMode>("all");
  const [availableFrom, setAvailableFrom] = useState("");
  const [availableUntil, setAvailableUntil] = useState("");
  const { coords, status: locationStatus, requestLocation } = useLocation();
  const city = cityState.value;
  const today = todayUtc();
  const suggestedCity = suggestCity(coords);
  const [price, setPrice] = useState("100");
  const [source, setSource] = useState<Suggestion["source"] | null>(null);
  const [suggestionReceipt, setSuggestionReceipt] = useState<string | undefined>();
  const [busy, setBusy] = useState<"photo" | "suggest" | "publish" | null>(null);
  const [error, setError] = useState("");
  const [published, setPublished] = useState<Listing | null>(null);
  const [locked, setLocked] = useState(false);
  const [dragging, setDragging] = useState(false);
  const attempt = useRef<PublishInput | null>(null);
  const userId = useRef<string | undefined>(user?.id);
  userId.current = user?.id;
  const photoVersion = useRef(0);
  const photoInput = useRef<HTMLInputElement>(null);
  const cameraInput = useRef<HTMLInputElement>(null);
  const replacePhoto = useRef<number | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => { heading.current?.focus({ preventScroll: true }); }, [step]);
  // Already granted coordinates fill an untouched field once; they never overwrite the owner's edits.
  useEffect(() => { setCityState((current) => applyLocationCity(current, coords)); }, [coords?.latitude, coords?.longitude]);
  const invalidate = () => { setSource(null); setError(""); };
  async function choosePhotos(files: File[], replace: number | null = null) {
    if (!files.length || busy || locked) return;
    const version = ++photoVersion.current;
    invalidate(); setBusy("photo");
    try {
      if (replace !== null && files.length !== 1) throw new Error("Choose one photo to replace this image.");
      const result = replace === null ? await prepareListingPhotos(photos, files) : await prepareListingPhotos([], files);
      if (version === photoVersion.current) setPhotos((current) => replace === null ? result : current.map((photo, index) => index === replace ? result[0]! : photo));
    } catch (err) { if (version === photoVersion.current) setError(err instanceof Error ? err.message : "Could not open these photos."); }
    finally { if (version === photoVersion.current) setBusy(null); }
  }
  function openPhotos(index: number | null = null) {
    replacePhoto.current = index;
    if (photoInput.current) { photoInput.current.multiple = index === null; photoInput.current.click(); }
  }
  function removePhoto(index: number) {
    setPhotos((current) => current.filter((_photo, currentIndex) => currentIndex !== index)); invalidate();
  }
  // Reordering keeps the existing draft: no invalidate(), so Next step reuses it and only Regenerate asks the AI again.
  function reorderPhotos(from: number, to: number) { if (!busy && !locked) setPhotos((current) => movePhoto(current, from, to)); }
  function setCover(index: number) { if (!busy && !locked) setPhotos((current) => makeCover(current, index)); }
  async function generate(event: FormEvent, regenerate = false) {
    event.preventDefault();
    if (source && !regenerate) { setError(""); setStep(2); return; }
    setError(""); setBusy("suggest");
    try {
      const suggestion = await marketRequest<Suggestion>("/listings/suggestions", { method: "POST", body: JSON.stringify({ title, photoDataUrls: photos.slice(0, 1) }) });
      if (!["title", "vision"].includes(suggestion.source) || !categories.some((c) => c.slug === suggestion.category) || !suggestion.description || !Number.isInteger(suggestion.dailyPriceSek) || suggestion.dailyPriceSek < 1 || suggestion.dailyPriceSek > 10000) throw new Error("The suggestion could not be read. Try again.");
      setDescription(suggestion.description); setCategory(suggestion.category); setPrice(String(suggestion.dailyPriceSek)); setSource(suggestion.source); setSuggestionReceipt(suggestion.suggestionReceipt); setStep(2);
    } catch (err) { setError(err instanceof Error ? err.message : "Could not generate suggestions."); }
    finally { setBusy(null); }
  }
  async function publish(event: FormEvent) {
    event.preventDefault(); setError(""); setBusy("publish");
    let payload = attempt.current;
    if (!payload) {
      const built = buildPublishInput({ title, photos, description, category, city, price, availability: { mode, from: availableFrom, until: availableUntil } }, todayUtc(), crypto.randomUUID());
      if ("error" in built) { setError(built.error); setBusy(null); return; }
      // Keep the server receipt with the generated description even if title/cover
      // changes; the server verifies the binding and reports unknown on mismatch.
      payload = { ...built, ...(suggestionReceipt ? { suggestionReceipt } : {}) };
    }
    attempt.current = payload; setLocked(true);
    const owner = userId.current;
    try {
      const listing = listingSchema.parse(await marketRequest("/listings", { method: "POST", body: JSON.stringify(payload) }));
      if (userId.current !== owner) return; // signed out or switched account while publishing: make no success claim
      setPublished(listing);
        try { sessionStorage.setItem(PUBLISHED_MARKER, listing.id); } catch { /* storage unavailable: the owner can still open the listing from the fallback link */ }
        router.replace(`/listings/${listing.id}?published=1`);
    } catch (err) {
      // An interrupted publish may have committed. Keep the exact request for safe retry.
      if (err instanceof MarketApiError && [400, 401, 403, 413, 429].includes(err.status)) { attempt.current = null; setLocked(false); }
      setError(err instanceof Error ? err.message : "Publishing was interrupted. Retry the same request below.");
    } finally { setBusy(null); }
  }
  if (loading) return <section className={styles.panel} aria-busy="true">Checking sign-in…</section>;
  if (!user) return <section className={styles.panel}><h1 className="hd-headline">Create a <span>listing.</span></h1><p>{sessionError ?? "Sign in to add an item to the catalogue."}</p><Link className="hd-btn hd-btn--primary hd-btn--lg" href={loginHref("/create")}>Sign in to continue →</Link></section>;
  if (published) return <section className={styles.panel} role="status"><h1 className="hd-headline">Your listing was successfully published</h1><p>Opening {published.title}…</p><Link className="hd-btn hd-btn--primary hd-btn--lg" href={`/listings/${published.id}?published=1`} prefetch={false}>View your published listing →</Link></section>;
  return <section className={styles.panel} aria-label="Create a listing" aria-busy={!!busy}>
    <div className={styles.topline}><p className="hd-eyebrow">Create listing</p></div>
    <ol className={styles.progress} aria-label="Listing progress">{steps.map((label, index) => <li key={label} aria-current={step === index + 1 ? "step" : undefined} data-complete={step > index + 1}><div className={styles.progressLabel}><StepIcon step={index + 1} /><span>{index + 1}. {label}</span></div><span className={styles.track} /></li>)}</ol>
    <div key={step} className={styles.step}>
      <div className="hd-step"><span>{steps[step - 1]}</span><span className="hd-step__rule" /><span className="hd-step__count">0{step}/03</span></div>
      <h1 ref={heading} tabIndex={-1} className="hd-headline">{step === 1 ? <>What would you <span>like to lend?</span></> : step === 2 ? <>Describe <span>your item.</span></> : <>Ready to <span>publish?</span></>}</h1>
      {step === 1 && <form onSubmit={generate} className={styles.form}>
        <fieldset disabled={!!busy || locked}>
          <label className="hd-field" htmlFor="listing-title"><span className="hd-field__label">Title</span><input className="hd-input" id="listing-title" maxLength={160} required value={title} placeholder="For example: Cordless drill" onChange={(e) => { setTitle(e.target.value); invalidate(); }} /></label>
          <div className={styles.photoField}>
            <div className={styles.photoHeading}><span className="hd-field__label">Photos <InfoTip label="About photos and suggestions">JPEG, PNG and WebP; HEIC only where your browser can open it. Saved as optimized JPEG, metadata removed. Only the cover photo and title are sent to OpenAI, once, on Next step or Regenerate.</InfoTip></span><span>{photos.length}/5 · first photo is the cover</span></div>
            <input ref={photoInput} className={styles.visuallyHidden} id="listing-photos" type="file" aria-label="Choose listing photos" tabIndex={-1} accept="image/*" multiple onChange={(e) => { const files = Array.from(e.target.files ?? []), replace = replacePhoto.current; e.target.value = ""; e.target.multiple = true; replacePhoto.current = null; void choosePhotos(files, replace); }} />
            <input ref={cameraInput} className={styles.visuallyHidden} id="listing-photo" type="file" aria-label="Take a listing photo" tabIndex={-1} accept="image/*" capture="environment" disabled={photos.length >= 5} onChange={(e) => { const files = Array.from(e.target.files ?? []); e.target.value = ""; void choosePhotos(files); }} />
            <div className={`${styles.photoGrid} ${photos.length > 1 ? styles.photoGridMultiple : ""}`}>
              {photos.map((photo, index) => <div className={styles.preview} key={`${index}-${photo.slice(-24)}`}>
                <button type="button" className={styles.photoTile} onClick={() => openPhotos(index)} aria-label={`Change photo ${index + 1}`} draggable={!busy && !locked} onDragStart={(e) => { e.dataTransfer.setData(PHOTO_DRAG_TYPE, String(index)); e.dataTransfer.effectAllowed = "move"; }} onDragOver={(e) => e.preventDefault()} onDrop={(e) => { e.preventDefault(); const from = e.dataTransfer.getData(PHOTO_DRAG_TYPE); if (from !== "") reorderPhotos(Number(from), index); else void choosePhotos(Array.from(e.dataTransfer.files), index); }}><img src={photo} alt={`Your listing photo ${index + 1}${index === 0 ? " (cover)" : ""}`} /><span className={`hd-badge ${styles.coverBadge}`} aria-current={index === 0 ? "true" : undefined}>{index === 0 ? "Cover" : `Photo ${index + 1}`}</span><span className={`hd-badge ${styles.changeBadge}`}>Change</span></button>
                <div className={styles.photoActions}>{index > 0 && <button type="button" className={`hd-btn hd-btn--ghost hd-btn--sm ${styles.remove}`} onClick={() => setCover(index)} aria-label={`Make cover, photo ${index + 1}`}>Make cover</button>}
                <button type="button" className={`hd-btn hd-btn--ghost hd-btn--sm ${styles.remove}`} onClick={() => removePhoto(index)} aria-label={`Remove photo ${index + 1}`}>Remove</button></div>
              </div>)}
              {photos.length < 5 && <button type="button" className={`${styles.photoTile} ${styles.addPhoto}`} data-dragging={dragging} aria-label={photos.length ? "Add another photo" : "Choose a photo"} aria-describedby="photo-help" onClick={() => openPhotos()} onDragOver={(e) => { e.preventDefault(); if (!busy) setDragging(true); }} onDragLeave={() => setDragging(false)} onDrop={(e) => { e.preventDefault(); setDragging(false); void choosePhotos(Array.from(e.dataTransfer.files)); }}><StepIcon step={1} /><span>{photos.length ? "Add photo" : "Add a photo"}</span><small>Choose or drop here</small></button>}
            </div>
            <div className={styles.photoHeading}><small id="photo-help">1 required · up to 5 photos</small><button type="button" className="hd-btn hd-btn--ghost hd-btn--sm" disabled={photos.length >= 5} onClick={() => cameraInput.current?.click()}>Take a photo</button></div>
          </div>
        </fieldset>
        <div className={styles.actions}><button type="submit" className="hd-btn hd-btn--primary hd-btn--lg" disabled={!!busy || locked || !title.trim() || !photos.length || !categories.length}>{busy === "suggest" ? "Preparing suggestions…" : "Next step →"}</button></div>
      </form>}
      {step === 2 && <form className={styles.form} onSubmit={(event) => { event.preventDefault(); const problem = cityError(city) ?? (() => { const result = validateAvailability({ mode, from: availableFrom, until: availableUntil }, today); return result.ok ? null : result.error; })(); if (problem) { setError(problem); return; } setError(""); setStep(3); }}>
        <div className={styles.toolbar}>
          <button type="button" id="regenerate-suggestions" className={`hd-btn hd-btn--secondary hd-btn--sm ${styles.regenerate}`} disabled={!!busy || locked} onClick={(event) => { void generate(event, true); }}>{source === "vision" ? <ProviderLogo provider="openai" /> : <SparkleIcon />}{busy === "suggest" ? "Preparing suggestions…" : "Regenerate suggestions"}</button>
          <InfoTip label="About these suggestions">{source === "vision" ? "Drafted from your title and cover photo." : "Drafted from your title only."} Cover photo and title are sent to OpenAI when you ask. Price is an estimate.</InfoTip>
        </div>
        <fieldset disabled={!!busy || locked}>
          <div className="hd-field"><label className="hd-field__label" htmlFor="listing-description">Description</label><textarea className="hd-input" id="listing-description" value={description} onChange={(e) => setDescription(e.target.value)} maxLength={2000} required rows={4} /></div>
          <div className={styles.fieldRow}>
            <div className="hd-field"><label className="hd-field__label" htmlFor="listing-category">Category</label><select className="hd-select" id="listing-category" value={category} onChange={(e) => setCategory(e.target.value)} required>{categories.map((item) => <option key={item.slug} value={item.slug}>{item.name}</option>)}</select></div>
            <label className="hd-field" htmlFor="listing-price"><span className="hd-field__label">Daily price (SEK)</span><input className="hd-input" id="listing-price" type="number" min={1} max={10000} step={1} value={price} onChange={(e) => setPrice(e.target.value)} required /></label>
          </div>
          <div className={styles.cityField}>
            <label className="hd-field" htmlFor="listing-city"><span className="hd-field__label">Pickup city</span><input className="hd-input" id="listing-city" value={city} maxLength={100} required autoComplete="off" placeholder="For example: Uppsala" onChange={(e) => setCityState((current) => editCity(current, e.target.value))} /></label>
            <div className={styles.cityActions}>
              <button type="button" className="hd-btn hd-btn--ghost hd-btn--sm" disabled={locationStatus === "loading"} onClick={() => { void requestLocation(); }}>{locationStatus === "loading" ? "Locating…" : "Use my location"}</button>
              {suggestedCity && suggestedCity !== city.trim() && <button type="button" className="hd-btn hd-btn--ghost hd-btn--sm" onClick={() => setCityState((current) => acceptSuggestedCity(current, suggestedCity))}>Use {suggestedCity}</button>}
            </div>
            <small className={styles.hint}>{suggestedCity ? `Suggested nearby city: ${suggestedCity} (approximate). ` : locationStatus === "error" ? "Location unavailable; type your city. " : ""}Only the city is published, never your position.</small>
          </div>
          <div role="radiogroup" aria-label="Availability" className={styles.availability}>
            <span className="hd-field__label">Availability</span>
            <div className={styles.modeRow}>
              <label><input type="radio" name="availability" checked={mode === "all"} onChange={() => setMode("all")} /> All dates</label>
              <label><input type="radio" name="availability" checked={mode === "range"} onChange={() => setMode("range")} /> Choose dates</label>
            </div>
            <div className={styles.dateReveal} data-open={mode === "range"} inert={mode !== "range"} aria-hidden={mode !== "range"}>
              <div className={styles.dateRevealInner}>
                <div className={styles.fieldRow}>
                  <label className="hd-field" htmlFor="listing-available-from"><span className="hd-field__label">Available from</span><input className="hd-input" id="listing-available-from" type="date" min={today} max={addDays(today, MAX_AVAILABILITY_DAYS)} value={availableFrom} onChange={(e) => setAvailableFrom(e.target.value)} required disabled={mode !== "range"} /></label>
                  <label className="hd-field" htmlFor="listing-available-until"><span className="hd-field__label">Available until</span><input className="hd-input" id="listing-available-until" type="date" min={availableFrom || today} max={addDays(today, MAX_AVAILABILITY_DAYS)} value={availableUntil} onChange={(e) => setAvailableUntil(e.target.value)} required disabled={mode !== "range"} /></label>
                </div>
                <small className={styles.hint}>Both days are included. Up to {MAX_AVAILABILITY_DAYS} days ahead.</small>
              </div>
            </div>
          </div>
        </fieldset>
        <div className={styles.actions}><button type="button" className="hd-btn hd-btn--secondary hd-btn--lg" disabled={!!busy} onClick={() => { setError(""); setStep(1); }}>Back</button><button type="submit" className="hd-btn hd-btn--primary hd-btn--lg" disabled={!!busy}>Next step →</button></div>
      </form>}
      {step === 3 && <form className={styles.form} onSubmit={publish}>
        <div className={styles.review}>
          <img className={styles.reviewPhoto} src={photos[0]} alt="Your listing cover photo" />
          <div><h2 className="h3">{title}</h2><p className={styles.reviewMeta}>{categories.find((item) => item.slug === category)?.name} · {photos.length} {photos.length === 1 ? "photo" : "photos"}</p><p className="price">SEK {price} <span className={styles.reviewMeta}>/ day</span></p><p className={styles.reviewMeta}>Pickup: {city.trim()}</p><p className={styles.reviewMeta}>Available: {mode === "all" ? "All dates" : `${availableFrom} to ${availableUntil} (both days included)`}</p></div>
        </div>
        <p className={styles.description}>{description}</p>
        {locked && !busy && <p role="status">Publishing may already have completed. Retry with the same details to safely retrieve the result without creating a duplicate.</p>}
        <div className={styles.actions}><button type="button" className="hd-btn hd-btn--secondary hd-btn--lg" disabled={!!busy || locked} onClick={() => { setError(""); setStep(2); }}>Back</button><button type="submit" className="hd-btn hd-btn--primary hd-btn--lg" disabled={!!busy}>{busy === "publish" ? "Publishing…" : locked ? "Retry publish →" : "Publish listing →"}</button></div>
      </form>}
    </div>
    {busy === "photo" && <p role="status">Preparing your photo…</p>}
    {error && <p className={styles.error} role="alert">{error}</p>}
  </section>;
}
