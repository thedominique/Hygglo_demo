"use client";

import { useEffect, useRef, type ReactNode } from "react";
import styles from "./removal-controls.module.css";

type Props = {
  id: string;
  open: boolean;
  title: string;
  confirmLabel: string;
  busyLabel: string;
  busy: boolean;
  /** Confirming is disabled (e.g. after a 409) until the dialog is reopened. */
  confirmDisabled?: boolean;
  children: ReactNode;
  footer?: ReactNode;
  onConfirm: () => void;
  onCancel: () => void;
};

const FOCUSABLE = "button:not([disabled]), a[href], input:not([disabled]), [tabindex]:not([tabindex='-1'])";

/** Modal confirmation. Cancel, Escape and the backdrop only close it; they never send a request. */
export function RemovalDialog({ id, open, title, confirmLabel, busyLabel, busy, confirmDisabled, children, footer, onConfirm, onCancel }: Props) {
  const ref = useRef<HTMLDialogElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const returnFocus = useRef<HTMLElement | null>(null);

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      returnFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      dialog.showModal();
      cancelRef.current?.focus();
    }
    if (!open && dialog.open) {
      dialog.close();
      const target = returnFocus.current;
      returnFocus.current = null;
      if (target?.isConnected) target.focus();
    }
  }, [open]);

  return <dialog ref={ref} id={id} className={styles.dialog} aria-labelledby={`${id}-title`} aria-describedby={`${id}-body`} aria-busy={busy}
    onCancel={(event) => { event.preventDefault(); if (!busy) onCancel(); }}
    onClick={(event) => { if (event.target === ref.current && !busy) onCancel(); }}
    onKeyDown={(event) => {
      if (event.key !== "Tab") return;
      const items = [...(ref.current?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? [])];
      if (items.length === 0) { event.preventDefault(); return; }
      const first = items[0]!, last = items[items.length - 1]!;
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
    }}>
    <h2 id={`${id}-title`} className={styles.title}>{title}</h2>
    <div id={`${id}-body`} className={styles.body}>{children}</div>
    {footer}
    <div className={styles.actions}>
      <button ref={cancelRef} type="button" className="hd-btn hd-btn--secondary hd-btn--sm" disabled={busy} onClick={onCancel}>Cancel</button>
      <button type="button" className={`hd-btn hd-btn--sm ${styles.confirm}`} disabled={!busy && confirmDisabled} aria-disabled={busy || undefined} onClick={() => { if (!busy && !confirmDisabled) onConfirm(); }}>{busy ? busyLabel : confirmLabel}</button>
    </div>
  </dialog>;
}
