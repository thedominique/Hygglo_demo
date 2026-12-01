"use client";

import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import styles from "./info-tip.module.css";

export type InfoTipProps = { label: string; children: ReactNode; className?: string };

type Box = { top: number; left: number; width: number; height: number };
export type TipPlacement = { top: number; left: number; side: "below" | "above" };

/** Gap between the icon's hit area and the tooltip, and the minimum distance kept from viewport edges. */
export const TIP_GAP = 6;
export const TIP_MARGIN = 8;
/** Grace period before closing after the pointer leaves, so it can move onto the tooltip to read it. */
export const TIP_CLOSE_DELAY_MS = 200;

/** Places the tooltip below the anchor (above when it does not fit), clamped inside the viewport. */
export function placeTip(anchor: Box, tip: { width: number; height: number }, viewport: { width: number; height: number }, margin = TIP_MARGIN, gap = TIP_GAP): TipPlacement {
  const maxLeft = Math.max(margin, viewport.width - margin - tip.width);
  const left = Math.min(Math.max(anchor.left + anchor.width / 2 - tip.width / 2, margin), maxLeft);
  const below = anchor.top + anchor.height + gap;
  const above = anchor.top - gap - tip.height;
  const fitsBelow = below + tip.height <= viewport.height - margin;
  if (fitsBelow || above < margin) {
    const top = fitsBelow ? below : Math.max(margin, Math.min(below, viewport.height - margin - tip.height));
    return { top: Math.round(top), left: Math.round(left), side: "below" };
  }
  return { top: Math.round(above), left: Math.round(left), side: "above" };
}

const supportsPopover = () => typeof HTMLElement !== "undefined" && typeof HTMLElement.prototype.showPopover === "function";

/**
 * Small "i" toggletip for non-essential explanations. The text is also the button's accessible
 * description, so screen readers hear it on focus. It opens on hover, keyboard focus and tap;
 * Escape, an outside tap or leaving closes it. Rendered as a manual popover (top layer), so it
 * shows above modal dialogs and is never clipped by an overflow container. Content must be plain,
 * non-interactive text: no links or controls.
 */
export function InfoTip({ label, children, className }: InfoTipProps) {
  const id = useId();
  const tipId = `infotip-${id.replace(/[^a-zA-Z0-9_-]/g, "")}`;
  const [open, setOpen] = useState(false);
  const pinned = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const wrap = useRef<HTMLSpanElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const tip = useRef<HTMLSpanElement>(null);

  const cancelClose = () => { if (timer.current) { clearTimeout(timer.current); timer.current = null; } };
  const close = useCallback(() => { cancelClose(); pinned.current = false; setOpen(false); }, []);
  const show = () => { cancelClose(); setOpen(true); };
  const closeSoon = () => { if (pinned.current) return; cancelClose(); timer.current = setTimeout(() => { timer.current = null; setOpen(false); }, TIP_CLOSE_DELAY_MS); };

  const position = useCallback(() => {
    const a = button.current, t = tip.current;
    if (!a || !t) return;
    const r = a.getBoundingClientRect();
    const p = placeTip({ top: r.top, left: r.left, width: r.width, height: r.height }, { width: t.offsetWidth, height: t.offsetHeight }, { width: document.documentElement.clientWidth || window.innerWidth, height: window.innerHeight });
    t.style.top = `${p.top}px`; t.style.left = `${p.left}px`; t.dataset.side = p.side;
  }, []);

  useLayoutEffect(() => {
    const t = tip.current;
    if (!t) return;
    if (supportsPopover()) {
      try { if (open && !t.matches(":popover-open")) t.showPopover(); if (!open && t.matches(":popover-open")) t.hidePopover(); } catch { /* detached or unsupported; CSS fallback still applies */ }
    }
    if (open) position();
  }, [open, position]);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      // Dismiss only the tooltip; keep an enclosing dialog open.
      event.preventDefault(); event.stopPropagation(); close();
    };
    const onPointer = (event: PointerEvent) => { if (!wrap.current?.contains(event.target as Node)) close(); };
    const onMove = () => position();
    document.addEventListener("keydown", onKey, true);
    document.addEventListener("pointerdown", onPointer, true);
    window.addEventListener("resize", onMove);
    window.addEventListener("scroll", onMove, true);
    return () => {
      document.removeEventListener("keydown", onKey, true);
      document.removeEventListener("pointerdown", onPointer, true);
      window.removeEventListener("resize", onMove);
      window.removeEventListener("scroll", onMove, true);
    };
  }, [open, close, position]);

  useEffect(() => () => cancelClose(), []);

  return <span ref={wrap} className={className ? `${styles.wrap} ${className}` : styles.wrap}
    onPointerEnter={(event) => { if (event.pointerType === "mouse") show(); }}
    onPointerLeave={(event) => { if (event.pointerType === "mouse") closeSoon(); }}
    onBlur={(event) => { if (!wrap.current?.contains(event.relatedTarget as Node | null)) close(); }}
    onClick={(event) => { event.stopPropagation(); if ((event.target as Element).closest?.("a")) event.preventDefault(); }}>
    <button ref={button} type="button" className={styles.button} aria-label={label} aria-describedby={tipId} aria-expanded={open}
      onFocus={show}
      onClick={(event) => {
        event.preventDefault();
        if (pinned.current) { close(); return; }
        pinned.current = true; show();
      }}>
      <svg className={styles.icon} viewBox="0 0 20 20" width="20" height="20" aria-hidden="true" focusable="false">
        <circle cx="10" cy="10" r="8.25" fill="none" stroke="currentColor" strokeWidth="1.5" />
        <path d="M10 9v5" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" />
        <circle cx="10" cy="6.25" r="1.1" fill="currentColor" />
      </svg>
    </button>
    <span ref={tip} id={tipId} role="tooltip" popover="manual" tabIndex={-1} className={styles.tip} data-open={open ? "true" : "false"}
      onPointerEnter={cancelClose}>{children}</span>
  </span>;
}
