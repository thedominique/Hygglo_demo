"use client";

import Link from "next/link";
import { useCallback, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import type { Listing } from "@demo/contracts";
import { galleryIndex, listingImages, swipeDirection } from "../lib/listing-images";
import styles from "./listing-gallery.module.css";
import { Skeleton } from "./ui/skeleton";

function PhotoUnavailable({ hasPhoto }: { hasPhoto: boolean }) {
  return <div className={styles.unavailable}><svg viewBox="0 0 48 48" fill="none" aria-hidden="true"><rect x="7" y="10" width="34" height="28" rx="5" stroke="currentColor" strokeWidth="1.5" /><circle cx="17" cy="20" r="3" stroke="currentColor" strokeWidth="1.5" /><path d="m8 33 10-8 7 6 6-5 10 8" stroke="currentColor" strokeWidth="1.5" /></svg><span>{hasPhoto ? "Photo unavailable" : "No photos added yet"}</span></div>;
}

function Photo({ image, variant }: { image: ReturnType<typeof listingImages>["images"][number]; variant: "card" | "detail" }) {
  const [status, setStatus] = useState<"loading" | "loaded" | "error">("loading");
  // A cache hit may finish before React attaches load/error handlers (including hydration).
  const imageRef = useCallback((node: HTMLImageElement | null) => {
    if (node?.complete) setStatus(node.naturalWidth > 0 ? "loaded" : "error");
  }, []);
  return <div className={styles.photo} aria-busy={status === "loading"}>
    {status === "error" ? <PhotoUnavailable hasPhoto /> : <>
      {status === "loading" && <Skeleton className={styles.placeholder} />}
      <img ref={imageRef} className={`${styles.image} ${image.contain ? styles.contain : ""} ${status === "loading" ? styles.pendingImage : ""}`} src={image.src} alt={image.alt} width={800} height={600} loading={variant === "detail" ? "eager" : "lazy"} decoding="async" fetchPriority={variant === "detail" ? "high" : "low"} draggable={false} onLoad={() => setStatus("loaded")} onError={() => setStatus("error")} />
    </>}
  </div>;
}

export function ListingGallery({ listing, variant = "card" }: { listing: Listing; variant?: "card" | "detail" }) {
  // Reset the selected slide if a detail route changes listing.
  return <Gallery key={listing.id} listing={listing} variant={variant} />;
}

function Gallery({ listing, variant }: { listing: Listing; variant: "card" | "detail" }) {
  const { images, illustrative } = listingImages(listing);
  const [index, setIndex] = useState(0);
  const start = useRef<{ x: number; y: number } | null>(null);
  const suppressClick = useRef(false);
  const active = Math.min(index, Math.max(0, images.length - 1));
  const image = images[active];
  const move = (delta: number) => setIndex((current) => galleryIndex(current, delta, images.length));

  function keyboard(event: KeyboardEvent<HTMLDivElement>) {
    if (images.length < 2 || event.altKey || event.ctrlKey || event.metaKey) return;
    if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
      event.preventDefault(); event.stopPropagation(); move(event.key === "ArrowRight" ? 1 : -1);
    } else if (event.key === "Home" || event.key === "End") {
      event.preventDefault(); event.stopPropagation(); setIndex(event.key === "Home" ? 0 : images.length - 1);
    }
  }
  function pointerDown(event: PointerEvent<HTMLDivElement>) {
    suppressClick.current = false;
    if (!event.isPrimary || event.button !== 0 || (event.target as HTMLElement).closest("button")) return;
    start.current = { x: event.clientX, y: event.clientY };
  }
  function pointerUp(event: PointerEvent<HTMLDivElement>) {
    if (!start.current) return;
    const direction = swipeDirection(start.current, { x: event.clientX, y: event.clientY });
    start.current = null;
    if (direction && images.length > 1) { move(direction); suppressClick.current = true; }
  }
  // Only the selected photo exists in the DOM. A URL change gets independent load/error state.
  const photo = image ? <Photo key={image.src} image={image} variant={variant} /> : <PhotoUnavailable hasPhoto={false} />;

  return <div className={`${styles.gallery} ${variant === "detail" ? styles.detail : ""}`} role="group" aria-roledescription={images.length > 1 ? "carousel" : undefined} aria-label={`${listing.title} photos`} onKeyDown={keyboard}>
    <div className={`hd-card__media ${styles.viewport}`} onPointerDown={pointerDown} onPointerUp={pointerUp} onPointerCancel={() => { start.current = null; }} onPointerLeave={() => { start.current = null; }} onClickCapture={(event) => {
      if (suppressClick.current) { event.preventDefault(); event.stopPropagation(); suppressClick.current = false; }
    }}>
      {variant === "card" ? <Link className={styles.imageLink} href={`/listings/${listing.id}`} prefetch={false} aria-label={`View ${listing.title}`}>{photo}</Link> : photo}
      {images.length > 1 && <>
        <button className={`hd-btn hd-btn--photo hd-btn--icon hd-card__nav ${styles.arrow} ${styles.previous}`} type="button" onClick={() => move(-1)} aria-label={`Previous photo of ${listing.title}`}><svg viewBox="0 0 20 20" fill="none" aria-hidden="true"><path d="m12 5-5 5 5 5" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" /></svg></button>
        <button className={`hd-btn hd-btn--photo hd-btn--icon hd-card__nav ${styles.arrow} ${styles.next}`} type="button" onClick={() => move(1)} aria-label={`Next photo of ${listing.title}`}><svg viewBox="0 0 20 20" fill="none" aria-hidden="true"><path d="m8 5 5 5-5 5" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" /></svg></button>
        <div className={styles.dots} role="group" aria-label="Choose a photo">{images.map((_, number) => <button key={number} type="button" className={styles.dot} aria-label={`Show photo ${number + 1} of ${images.length} of ${listing.title}`} aria-current={number === active ? "true" : undefined} onClick={() => setIndex(number)}><span aria-hidden="true" /></button>)}</div>
      </>}
    </div>
    {variant === "detail" && <div className={styles.caption}>{illustrative ? <span><a href="/demo-images/credits.txt" target="_blank" rel="noreferrer" title="Image credits and licences">{image?.artwork ? "Original demo illustration" : "Illustrative demo photos"}</a>{image?.detailOf ? " · detail crop of photo 1" : ""}</span> : <span>{images.length ? "Listing photos" : "Listing photo"}</span>}{images.length > 0 && <span aria-live="polite" aria-atomic="true">{active + 1} / {images.length}</span>}</div>}
  </div>;
}
