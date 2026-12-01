import { Skeleton } from "./ui/skeleton";
import styles from "./catalogue-skeleton.module.css";

/** Only absent results use this layout; loaded cards stay visible during pagination.
 * `summary` keeps the count/sort row and notice so the grid starts where loaded cards will (no swap jump). */
export function CatalogueSkeleton({ controls = false, summary = controls }: { controls?: boolean; summary?: boolean }) {
  return <div aria-hidden="true" data-catalogue-skeleton="true">
    {controls && <div className={styles.controls}><div className={styles.searchRow}><Skeleton className={styles.search} /><Skeleton className={styles.assistant} /></div><div className={styles.chips}>{[0, 1, 2, 3].map((key) => <Skeleton className={styles.chip} key={key} />)}</div></div>}
    {summary && <>
      <div className="results-summary"><Skeleton className={styles.summary} /><div className={styles.sort}><span>Sort by</span><Skeleton className={styles.select} /></div></div>
      <p className="demo-catalogue-notice">Demo catalogue — fictional items and illustrative photos. No real money moves.</p>
    </>}
    <div className="hd-grid">{Array.from({ length: 6 }, (_, index) => <div className={`hd-card ${styles.card}`} key={index}>
      <Skeleton className={styles.photo} />
      <div className={`hd-card__body ${styles.body}`}><Skeleton className={styles.category} /><Skeleton className={styles.title} /><div className={styles.foot}><Skeleton /><Skeleton /></div></div>
    </div>)}</div>
  </div>;
}
