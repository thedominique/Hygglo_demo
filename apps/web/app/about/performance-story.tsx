import about from "./about.module.css";
import styles from "./performance-story.module.css";

/* Each priority is a decision in the code, why it was made, what it costs and what checks it.
   No speed numbers here: nothing has been measured under production load yet. */
const priorities = [
  {
    title: "A small first screen",
    decision: "The server filters, sorts and pages the catalogue: 12 cards first, 24 at most per request. Each card’s next free date comes in the same response.",
    why: "The first view should not pay for the whole catalogue, or for one calendar request per card.",
    cost: "One heavier SQL query: the next free date is worked out for every matching listing so “soonest available” can sort correctly.",
    check: "Browser check on a 144-listing fixture: at most 12 cards, limit never above 24, no full download and no per-card availability calls.",
  },
  {
    title: "Loading that does not jump",
    decision: "Card photos load lazily at low priority inside reserved 4:3 boxes; only the main detail photo loads eagerly. The next page is fetched 600px before the end, one page at a time.",
    why: "Photos are the heaviest part of the page, and layout should not shift while they arrive.",
    cost: "Fast scrollers can briefly see placeholders. With Save-Data or a 2G connection, more items load only on the button.",
    check: "Unit tests for the pager: one request at a time, no duplicate cards, retries keep your place, data saving disables auto-loading.",
  },
  {
    title: "Start independent reads together",
    decision: "Categories and the catalogue page, a listing and its related items, and account bookings and notifications are requested at the same time. Metadata and the page share one listing read.",
    why: "Waiting for one unrelated read before starting the next only adds delay.",
    cost: "Inside the API, one request’s queries share a single read-only transaction, so they run one after another. I chose a consistent snapshot over parallel SQL.",
    check: "Code review of each page’s reads. It has not been timed.",
  },
  {
    title: "Cache only what is public",
    decision: "Listing details and categories are cached for 60 seconds, and publishing, editing or removing a listing here clears the cached listings. Personalised catalogue pages, accounts and payments are never cached.",
    why: "Public data can be reused safely; one person’s data must never reach another person.",
    cost: "Catalogue pages are rendered for every visit, because ranking and hiding your own listings depend on who is looking.",
    check: "Unit test: the first catalogue page is fetched uncached and session-aware.",
  },
] as const;

export function PerformanceStory() {
  return (
    <>
      <ul className={about.facts} aria-label="Current limits in the code">
        <li><strong>12</strong><span>cards in the first catalogue page</span></li>
        <li><strong>24</strong><span>cards at most per request</span></li>
        <li><strong>0</strong><span>separate availability requests per card</span></li>
        <li><strong>60 s</strong><span>cache for public listing data only</span></li>
      </ul>
      <ol className={styles.grid} aria-label="Performance priorities">
        {priorities.map((p, i) => (
          <li key={p.title} className={styles.card}>
            <h3><span className={styles.num} aria-hidden="true">{i + 1}</span>{p.title}</h3>
            <dl className={styles.rows}>
              <div><dt>Decision</dt><dd>{p.decision}</dd></div>
              <div><dt>Why</dt><dd>{p.why}</dd></div>
              <div><dt>Trade-off</dt><dd>{p.cost}</dd></div>
              <div><dt>Checked by</dt><dd>{p.check}</dd></div>
            </dl>
          </li>
        ))}
      </ol>
      <details className={about.details}>
        <summary>Limits under load and running costs</summary>
        <ul className={about.list}>
          <li><strong>Database connections:</strong> the API uses at most 5 of the database plan&rsquo;s 20 connections, leaving headroom, for example for the release migration.</li>
          <li><strong>Fail fast instead of queueing:</strong> the catalogue serves at most 8 requests at once per API process, waits at most 300 ms for a connection and stops queries after 2 seconds. Beyond that it answers &ldquo;temporarily unavailable&rdquo; instead of building a backlog.</li>
          <li><strong>Recommendations stay bounded:</strong> above 500 listings or 20,000 completed rentals, personal ranking is skipped. Browsing still covers the whole catalogue.</li>
          <li><strong>Photo AI:</strong> at most 2 provider calls at once, with daily limits. An identical repeat reuses the earlier result; otherwise a title-based suggestion is used.</li>
          <li><strong>Always-on machines:</strong> web and API each keep one small machine running, so a visitor does not wait for two cold starts in a row. The cost is paying for idle time, roughly US$12&ndash;15 a month with the database, and there is no standby.</li>
          <li><strong>Motion:</strong> the reduced-motion setting turns animations and transitions off.</li>
        </ul>
      </details>
      <details className={about.details}>
        <summary>What is not measured yet</summary>
        <p>There is no load test, real-user monitoring or p95 latency yet. Passing tests show behaviour, not speed. Next I would measure:</p>
        <ul className={about.list}>
          <li>Core Web Vitals from real visits: LCP, INP and CLS.</li>
          <li>API latency per route, including p95, and query plans for the catalogue query on a larger dataset.</li>
          <li>A load test against the 8-request and 5-connection limits, to see where it degrades.</li>
        </ul>
        <p className={about.caveat}>An earlier single browser check on the demo catalogue saw the first page drop from 100 to 12 cards and per-card calendar calls from 100 to 0. It was one scenario, not a benchmark.</p>
      </details>
    </>
  );
}
