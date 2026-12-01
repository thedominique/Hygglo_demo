import Link from "next/link";
import type { Category, Listing } from "@demo/contracts";
import { ListingGallery } from "./listing-gallery";
import { Price } from "./currency-price";
import { relatedHeading, type RelatedItem } from "../lib/related-listings";
import galleryStyles from "./listing-gallery.module.css";
import styles from "./listing-detail.module.css";

export function RelatedListings({ items, categories, ownerName }: { items: RelatedItem[]; categories: Category[]; ownerName?: string }) {
  if (items.length === 0) return null;
  return (
    <section className={styles.related} aria-labelledby="related-heading">
      <h2 id="related-heading">{relatedHeading(items, ownerName)}</h2>
      <div className="hd-grid">
        {items.map(({ listing }: { listing: Listing }) => {
          const category = categories.find((c) => c.slug === listing.category)?.name ?? listing.category;
          return (
            <article key={listing.id} className={`hd-card ${galleryStyles.card}`}>
              <ListingGallery listing={listing} />
              <div className={`hd-card__body ${galleryStyles.body}`}>
                <p className="hd-card__cat">{category}</p>
                <h3 className="hd-card__title"><Link prefetch={false} className={galleryStyles.title} href={`/listings/${listing.id}`}>{listing.title}</Link></h3>
                <div className={`hd-card__foot ${galleryStyles.bottom}`}><span className="hd-card__place"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" aria-hidden="true"><path d="M12 21s-6-5.5-6-11a6 6 0 0 1 12 0c0 5.5-6 11-6 11Z"/><circle cx="12" cy="10" r="2"/></svg>{listing.city}</span><p className={galleryStyles.price}><strong><Price amountSek={listing.dailyPriceSek} /></strong><span> / day</span></p></div>
              </div>
            </article>
          );
        })}
      </div>
    </section>
  );
}
