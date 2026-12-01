import { Skeleton } from "./ui/skeleton";
import styles from "./listing-detail.module.css";

/**
 * Placeholder for an item that is still being fetched. It has the detail
 * page's own shape (back link, gallery, text, facts, booking panel), so the
 * arrival fills blocks in place instead of swapping a catalogue grid for a
 * much taller page. Blocks are decorative; one polite status names what is
 * loading. Focus is never moved. Server-safe: no client hooks.
 */
export function ListingDetailSkeleton() {
  return (
    <main id="main-content" className={`wrap detail ${styles.page}`} aria-busy="true">
      <p role="status" className={styles.loadingStatus}>Loading this item…</p>
      <div className={styles.back}><Skeleton className={styles.skBack} /></div>
      <div className={styles.layout}>
        <div className={styles.card}>
          <Skeleton className={styles.skGallery} />
          <div className={styles.content}>
            <Skeleton className={styles.skCategory} />
            <Skeleton className={styles.skTitle} />
            <div className={styles.skLines}><Skeleton /><Skeleton className={styles.skShort} /></div>
            <div className={styles.skFacts}><Skeleton /><Skeleton /><Skeleton /></div>
          </div>
        </div>
        <div className={styles.sticky}><Skeleton className={styles.skPanel} /></div>
      </div>
    </main>
  );
}
