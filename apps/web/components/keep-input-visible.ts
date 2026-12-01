/** Pure: how far to scroll a container so `target` clears the visible bottom/top with `margin`. */
export function visibleDelta(target: { top: number; bottom: number }, visible: { top: number; bottom: number }, margin: number): number {
  if (target.bottom + margin > visible.bottom) return target.bottom + margin - visible.bottom;
  if (target.top - margin < visible.top) return target.top - margin - visible.top;
  return 0;
}

/**
 * While `input` is focused: fit the enclosing dialog into the VisualViewport
 * (so an on-screen keyboard does not cover it) and scroll the dialog, never
 * the page when in a dialog (outside a dialog: nearest scroll parent, else the window), so the input stays visible. Re-runs on visualViewport
 * resize/scroll, dialog resize and window resize. Returns a cleanup.
 * Emulated viewport shrink is not a physical keyboard.
 */
export function keepInputVisible(input: HTMLElement, margin = 16): () => void {
  const dialog = input.closest("dialog") as HTMLElement | null;
  const vv = window.visualViewport;
  let raf = 0;
  const run = () => {
    raf = 0;
    const top = vv ? vv.offsetTop : 0, height = vv ? vv.height : window.innerHeight;
    if (dialog) {
      const shrunk = vv ? window.innerHeight - vv.height > 1 : false;
      if (shrunk) {
        dialog.style.setProperty("--kb-top", `${Math.round(top + 8)}px`);
        dialog.style.setProperty("--kb-height", `${Math.round(height - 16)}px`);
        dialog.setAttribute("data-keyboard", "true");
      } else { dialog.removeAttribute("data-keyboard"); dialog.style.removeProperty("--kb-top"); dialog.style.removeProperty("--kb-height"); }
    }
    const r = input.getBoundingClientRect();
    const box = dialog ? dialog.getBoundingClientRect() : { top, bottom: top + height };
    const visible = { top: Math.max(top, box.top), bottom: Math.min(top + height, box.bottom) };
    const delta = visibleDelta(r, visible, margin);
    if (!delta) return;
    // Dialog: scroll it. Otherwise (e.g. an inline page form): nearest scrollable ancestor, else the window.
    const host = dialog ?? scrollParent(input);
    if (host) host.scrollTop += delta; else window.scrollBy({ top: delta, left: 0, behavior: "auto" });
  };
  const schedule = () => { if (!raf) raf = requestAnimationFrame(run); };
  schedule();
  vv?.addEventListener("resize", schedule); vv?.addEventListener("scroll", schedule);
  window.addEventListener("resize", schedule);
  const ro = typeof ResizeObserver === "function" && dialog ? new ResizeObserver(schedule) : null;
  if (ro && dialog) { ro.observe(dialog); if (dialog.firstElementChild) ro.observe(dialog.firstElementChild); }
  return () => {
    if (raf) cancelAnimationFrame(raf);
    vv?.removeEventListener("resize", schedule); vv?.removeEventListener("scroll", schedule);
    window.removeEventListener("resize", schedule); ro?.disconnect();
    if (dialog) { dialog.removeAttribute("data-keyboard"); dialog.style.removeProperty("--kb-top"); dialog.style.removeProperty("--kb-height"); }
  };
}

function scrollParent(el: HTMLElement): HTMLElement | null {
  for (let p = el.parentElement; p && p !== document.body && p !== document.documentElement; p = p.parentElement) {
    const o = getComputedStyle(p).overflowY;
    if ((o === "auto" || o === "scroll") && p.scrollHeight > p.clientHeight) return p;
  }
  return null;
}
