import Link from "next/link";

export const metadata = { title: "Listing not found · Dominique Hygglo Demo" };

export default function ListingNotFound() {
  return (
    <main id="main-content" className="wrap detail">
      <div className="state-panel"><p className="state-kicker">404</p><h1>We couldn’t find that item.</h1><p>It may not exist in this catalogue.</p><Link className="pill-link" href="/#catalogue">Back to the catalogue</Link></div>
    </main>
  );
}
