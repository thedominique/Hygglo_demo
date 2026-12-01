"use client";

import Link from "next/link";
import { ActionButton } from "../components/ui";

export default function ErrorPage({ reset }: { reset: () => void }) {
  return (
    <main id="main-content" className="wrap error-page">
      <div className="state-panel" role="alert"><p className="state-kicker">Temporarily unavailable</p><h1>Something didn’t load as expected.</h1><p>The demo is temporarily unavailable. Please try again.</p><ActionButton onPress={() => reset()}>Try again <span aria-hidden="true">↻</span></ActionButton><Link prefetch={true} className="clear-link" href="/">Back to the catalogue</Link></div>
    </main>
  );
}
