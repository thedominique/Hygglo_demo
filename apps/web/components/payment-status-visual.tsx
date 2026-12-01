import type { ReactNode } from "react";
import styles from "./payment-status.module.css";

// Decorative payment-status visuals. Every animated part is aria-hidden; the
// status text lives next to it, and reduced motion leaves everything static.

/** Original three-dot activity mark, inspired by Swish's calm blue waiting motion; not a provider logo. */
export function PaymentWaitingVisual({ animate }: { animate: boolean }) {
  return <span className={`${styles.dots} ${animate ? styles.dotsActive : ""}`} aria-hidden="true" data-animate={animate ? "true" : "false"}>
    <span /><span /><span />
  </span>;
}

const SPARKLES = [[12, 22, 0], [26, 64, 1.6], [41, 14, 0.8], [58, 52, 2.4], [72, 26, 1.2], [86, 60, 3], [93, 18, 2], [6, 70, 3.6]] as const;

/** Decorative drifting sparkles; shared by the laptop receipt and the phone paid header. */
export function Sparkles() {
  return <span className={styles.sparkles} aria-hidden="true">
    {SPARKLES.map(([x, y, delay]) => <span key={`${x}-${y}`} style={{ left: `${x}%`, top: `${y}%`, animationDelay: `${delay}s` }} />)}
  </span>;
}

/** Dark check badge that springs up over the green hero once, on mount. Re-renders (status polls) keep the element, so it never replays. */
function CheckBadge() {
  return <span className={styles.badge} aria-hidden="true" data-receipt-badge="">
    <svg className={styles.check} viewBox="0 0 56 56" width="56" height="56" aria-hidden="true" focusable="false">
      <circle className={styles.checkRing} cx="28" cy="28" r="26" fill="none" stroke="currentColor" strokeOpacity="0.85" strokeWidth="1.5" />
      <path className={styles.checkPath} d="M17 29.5l7.5 7.5L40 20.5" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  </span>;
}

/** Green success hero with a curved lower edge. Only render for a server-verified funded outcome. */
export function PaymentReceiptHero({ confirmed, children }: { confirmed: boolean; children: ReactNode }) {
  return <div className={`hd-pay__status hd-pay__status--success ${styles.hero} ${confirmed ? styles.heroConfirmed : ""}`}>
    <Sparkles />
    <CheckBadge />
    <div className={styles.heroText} aria-live="polite">{children}</div>
  </div>;
}

/** Paid but not booked: light-yellow, explicitly pending. */
export function ApprovalPendingBadge() {
  return <span className={`hd-badge ${styles.approvalBadge}`}><span className={styles.badgeDot} aria-hidden="true" />Awaiting owner approval</span>;
}

/** Owner approved a paid request: distinct from the pending (yellow) state. */
export function ConfirmedBadge() {
  return <span className={`hd-badge ${styles.confirmedBadge}`}>Booked · owner approved</span>;
}

/** Persisted server timestamp, in the demo's Stockholm time, deterministic across server and client. */
export function formatReceiptTime(iso: string): string | null {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  return new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Stockholm", day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", hour12: false }).format(date);
}

/** Authoritative booking fields only: paid, wallet covers the whole total, no Swish portion. Never selected method or optimistic balance. */
export function isWalletOnlySuccess(b: { paymentStatus: string; status: string; totalOre: number; walletAppliedOre: number; swishAmountOre: number } | null | undefined): boolean {
  return !!b && b.paymentStatus === "paid" && ["pending_approval", "confirmed"].includes(b.status) && b.totalOre > 0 && b.swishAmountOre === 0 && b.walletAppliedOre >= b.totalOre;
}

/** Neutral wallet-only success: large blue check on the site surface. No green, sparkles or provider brand. */
export function WalletSuccessHero({ children }: { children: ReactNode }) {
  return <div className={`hd-pay__status hd-pay__status--success ${styles.walletHero}`} data-wallet-success="">
    <span className={styles.walletBadge} aria-hidden="true">
      <svg className={styles.walletCheck} viewBox="0 0 96 96" width="96" height="96" aria-hidden="true" focusable="false">
        <circle className={styles.walletRing} cx="48" cy="48" r="44" fill="none" stroke="currentColor" strokeWidth="3" />
        <path className={styles.walletTick} d="M28 49l14 14 27-30" fill="none" stroke="currentColor" strokeWidth="7" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    </span>
    <div className={styles.walletHeroText} aria-live="polite">{children}</div>
  </div>;
}
