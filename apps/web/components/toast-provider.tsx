"use client";

import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { ToastQueue, type Toast } from "../lib/toast-queue";
import styles from "./toast.module.css";

/** "top": centred under the sticky header. "profile": under the account avatar (or the mobile menu button). */
export type ToastPlacement = "top" | "profile";
type Notify = (placement: ToastPlacement, toast: Toast) => boolean;
const Context = createContext<Notify>(() => false);

/** Transient benign notices only. Mounted per signed-in identity, so an account switch cancels pending toasts. */
export function useToast(): Notify { return useContext(Context); }

const PLACEMENTS: ToastPlacement[] = ["top", "profile"];

export function ToastProvider({ children }: { children: ReactNode }) {
  // Lanes exist from the first render: child effects (a consumed publish marker) run before this provider's effects.
  const lanes = useRef<Record<ToastPlacement, ToastQueue> | null>(null);
  if (!lanes.current) lanes.current = { top: new ToastQueue(), profile: new ToastQueue() };
  const mounted = useRef(false);
  const [, setVersion] = useState(0);
  useEffect(() => {
    const current = lanes.current!;
    mounted.current = true;
    const bump = () => setVersion((v) => v + 1);
    const offs = PLACEMENTS.map((p) => current[p].subscribe(bump));
    bump();
    return () => {
      mounted.current = false;
      offs.forEach((off) => off());
      // A real unmount (sign-out, account switch) cancels pending toasts; a dev StrictMode re-run keeps them.
      setTimeout(() => { if (!mounted.current) PLACEMENTS.forEach((p) => current[p].close()); }, 0);
    };
  }, []);
  const notify = useCallback<Notify>((placement, toast) => lanes.current?.[placement].show(toast) ?? false, []);
  return <Context.Provider value={notify}>
    {children}
    {PLACEMENTS.map((p) => <ToastLane key={p} placement={p} lane={lanes.current?.[p] ?? null} />)}
  </Context.Provider>;
}

function visibleRect(selector: string): DOMRect | null {
  for (const el of document.querySelectorAll<HTMLElement>(selector)) {
    const r = el.getBoundingClientRect();
    if (r.width > 0 && r.height > 0) return r;
  }
  return null;
}

function ToastLane({ placement, lane }: { placement: ToastPlacement; lane: ToastQueue | null }) {
  const toast = lane?.current() ?? null;
  const [position, setPosition] = useState<CSSProperties>({});
  const place = useCallback(() => {
    const header = document.querySelector("[data-site-header]")?.getBoundingClientRect();
    const top = Math.max(8, (header?.bottom ?? 0) + 8);
    if (placement === "top") { setPosition({ top }); return; }
    const anchor = visibleRect('[data-toast-anchor="profile"]');
    const vw = document.documentElement.clientWidth;
    setPosition(anchor ? { top: Math.max(top, anchor.bottom + 8), right: Math.max(8, vw - anchor.right) } : { top, right: 8 });
  }, [placement]);
  useLayoutEffect(() => {
    if (!toast) return;
    place();
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, { passive: true });
    return () => { window.removeEventListener("resize", place); window.removeEventListener("scroll", place); };
  }, [toast, place]);
  // The live region always exists so screen readers announce text added to it; it never takes focus.
  return <div className={`${styles.region} ${placement === "top" ? styles.top : styles.profile}`} style={position} role="status" aria-live="polite" aria-atomic="true" data-toast-region={placement}>
    {toast && <div key={toast.key} className={`${styles.toast} ${placement === "profile" ? styles.info : ""}`} data-toast={placement}
      onPointerEnter={lane?.pause} onPointerLeave={lane?.resume} onFocus={lane?.pause} onBlur={lane?.resume}>
      {placement === "top" && <span aria-hidden="true">✓ </span>}
      <span>{toast.text}</span>
      <button type="button" className={styles.close} aria-label="Dismiss notification" tabIndex={-1} onClick={lane?.dismiss}>×</button>
    </div>}
  </div>;
}
