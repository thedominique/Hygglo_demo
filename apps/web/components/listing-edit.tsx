"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type FormEvent } from "react";
import { listingSchema, type Category, type Listing } from "@demo/contracts";
import { useSession } from "./session-provider";
import { loginHref, marketRequest, MarketApiError } from "../lib/market-client";
import { prepareListingPhotos } from "./create-listing-photo";
import styles from "./listing-edit.module.css";

type EditableListing = Listing & { revision: number };
type Draft = { title: string; description: string; category: string; city: string; price: string; availableFrom: string; availableUntil: string };
export function ListingEdit({ id, categories }: { id: string; categories: Category[] }) {
  const { user, loading: sessionLoading } = useSession(); const router = useRouter();
  const [listing, setListing] = useState<EditableListing | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [photos, setPhotos] = useState<string[] | null>(null);
  const [busy, setBusy] = useState<"load" | "photo" | "save" | null>("load");
  const [error, setError] = useState(""); const [denied, setDenied] = useState(false);
  const [conflict, setConflict] = useState(false); const [uncertain, setUncertain] = useState(false);
  const attempt = useRef<string | null>(null); const fileInput = useRef<HTMLInputElement>(null);
  const generation = useRef(0);
  const gallery = useRef<HTMLDivElement>(null);
  const [galleryHeight, setGalleryHeight] = useState<number>();
  // Measure the natural gallery inside a stable outer box, including on rotation.
  // Only its height transitions; the file input and surrounding draft never remount.
  useLayoutEffect(() => {
    const element = gallery.current;
    if (!element) return;
    const measure = () => setGalleryHeight(element.getBoundingClientRect().height);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [listing, photos]);
  const load = useCallback(async () => {
    if (!user) return;
    const version = ++generation.current;
    setBusy("load"); setListing(null); setDraft(null); setPhotos(null); setError(""); setDenied(false); setConflict(false); setUncertain(false); attempt.current = null;
    try {
      const fresh = listingSchema.parse(await marketRequest(`/listings/${id}/edit`));
      if (fresh.owner?.id !== user.id || !Number.isInteger(fresh.revision) || (fresh.revision ?? 0) < 1) throw new Error("Could not verify this listing's owner and version. Reload to try again.");
      if (version !== generation.current) return;
      setListing(fresh as EditableListing);
      setDraft({ title: fresh.title, description: fresh.description, category: fresh.category, city: fresh.city, price: String(fresh.dailyPriceSek), availableFrom: fresh.availableFrom ?? "", availableUntil: fresh.availableUntil ?? "" });
    } catch (err) {
      if (version !== generation.current) return;
      setDenied(err instanceof MarketApiError && [401, 403, 404].includes(err.status));
      setError(err instanceof Error ? err.message : "Could not load your listing.");
    } finally { if (version === generation.current) setBusy(null); }
  }, [id, user]);
  useEffect(() => {
    if (!sessionLoading && user) void load();
    return () => { generation.current++; };
  }, [load, sessionLoading, user]);
  const update = (field: keyof Draft, value: string) => setDraft((current) => current ? { ...current, [field]: value } : current);
  async function choosePhotos(files: File[]) {
    if (!files.length || busy || uncertain || conflict) return;
    setBusy("photo"); setError("");
    try { setPhotos(await prepareListingPhotos([], files)); }
    catch (err) { setError(err instanceof Error ? err.message : "Could not open these photos."); }
    finally { setBusy(null); }
  }
  async function save(event: FormEvent) {
    event.preventDefault(); if (!draft || !listing || busy || conflict) return;
    const body = attempt.current ?? JSON.stringify({
      title: draft.title, description: draft.description, category: draft.category, city: draft.city, dailyPriceSek: Number(draft.price),
      availableFrom: draft.availableFrom || null, availableUntil: draft.availableUntil || null,
      expectedRevision: listing.revision, requestId: crypto.randomUUID(), ...(photos ? { photoDataUrls: photos } : {}),
    });
    attempt.current = body; setBusy("save"); setError("");
    try {
      const saved = listingSchema.parse(await marketRequest(`/listings/${id}/edit`, { method: "PUT", body }));
      if (saved.id !== id || saved.owner?.id !== user?.id) throw new Error("Could not verify the saved listing. Reload to check the result.");
      try { sessionStorage.setItem("demo:saved-listing", id); } catch { /* Saving does not depend on optional storage. */ }
      router.replace(`/listings/${id}?saved=1`); router.refresh();
    } catch (err) {
      if (err instanceof MarketApiError && [401, 403, 404].includes(err.status)) { setDenied(true); setListing(null); setDraft(null); }
      if (err instanceof MarketApiError && err.status === 409) { setConflict(true); setUncertain(false); }
      else if (err instanceof MarketApiError && [400, 401, 403, 404, 413, 429].includes(err.status)) { attempt.current = null; setUncertain(false); }
      else setUncertain(true); // An interrupted response may have committed; retry the exact request.
      setError(err instanceof Error ? err.message : "Could not save your listing.");
      setBusy(null);
    }
  }
  const detailHref = `/listings/${id}`;
  if (sessionLoading) return <section className={styles.panel} aria-busy="true">Checking sign-in…</section>;
  if (!user) return <section className={styles.panel}><h1 className="hd-headline">Edit <span>your listing.</span></h1><p>Sign in as the listing owner to continue.</p><Link className="hd-btn hd-btn--primary" href={loginHref(`${detailHref}/edit`)}>Sign in to continue →</Link><Link href={detailHref}>Back to listing</Link></section>;
  if (busy === "load") return <section className={styles.panel} aria-busy="true" role="status">Loading the latest listing…</section>;
  if (!listing || !draft || denied || listing.owner?.id !== user.id) return <section className={styles.panel}><h1 className="hd-headline">Edit <span>your listing.</span></h1><p role="alert">{error || "Only the owner can edit this listing."}</p>{!denied && <button className="hd-btn hd-btn--secondary" onClick={() => void load()}>Reload latest listing</button>}<Link href={detailHref}>Back to listing</Link></section>;
  const disabled = !!busy || uncertain || conflict;
  const today = new Date().toISOString().slice(0, 10);
  const maxDate = new Date(Date.now() + 365 * 86400000).toISOString().slice(0, 10);
  return <section className={styles.panel} aria-label="Edit listing" aria-busy={!!busy}>
    <p className="hd-eyebrow">Your listing</p><h1 className="hd-headline">Edit <span>your listing.</span></h1>
    <p className={styles.hint}>Update the details renters see. Existing bookings keep their original price and dates.</p>
    <form className={styles.form} onSubmit={save}>
      <fieldset disabled={disabled}>
        <label className="hd-field" htmlFor="edit-title"><span className="hd-field__label">Title</span><input id="edit-title" className="hd-input" required maxLength={160} value={draft.title} onChange={(e) => update("title", e.target.value)} /></label>
        <div className="hd-field"><label className="hd-field__label" htmlFor="edit-description">Description</label><textarea id="edit-description" className="hd-input" required maxLength={2000} value={draft.description} onChange={(e) => update("description", e.target.value)} /></div>
        <div className={styles.row}>
          <div className="hd-field"><label className="hd-field__label" htmlFor="edit-category">Category</label><select id="edit-category" className="hd-input" required value={draft.category} onChange={(e) => update("category", e.target.value)}>{categories.map((category) => <option value={category.slug} key={category.slug}>{category.name}</option>)}</select></div>
          <label className="hd-field" htmlFor="edit-price"><span className="hd-field__label">Daily price (SEK)</span><input id="edit-price" className="hd-input" type="number" min={1} max={10000} step={1} required value={draft.price} onChange={(e) => update("price", e.target.value)} /></label>
        </div>
        <label className="hd-field" htmlFor="edit-city"><span className="hd-field__label">City</span><input id="edit-city" className="hd-input" required maxLength={100} value={draft.city} onChange={(e) => update("city", e.target.value)} /></label>
        <div className={styles.availability}>
          <span className="hd-field__label">Availability</span>
          <div className={styles.choices}>
            <button type="button" className={`hd-btn ${!draft.availableFrom && !draft.availableUntil ? "hd-btn--outline" : "hd-btn--ghost"}`} aria-pressed={!draft.availableFrom && !draft.availableUntil} onClick={() => setDraft({ ...draft, availableFrom: "", availableUntil: "" })}>All dates</button>
            <button type="button" className={`hd-btn ${draft.availableFrom || draft.availableUntil ? "hd-btn--outline" : "hd-btn--ghost"}`} aria-pressed={!!draft.availableFrom || !!draft.availableUntil} onClick={() => setDraft({ ...draft, availableFrom: draft.availableFrom || today, availableUntil: draft.availableUntil || today })}>Choose dates</button>
          </div>
          <div className={styles.reveal} data-open={!!draft.availableFrom || !!draft.availableUntil} inert={!draft.availableFrom && !draft.availableUntil} aria-hidden={!draft.availableFrom && !draft.availableUntil}>
            <div className={styles.revealInner}><div className={styles.row}>
              <label className="hd-field" htmlFor="edit-from"><span className="hd-field__label">Available from</span><input id="edit-from" className="hd-input" type="date" required disabled={!draft.availableFrom && !draft.availableUntil} min={listing.availableFrom && listing.availableFrom < today ? listing.availableFrom : today} max={maxDate} value={draft.availableFrom} onChange={(e) => update("availableFrom", e.target.value)} /></label>
              <label className="hd-field" htmlFor="edit-until"><span className="hd-field__label">Available until</span><input id="edit-until" className="hd-input" type="date" required disabled={!draft.availableFrom && !draft.availableUntil} min={draft.availableFrom || today} max={maxDate} value={draft.availableUntil} onChange={(e) => update("availableUntil", e.target.value)} /></label>
            </div></div>
          </div>
          <p className={styles.hint}>Both dates are included. Active rental requests and confirmed bookings must stay within your availability.</p>
        </div>
        <div className={styles.photoField}>
          <span className="hd-field__label">Photos</span>
          <p className={styles.hint}>{photos ? "These photos will replace your entire gallery when you save. The first is the cover." : "Keep your current photos, or choose a replacement gallery of 1–5 photos. The first is the cover."}</p>
          <div className={styles.galleryFrame} style={{ height: galleryHeight }}><div ref={gallery} className={styles.gallery}>{photos ? photos.map((src, index) => <div key={index}><img src={src} alt={`Replacement listing photo ${index + 1}`} />{photos.length > 1 && <button type="button" className="hd-btn hd-btn--ghost hd-btn--sm" aria-label={`Remove replacement photo ${index + 1}`} onClick={() => setPhotos(photos.filter((_photo, i) => i !== index))}>Remove</button>}</div>) : Array.from({ length: listing.hasPhoto ? listing.photoCount ?? 1 : 0 }, (_, index) => <img key={index} src={`/api/market/listings/${id}/photos/${index}`} alt={`Current listing photo ${index + 1}`} />)}</div></div>
          <input ref={fileInput} className={styles.hidden} type="file" accept="image/*" multiple aria-label="Choose replacement photos" onChange={(e) => { const files = Array.from(e.target.files ?? []); e.target.value = ""; void choosePhotos(files); }} />
          <div className={styles.choices}><button type="button" className="hd-btn hd-btn--secondary" onClick={() => fileInput.current?.click()}>Choose replacement photos</button></div>
          <div className={styles.reveal} data-open={!!photos} inert={!photos} aria-hidden={!photos}><div className={styles.revealInner}><button type="button" className="hd-btn hd-btn--ghost" disabled={!photos} onClick={() => setPhotos(null)}>Keep current photos</button></div></div>
        </div>
      </fieldset>
      {error && <div role="alert" className={styles.error}>{error}{uncertain && <p>The response may have been interrupted after saving. Retry the same save, or reload to check the current listing.</p>}</div>}
      {(conflict || uncertain) && <button type="button" className="hd-btn hd-btn--secondary" disabled={!!busy} onClick={() => void load()}>Reload latest listing</button>}
      <div className={styles.actions}><Link className="hd-btn hd-btn--ghost" href={detailHref}>Cancel</Link><button className="hd-btn hd-btn--primary" type="submit" disabled={!!busy || conflict}>{busy === "save" ? "Saving…" : uncertain ? "Retry same save" : "Save changes"}</button></div>
    </form>
  </section>;
}
