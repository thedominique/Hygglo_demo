import { Skeleton } from "./ui/skeleton";
import styles from "./account-ui.module.css";

/** Neutral placeholder for the account pages: bars only, never names, balances or statuses. */
export function AccountSkeleton({ label }: { label: string }) {
  return (
    <div className={styles.skel} data-account-skeleton="" aria-busy="true">
      <p role="status" className={styles.skelLabel}>{label}</p>
      <Skeleton className={styles.skelBlock} />
      <div className={styles.skelTiles} aria-hidden="true"><Skeleton className={styles.skelBlock} /><Skeleton className={styles.skelBlock} /></div>
    </div>
  );
}
