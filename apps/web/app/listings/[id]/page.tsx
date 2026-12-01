import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { getCategories, getListing, getListings } from "../../../lib/api";
import { CatalogueUnavailableError, ListingNotFoundError } from "../../../lib/catalogue";
import { ListingOwner, ListingPanel } from "../../../components/listing-booking";
import { RelatedListings } from "../../../components/related-listings";
import { relatedListings } from "../../../lib/related-listings";
import { Price } from "../../../components/currency-price";
import { ListingGallery } from "../../../components/listing-gallery";
import { ListingOwnerActions } from "../../../components/listing-owner-actions";
import { BackToCatalogue } from "../../../components/catalogue-return";
import styles from "../../../components/listing-detail.module.css";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

type Props = { params: Promise<{ id: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { id } = await params;
  try {
    const listing = await getListing(id);
    return { title: `${listing.title} · Dominique Hygglo Demo`, description: listing.description.slice(0, 160) };
  } catch {
    return { title: "Listing · Dominique Hygglo Demo", robots: { index: false } };
  }
}

export default async function ListingPage({ params }: Props) {
  const { id } = await params;
  // Start both reads together; optional category failure must not hide an item.
  const relatedPromise = getListings({}).then((r) => r.items, () => []);
  const categoriesPromise = getCategories().then((r) => r.items, () => []);
  let listing;
  try {
    listing = await getListing(id);
  } catch (error) {
    if (error instanceof ListingNotFoundError) notFound();
    if (!(error instanceof CatalogueUnavailableError)) throw error;
    return (
      <main id="main-content" className="wrap detail">
        <div className="state-panel" role="status"><p className="state-kicker">Temporarily unavailable</p><h1>This item didn’t load.</h1><p>The service may be waking up. Please reload in a moment.</p><a className="pill-link" href={`/listings/${encodeURIComponent(id)}`}>Try again ↻</a><Link prefetch={true} className="clear-link" href="/#catalogue">Back to the catalogue</Link></div>
      </main>
    );
  }
  // Category names are a nicety; fall back to the slug if they are unavailable.
  const categories = await categoriesPromise;
  const categoryName = categories.find((c) => c.slug === listing.category)?.name ?? listing.category;
  const related = relatedListings(listing, await relatedPromise, 4);
  return (
    <main id="main-content" className={`wrap detail ${styles.page}`}>
      <div className={styles.back}><BackToCatalogue className="hd-btn hd-btn--ghost" /></div>
      {/* Public content only. Owner, availability and booking load in the
          browser, so no account data is server-rendered. */}
      <div className={styles.layout}>
        <article className={styles.card}>
          <ListingGallery listing={listing} variant="detail" />
          <div className={styles.content}>
          <p className={styles.category}>{categoryName}</p>
          <h1 className="hd-headline">{listing.title}</h1>
          <ListingOwnerActions listing={listing} />
          <p className={styles.description}>{listing.description}</p>
          <div className={styles.ownerSlot}><ListingOwner listing={listing} owner={listing.owner} /></div>
          <dl className={`hd-facts ${styles.facts}`}>
            <div className="hd-fact"><dt>Category</dt><dd>{categoryName}</dd></div>
            <div className="hd-fact"><dt>City</dt><dd>{listing.city}</dd></div>
            <div className="hd-fact"><dt>Price</dt><dd><Price amountSek={listing.dailyPriceSek} suffix=" / day" /></dd></div>
          </dl>
          </div>
        </article>
        <div className={styles.sticky}>
          <ListingPanel listing={{ id: listing.id, title: listing.title, dailyPriceSek: listing.dailyPriceSek, category: listing.category, city: listing.city }} />
        </div>
      </div>
      <RelatedListings items={related} categories={categories} ownerName={listing.owner?.name} />
    </main>
  );
}
