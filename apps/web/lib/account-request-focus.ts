/** Put a request below the measured sticky header, with breathing room in the upper viewport. */
export function requestViewportTop(headerBottom: number, viewportHeight: number): number {
  return Math.max(0, headerBottom) + Math.max(32, Math.min(120, (viewportHeight - headerBottom) * 0.2));
}

/** One-shot reveal, not scroll tracking. The returned cleanup also handles navigation/unmount. */
export function focusAccountRequest(hash: string): () => void {
  if (!hash.startsWith("#booking-")) return () => {};
  const row = document.getElementById(hash.slice(1));
  if (!row) return () => {};
  const fold = row.closest("details");
  if (fold && !fold.open) fold.open = true;
  const header = document.querySelector("[data-site-header]");
  const headerBottom = header?.getBoundingClientRect().bottom ?? 0;
  const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  window.scrollTo({ top: Math.max(0, window.scrollY + row.getBoundingClientRect().top - requestViewportTop(headerBottom, window.innerHeight)), behavior: reduced ? "instant" : "smooth" });
  row.focus({ preventScroll: true });
  row.dataset.requestHighlight = "";
  const clear = () => { delete row.dataset.requestHighlight; };
  const timer = window.setTimeout(clear, 2000);
  return () => { window.clearTimeout(timer); clear(); };
}
