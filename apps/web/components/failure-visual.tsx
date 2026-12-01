import type { ReactNode } from "react";
import styles from "./failure-visual.module.css";

/** Presentation only: mount after an authoritative terminal failure, never for UNKNOWN. */
export function FailureVisual({ children, phone = false }: { children?: ReactNode; phone?: boolean }) {
  return <section className={`${styles.stage} ${phone ? styles.phone : ""}`} data-payment-failure aria-label="Demo payment failed">
    <div className={styles.brand} aria-hidden="true">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src="/integrations/swish-primary-dark.svg" alt="" width={140} height={189} />
    </div>
    <div className={styles.card}>
      <div role="alert" className={styles.status}>
        <span className={styles.info} aria-hidden="true">i</span>
        <h2>Payment failed</h2>
        <p>Request not sent.</p>
      </div>
      {children ? <div className={styles.actions}>{children}</div> : null}
      <p className={styles.demo}>Demo · no real money</p>
    </div>
  </section>;
}
