import { Skeleton } from "./ui/skeleton";
import styles from "./availability-skeleton.module.css";

/** Availability alone is missing; the booking heading and known daily price remain real. */
export function AvailabilitySkeleton() {
  return <div className={styles.content} aria-busy="true" data-availability-skeleton="true">
    <p className="sr-only" role="status">Loading availability…</p>
    <div className={styles.calendar} aria-hidden="true"><div className={styles.head}><Skeleton className={styles.arrow} /><Skeleton className={styles.month} /><Skeleton className={styles.arrow} /></div><div className={styles.days}>{Array.from({ length: 42 }, (_, index) => <Skeleton className={styles.day} key={index} />)}</div></div>
    <Skeleton className={styles.help} />
  </div>;
}
