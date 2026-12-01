import type { Metadata } from "next";
import Link from "next/link";
import { DEMO_ACCOUNTS } from "../../components/account-format";
import { ArchitectureFlow } from "../../components/architecture-flow";
import { RecommendationOutcomeStats } from "../../components/recommendation-outcome-stats";
import { SwishFlowMap } from "../../components/swish-flow-map";
import styles from "./about.module.css";
import { PerformanceStory } from "./performance-story";

export const metadata: Metadata = {
  title: "How this demo is built",
  description:
    "A short, plain-English guide to what this fictional rental-marketplace demo does, how to test it, and what is working, simulated or planned.",
};

/* Section index. #walkthrough and #checklist are Test steps tour targets (lib/demo-tour.ts); keep those ids. */
const toc = [
  { group: "Start", items: [["overview", "Overview"], ["walkthrough", "How to test"]] },
  { group: "Product", items: [["features", "Features"], ["money", "Booking and payments"], ["recommendations", "Recommendations"], ["ai", "Create listing flow"]] },
  { group: "Engineering", items: [["architecture", "Architecture"], ["performance", "Performance"], ["security", "Security"], ["test-suite", "Automated tests & QA"]] },
] as const;

/* Official provider marks from public/integrations (see provenance.json there). Shown unmodified at their natural
   aspect ratio, each variant on the plain white or near-black surface it is made for. Never use the OpenAI mark for AI search. */
type ProviderId = "swish" | "openai" | "bankid";
type Mark = { src: string; width: number; height: number };
const providers: Record<ProviderId, { name: string; anchor: string; role: string; light: Mark; dark: Mark }> = {
  swish: {
    name: "Swish", anchor: "integration-swish", role: "Payments and payouts · test simulator only",
    light: { src: "/integrations/swish-secondary-light.svg", width: 577.62, height: 175.83 },
    dark: { src: "/integrations/swish-secondary-dark.png", width: 2000, height: 609 },
  },
  openai: {
    name: "OpenAI", anchor: "integration-openai", role: "Photo suggestions in Create listing",
    light: { src: "/integrations/openai-wordmark-black.svg", width: 1212, height: 542 },
    dark: { src: "/integrations/openai-wordmark-white.svg", width: 1212, height: 542 },
  },
  bankid: {
    name: "BankID", anchor: "integration-bankid", role: "Web simulation · optional real test",
    light: { src: "/integrations/bankid-logo-light.svg", width: 316.01, height: 298.8 },
    dark: { src: "/integrations/bankid-logo-white.svg", width: 316.01, height: 298.8 },
  },
};
const CHECKED = "2026-11-28";

/* Decorative: the provider name is always written next to the mark. */
function ProviderLogo({ id, height }: { id: ProviderId; height: number }) {
  const p = providers[id];
  const w = (m: Mark) => Math.round((m.width / m.height) * height);
  return (
    <span className={`${styles.logoChip} ${styles.logoChipThemed}`} data-provider-logo={id}>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img className={styles.logoLight} src={p.light.src} width={w(p.light)} height={height} alt="" />
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img className={styles.logoDark} src={p.dark.src} width={w(p.dark)} height={height} alt="" />
    </span>
  );
}

function Src({ href, children }: { href: string; children: React.ReactNode }) {
  return <li><a href={href} rel="noreferrer">{children}</a> <span className={styles.checked}>· checked {CHECKED}</span></li>;
}

/* Original, decorative line icons (24px grid, currentColor). Every icon sits next to a visible text label. */
const icons = {
  overview: <><circle cx="12" cy="12" r="9" /><path d="m15.5 8.5-2.2 4.8-4.8 2.2 2.2-4.8z" /></>,
  test: <><path d="M10 6h10M10 12h10M10 18h10" /><path d="m3.5 6 1.5 1.5L7.5 5M3.5 12l1.5 1.5L7.5 11M3.5 18l1.5 1.5L7.5 17" /></>,
  features: <><rect x="3.5" y="3.5" width="7" height="7" rx="2" /><rect x="13.5" y="3.5" width="7" height="7" rx="2" /><rect x="3.5" y="13.5" width="7" height="7" rx="2" /><rect x="13.5" y="13.5" width="7" height="7" rx="2" /></>,
  money: <><rect x="2.5" y="5.5" width="19" height="13" rx="2.5" /><path d="M2.5 10h19M6.5 15h4" /></>,
  recommend: <path d="m12 3.5 2.5 5.1 5.6.8-4 3.9.9 5.6-5-2.6-5 2.6.9-5.6-4-3.9 5.6-.8z" />,
  create: <><rect x="3" y="5" width="18" height="14" rx="2.5" /><circle cx="9" cy="10.5" r="1.8" /><path d="m21 15.5-4.5-4.5L8 19" /></>,
  arch: <><path d="m12 3 9 5-9 5-9-5z" /><path d="m3 12.5 9 5 9-5" /><path d="m3 16.5 9 5 9-5" /></>,
  perf: <><path d="M4 18a8 8 0 1 1 16 0" /><path d="m12 18 4-6" /><path d="M12 6.5v1.5M6.5 9l1 1M17.5 9l-1 1" /></>,
  security: <><path d="M12 3 4.5 6v5.5c0 4.6 3.1 8.1 7.5 9.5 4.4-1.4 7.5-4.9 7.5-9.5V6z" /><path d="m9 12 2 2 4-4" /></>,
  tests: <><path d="M9 3h6M10 3v6l-5 9a2 2 0 0 0 1.8 3h10.4a2 2 0 0 0 1.8-3l-5-9V3" /><path d="m9.5 15 2 2 3.5-4" /></>,
  plug: <path d="M9 3v5M15 3v5M6.5 8h11v3a5.5 5.5 0 0 1-11 0zM12 16.5V21" />,
} as const;
type IconName = keyof typeof icons;

function Icon({ name }: { name: IconName }) {
  return (
    <span className={styles.icon} aria-hidden="true">
      <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" focusable="false">{icons[name]}</svg>
    </span>
  );
}

/* Status vocabulary used across the page: Working runs for real here, Simulated is a test or demo stand-in, Planned is not built. */
type Kind = "working" | "simulated" | "planned" | "off";
const kindLabel: Record<Kind, string> = { working: "Working", simulated: "Simulated", planned: "Planned", off: "Off · setup needed" };
function Status({ kind, children }: { kind: Kind; children?: React.ReactNode }) {
  const cls = kind === "working" ? styles.tagLive : kind === "simulated" ? styles.tagRel : styles.tagWip;
  return <span className={cls} data-status={kind}>{children ?? kindLabel[kind]}</span>;
}

function Head({ id, icon, children }: { id: string; icon: IconName; children: React.ReactNode }) {
  return <h2 id={id} className={styles.sectionHead}><Icon name={icon} /><span>{children}</span></h2>;
}

/* A small numbered process diagram: horizontal on wide screens, vertical on phones. */
function Flow({ label, steps }: { label: string; steps: readonly (readonly [string, string])[] }) {
  return (
    <ol className={styles.flowStrip} aria-label={label}>
      {steps.map(([title, note], i) => (
        <li key={title}><span className={styles.flowNum} aria-hidden="true">{i + 1}</span><strong>{title}</strong><small>{note}</small></li>
      ))}
    </ol>
  );
}

function Back() {
  return <p className={styles.toTop}><a href="#contents">Back to contents</a></p>;
}

export default function AboutPage() {
  return (
    <main id="main-content" className={`wrap ${styles.page}`}>
      <header className={`widget ${styles.hero}`}>
        <p className={styles.kicker}>About this demo · 2-minute read, 5–10 minutes to test</p>
        <h1>How this demo is built</h1>
        <p className={styles.lead}>
          A demo made by Dominique, inspired by Hygglo&rsquo;s product, showcasing the features of a fictional rental marketplace.</p>
        <nav id="contents" aria-label="On this page" className={styles.index}>
          {toc.map((g) => (
            <div key={g.group} className={styles.indexGroup}>
              <p className={styles.indexLabel}>{g.group}</p>
              <ul className={styles.toc}>
                {g.items.map(([id, label]) => (
                  <li key={id}><a href={`#${id}`}>{label}</a></li>
                ))}
              </ul>
            </div>
          ))}
          <div className={styles.indexGroup}>
            <p className={styles.indexLabel}>Integrations</p>
            <ul className={styles.toc}>
              <li><a href="#integrations">Integrations</a></li>
              {(Object.keys(providers) as ProviderId[]).map((id) => (
                <li key={id}><a className={styles.tocLogo} href={`#${providers[id].anchor}`}><ProviderLogo id={id} height={22} />{providers[id].name}</a></li>
              ))}
            </ul>
          </div>
        </nav>
      </header>

      {/* ───────────── Start ───────────── */}

      <section id="overview" className={`widget ${styles.section}`} aria-labelledby="h-overview">
        <Head id="h-overview" icon="overview">Overview</Head>
        <p className={styles.intro}>A rental marketplace you can click through end to end. Some parts run for real, some are simulated, and some are only planned.</p>
        <p className={styles.notice}><strong>Demo only.</strong> All listings, accounts, balances and payments are fictional. Payments run against the Swish test simulator; no real money moves anywhere in this demo, and nothing here is ready for real users.</p>
        <ul className={styles.legend} aria-label="Status labels used on this page">
          <li>
            <Status kind="working" />
            <span className={styles.legendLead}>Runs for real in this demo</span>
            <ul className={styles.legendItems}>
              <li>Catalogue</li>
              <li>Rule-based search</li>
              <li>Demo accounts</li>
              <li>Listings</li>
              <li>Photo suggestions</li>
            </ul>
          </li>
          <li>
            <Status kind="simulated" />
            <span className={styles.legendLead}>A test or demo stand-in</span>
            <ul className={styles.legendItems}>
              <li>Swish test payments</li>
              <li>The demo wallet</li>
              <li>Refunds</li>
              <li>The web BankID simulator</li>
            </ul>
          </li>
          <li>
            <Status kind="planned" />
            <span className={styles.legendLead}>Not built</span>
            <ul className={styles.legendItems}>
              <li>Production payments</li>
              <li>Production BankID</li>
              <li>Message analysis</li>
            </ul>
          </li>
        </ul>
        <details className={styles.details}>
          <summary>Stack and known gaps</summary>
          <ul className={styles.list}>
            <li><strong>Stack:</strong> an npm monorepo with a Next.js 16 / React 19 web app, an Express 5 API on Node 24, PostgreSQL and shared Zod contracts in TypeScript, deployed as separate Fly.io apps. An Expo app uses the same API.</li>
            <li><strong>What you can try:</strong> a fictional catalogue with search, demo accounts, pay-to-request bookings with owner approval, a demo wallet, listing creation with photo AI, rule-based AI search and recommendations.</li>
            <li><strong>Recent changes:</strong> features changed in the latest release may not yet be verified end to end. The latest results are under <a href="#test-suite">Automated tests &amp; QA</a>.</li>
            <li>Known gaps are listed under <a href="#readiness">Production readiness</a>.</li>
          </ul>
        </details>
        <Back />
      </section>

      <section id="walkthrough" className={`widget ${styles.section}`} aria-labelledby="h-walk">
        <Head id="h-walk" icon="test">How to test</Head>
        <p className={styles.intro}>Follow the core marketplace loop in 5–10 minutes. You play both the renter and the owner.</p>
        <Flow label="Core test loop" steps={[
          ["Browse", "Search the catalogue"],
          ["Request", "Erik picks dates and pays (simulated)"],
          ["Approve", "Anna approves the request"],
          ["Complete", "Anna completes; earnings credited"],
        ]} />
        <ol className={styles.steps}>
          <li><strong>Browse.</strong> Open the <Link href="/">catalogue</Link> and try <em>What</em>, <em>Near</em>, <em>When</em>, <em>Filters</em> and <em>Sort</em>. Prices are in SEK.</li>
          <li><strong>Sign in as the renter.</strong> On <Link href="/login">/login</Link> use one-click <em>Erik Berg</em>.</li>
          <li><strong>Request the drill.</strong> Open Anna&apos;s <Link href="/listings/7b1f3a52-0c1e-4a57-9a6e-1d1c0b2a0001">drill listing</Link> (150 SEK/day), pick 1 day and press <em>Request to rent</em>.</li>
          <li><strong>Pay (simulated).</strong> Choose dates, payment and refund preference; then pay. With Swish, scan the QR, pick a test outcome and continue through the labelled BankID simulator.</li>
          <li><strong>Approve as the owner.</strong> Sign in as <em>Anna Lind</em>, open <Link href="/account">Account</Link> and approve. Her net earnings stay <em>pending</em>.</li>
          <li><strong>Complete the rental.</strong> Press <em>Complete demo rental</em>. The net amount (rental minus the 20% fee) is credited once.</li>
        </ol>
        <details className={styles.details}>
          <summary>Payment dialog, step by step</summary>
          <ul className={styles.list}>
            <li><strong>Calendar.</strong> The listing first shows only the calendar. One click picks a single date and shows the 1-day total; a second click turns it into Start and End. Choose up to 30 days. Requests can exceed 1,000 SEK; the earlier demo-only cap is removed.</li>
            <li><strong>Sign in, then choose payment.</strong> Guests see a sign-in prompt first. After login, the listing restores the selected dates for review; no payment starts automatically. Choose <em>Swish</em> or <em>Wallet</em>. With a smaller wallet balance, review the split and pay the rest with Swish. Nothing is preselected. The button starts as a disabled <em>Pay</em>, then names your choice: <em>Pay with Swish</em>, <em>Pay with wallet</em> or <em>Pay with wallet + Swish</em>. There is no Successful/Unsuccessful selector here.</li>
            <li><strong>Other fields.</strong> A compact summary with the title, dates and <em>Total</em>; an optional <em>Message to the owner</em> (up to 1000 characters, not a chat); collapsed <em>Payment details</em> with the fee breakdown; and, when part of the payment is Swish, the checkbox <em>Keep any Swish refund in my demo wallet instead</em>. The refund checkbox sits directly above Pay, after the other fields. Otherwise a refund goes to the original payment source (simulated).</li>
            <li><strong>Swish QR.</strong> Only phone browsers show <em>Demo mobile number</em>; desktop needs no number. The field stays above the keyboard, keeps digits only and is never stored or sent. <em>Pay with Swish</em> shows a black-and-white QR with the Swish mark in a white circle. Use the phone-camera icon as a cue; the bold total sits below the code. It opens an HTTPS demo page, not the Swish app, valid for at most 10 minutes within the 15-minute unpaid hold. <em>Open simulator on this device</em> opens the same page here. A new QR cancels the old link; signing out or switching account invalidates it.</li>
            <li><strong>Phone page.</strong> A Swish-inspired sheet with the unmodified Swish mark, the server-provided amount and <em>Successful payment</em> or <em>Failed payment</em>. Either choice opens our labelled <em>BankID simulator</em>; press <em>Simulate verification</em> to continue. <em>Fail verification</em> opens <em>Something went wrong</em>: retry the identity step or cancel back to payment choices. Neither failure nor cancel starts a payment. It checks no identity, calls no BankID API and asks for no PIN or personal number. Only then does the backend request the chosen Merchant Swish Simulator (MSS) outcome.</li>
            <li><strong>Result.</strong> The request is sent only once the payment is verified PAID; pending or unknown results are never shown as paid or blindly resubmitted. The server checks Swish as soon as submission finishes, without an added waiting period. The phone keeps checking even if the submission response is slow. <em>Check again</em> appears only after a status-check problem or an unknown result; it reads the existing payment, never creates another. A verified payment shows a green receipt. A wallet-only payment shows its own confirmation with a large blue check and no green Swish receipt. A confirmed failure shows <em>Payment failed</em>; <em>Try again</em> creates one fresh QR attempt after checking the quote. A paid request stays &ldquo;Awaiting owner approval&rdquo; until the owner decides.</li>
            <li><strong>Closing.</strong> An unfinished payment window asks before closing. <em>Cancel and close</em> closes only once the server confirms the cancellation; a processing or unknown payment stays open for recovery. A successful confirmation closes after 30 seconds; a refunded decline after 10 seconds unless you press <em>Keep open</em>. With reduced motion the visuals are static.</li>
          </ul>
        </details>
        <details className={styles.details}>
          <summary>More scenarios: decline, overlap, payout, removal</summary>
          <ul className={styles.list}>
            <li><strong>Decline.</strong> Repeat as Erik and have Anna decline (or let the request expire). Any wallet part is restored; the Swish part is a simulated refund to the original source, or wallet credit if Erik opted in.</li>
            <li><strong>Overlapping requests.</strong> As <em>Erik Berg</em> and then <em>Sara Holm</em>, request the same free day (only an owner-approved booking blocks a date). When <em>Anna</em> approves one, the other is automatically <em>declined</em> and refunded in simulation.</li>
            <li><strong>Withdraw.</strong> The wallet offers a separate MSS test payout of the available balance. It is not a bank transfer.</li>
            <li><strong>Dashboard and results.</strong> Signed in, open <Link href="/demand">/demand</Link> for aggregate demand and <Link href="/about/tests">/about/tests</Link> for test results and the manual checklist. Nothing there starts a payment, AI call or publication.</li>
            <li><strong>Remove or delete.</strong> With a throwaway account, <em>Remove listing</em> sits next to <em>Edit</em> and declines and refunds pending requests. <em>Delete account</em> at the bottom of the account page needs a checkbox and explains when it is blocked.</li>
          </ul>
        </details>
        <details className={styles.details}>
          <summary>Shared demo accounts ({DEMO_ACCOUNTS.length})</summary>
          <p className={styles.caveat}>Public, fictional and shared. Never enter personal information. Accounts with a mixed catalogue (such as Maja Nordin and Oskar Nilsson) own a share of the larger catalogue; the table lists every account.</p>
          <div className={styles.tableWrap} role="region" aria-label="Demo accounts" tabIndex={0}>
            <table className={styles.table}>
              <thead><tr><th scope="col">Name</th><th scope="col">Email</th><th scope="col">Password</th><th scope="col">Owns</th></tr></thead>
              <tbody>
                {DEMO_ACCOUNTS.map((a) => (
                  <tr key={a.email}><th scope="row">{a.name}</th><td><code>{a.email}</code></td><td><code>{a.password}</code></td><td>{a.owns}</td></tr>
                ))}
              </tbody>
            </table>
          </div>
        </details>
        <Back />
      </section>

      {/* ───────────── Product ───────────── */}

      <section id="features" className={`widget ${styles.section}`} aria-labelledby="h-features">
        <Head id="h-features" icon="features">Features</Head>
        <p className={styles.intro}>What a renter and an owner can do today.</p>
        <ul className={styles.featureList}>
          <li><span><strong>Browse and search</strong> by text, category, occasion, city and dates. Search is rule-based, with no paid AI.</span><Status kind="working" /></li>
          <li><span><strong>Book and pay</strong> when requesting; the owner approves or declines. See <a href="#money">Booking and payments</a>.</span><Status kind="simulated" /></li>
          <li><span><strong>Create and manage listings</strong> with 1–5 photos and editable AI suggestions. See <a href="#ai">Create listing flow</a>.</span><Status kind="working" /></li>
          <li><span><strong>Recommended for you</strong> ranks on the server from completed rentals. See <a href="#recommendations">Recommendations</a>.</span><Status kind="working" /></li>
          <li><span><strong>Local demand</strong> dashboard at <Link href="/demand">/demand</Link> with aggregate counts only.</span><Status kind="working" /></li>
          <li><span><strong>Wanted requests</strong> at <Link href="/requests">/requests</Link>; replying is paused.</span><Status kind="working" /></li>
        </ul>
        <p className={styles.small}>Cards show only the photo, category, title, city and price. There are no save hearts and no visible rental-history, trust or ranking scores anywhere.</p>
        <details id="checklist" className={styles.details}>
          <summary>Feature checklist: detailed notes</summary>
          <div className={styles.notes}>
            <h3>Search and browsing</h3>
            <ul className={styles.list}>
              <li><strong>Search defaults.</strong> Near uses your last chosen city, then a city from your own listings, otherwise All cities; choices stay separate per account. When starts with Any dates. All cities, Any dates and Clear filters stay cleared as you navigate. No location prompt; nearest-first asks for location only if you opt in. Signed in, your own listings are left out.</li>
              <li><strong>Occasion filters.</strong> Chips such as Ski trip, Hiking trip, Garden barbecue, Birthday party and Party match listings across categories by keyword and category. Your city and dates still apply.</li>
              <li><strong>How search matches.</strong> Server-side tiers: exact phrase, all meaningful words, word beginnings (so &ldquo;slagborr för bet&rdquo; finds &ldquo;slagborrhammare för betong&rdquo;), at most one misspelled word (5–24 characters, same first letter), then plain substring. Relevance comes before the demo-origin preference; an explicit sort stays as chosen. No synonyms, translation, paid AI or database extension.</li>
              <li><strong>Outside your search.</strong> When a search names an item, category or occasion, a carousel below the results shows related listings from a broader search, with headings that explain which filter changed. At most two extra queries and 16 cards; nothing changes until you press <em>Search all cities</em> or <em>Show all</em>.</li>
              <li><strong>No results.</strong> A short notice, the related carousel if any, and a prompt to post a wanted request.</li>
              <li><strong>Gallery.</strong> Arrows, dots, swipe or keyboard. All 142 mock listings have a matching image: 141 hand-picked illustrative photographs and one clearly labelled original artwork. 65 have multi-image galleries; extra slides are labelled detail crops unless from a verified series. Mock images illustrate the kind of item, not the fictional rental.</li>
              <li><strong>Navigation.</strong> The header stays visible as you scroll, the brand shrinks to just the D, and the AI-search shortcut joins the header once you pass the catalogue button. Returning from a listing restores filters, results and scroll position. Reduced-motion settings disable the animations.</li>
              <li><strong>Loading and failures.</strong> Only missing content gets a skeleton, with a soft light sweep and no layout shift. Reduced motion keeps it still. Errors show a short message and Retry, never technical details; a placeholder never means a payment succeeded.</li>
              <li><strong>Info tips.</strong> Hover, focus or tap an info icon for a short explanation. Amounts, statuses, errors and the demo notice always stay visible.</li>
            </ul>
            <h3>Booking and account</h3>
            <ul className={styles.list}>
              <li><strong>Requests and bookings.</strong> On <Link href="/account">your account</Link>, &ldquo;Requests to review&rdquo; and &ldquo;My requests&rdquo; are separate from Bookings (I&rsquo;m renting / Renting from me). Pending requests show time left from the server&rsquo;s hold deadline. Owner rows never show the renter&rsquo;s payment method or refund split. The full list is at <Link href="/account/requests">/account/requests</Link>.</li>
              <li><strong>Account overview.</strong> One lead card shows the most urgent item (owner approvals, a payment to check, the next rental and so on), computed in the browser with no extra API. No zero is shown while loading or after an error.</li>
              <li><strong>Booking notes.</strong> The optional message (up to 1000 characters) is visible only to you and the owner. There is no chat; <code>/messages</code> redirects to <Link href="/account/requests">/account/requests</Link>.</li>
              <li><strong>Edit a pending request.</strong> <em>View request</em>, then <em>Edit request</em>, while it is funded, unexpired and awaiting approval. Confirming withdraws the old request (refunded by its saved choice) and creates a linked replacement that may need a new test payment. If the owner approves first, the edit is rejected. Confirmed paid bookings cannot be cancelled in this demo.</li>
              <li><strong>Notifications.</strong> A new incoming request shows a brief toast; a red dot stays until actionable requests are handled.</li>
              <li><strong>My listings.</strong> Preview with <em>View</em> and <em>Edit</em>; <Link href="/account/listings">/account/listings</Link> shows all, from a private endpoint.</li>
              <li><strong>Remove listing and delete account.</strong> Removing a listing declines and refunds pending requests and keeps audit history. Deleting an account is refused (409) while rentals, payments, payouts, a wallet balance, pending earnings or requests are open. This is a soft deletion for the demo, not a GDPR erasure, and no compliance is claimed.</li>
            </ul>
            <h3>Guide, Swish lab and mobile</h3>
            <ul className={styles.list}>
              <li><strong>Test steps.</strong> Hidden by default. Open <em>Test steps</em> from the top-nav dropdown; Minimise hides it and keeps your place. Open it again from the menu to resume. All steps lets you jump; Reset test steps clears only the guide.</li>
              <li><strong>Swish lab.</strong> <Link href="/swish">/swish</Link> creates a standalone test payment against the simulator.</li>
              <li><strong>Mobile.</strong> The Expo app has native catalogue, sign-in, account and wallet, listing creation, booking, local demand, About and Tests screens on the same API and simulated-payment rules. Physical-phone runtime and native permission flows still need device testing.</li>
            </ul>
          </div>
        </details>
        <details id="local-demand" className={styles.details}>
          <summary>Local demand and your city</summary>
          <div className={styles.notes}>
            <p>The <Link href="/demand">demo dashboard</Link> and Create listing use fixed keyword rules (<code>rules-v1</code>, English and Swedish). No AI is used and no raw search text is shown. Every signed-in demo account sees the same aggregate numbers: a shared demo view, not an access-controlled admin.</p>
            <ul className={styles.list}>
              <li><strong>What counts.</strong> Only a search a signed-in account ran on purpose (Enter, the Search button or applying an AI search); one signal per account, request and city per day. Source and outcome are counted separately.</li>
              <li><strong>Suggestions.</strong> Over 30 days, an item is suggested on Create listing only when at least 3 distinct demo accounts asked for it; at most 3 suggestions. Nothing is generated, published or charged automatically.</li>
              <li><strong>Where listings come from.</strong> Active listings counted by origin (seeded or created by a demo account) and by how the description was written.</li>
              <li><strong>Your city.</strong> Profile city first, then the saved device city, your listings and your completed rentals. Only a coarse city is stored, never coordinates; the browser asks for location only when you press <em>Use my location</em>.</li>
            </ul>
          </div>
        </details>
        <details id="hypotheses" className={styles.details}>
          <summary>Product reasoning: decisions and untested hypotheses</summary>
          <div className={styles.notes}>
            <p>Each outcome is an <strong>untested hypothesis</strong>, not a validated result: no experiment has been run.</p>
            <ul className={styles.list}>
              <li><strong>Title and photo first.</strong> Less typing may lower listing friction. Measure: completion rate and time to publish.</li>
              <li><strong>Occasion filters.</strong> Use-case browsing may help people discover items across categories. Measure: chip click, then results seen, then request sent.</li>
              <li><strong>Recommendations.</strong> Relevant items earlier may raise requests per search. Measure: requests from Recommended against the normal order.</li>
              <li><strong>Wallet, original refund by default.</strong> Optional reuse of credit may encourage repeat rentals; it is the user&rsquo;s own money, not a price reduction. Measure: repeat rentals within 30 and 60 days, opt-in rate and refund-trust signals.</li>
            </ul>
            <p><strong>Money boundary.</strong> Safeguarded customer balances are not company working capital or revenue; in production a licensed provider would hold them. See the <a href="/wallet-briefing.html">wallet and fee briefing</a> and <a href="#wallet">Wallet design &amp; Swedish regulation</a>.</p>
          </div>
        </details>
        <Back />
      </section>

      <section id="money" className={`widget ${styles.section}`} aria-labelledby="h-money">
        <Head id="h-money" icon="money">Booking and payments <Status kind="simulated" /></Head>
        <p className={styles.intro}>The renter pays when requesting, the owner decides, and earnings are released after a separate completion step. These are <strong>simulated product rules</strong>, not a licensed payment service.</p>
        <figure className={styles.figure}>
          <ol className={styles.money} aria-label="Money flow with two outcomes">
            <li className={styles.node}><strong>1. Renter pays to request</strong><span>All by Swish (test) or all from a sufficient demo wallet.</span></li>
            <li className={styles.node}><strong>2. Request waits</strong><span>Funded but dates not reserved; other requests may overlap.</span></li>
            <li className={styles.node}><strong>3. Owner decides</strong><span>Approve or decline; unanswered requests expire.</span></li>
          </ol>
          <div className={styles.branches}>
            <div className={styles.branch}>
              <h3>Approve</h3>
              <p>Dates confirmed; overlapping requests are declined and refunded automatically.</p>
              <p className={styles.then}>Then <em>Complete demo rental</em> credits the owner&rsquo;s net once.</p>
            </div>
            <div className={styles.branch}>
              <h3>Decline, expiry or lost overlap</h3>
              <p>Wallet part <strong>restored</strong>.</p>
              <p className={styles.then}>Swish part: simulated refund to the original source, or wallet credit if opted in.</p>
            </div>
          </div>
        </figure>
        <ul className={styles.facts} aria-label="Fees and limits">
          <li><strong>20%</strong><span>owner service fee: 150 SEK gives 120 SEK net and 30 SEK commission</span></li>
          <li><strong>0 SEK</strong><span>renter booking fee (waived)</span></li>
          <li><strong>1&ndash;30 days</strong><span>per rental, with no 1,000 SEK demo cap</span></li>
        </ul>
        <h3 className={styles.subhead}>Swish checkout today</h3>
        <Flow label="Current Swish checkout" steps={[
          ["Pay with Swish", "QR on the laptop"],
          ["Choose outcome", "Successful or Failed (test)"],
          ["BankID simulator", "Web demo, verifies no identity"],
          ["MSS status", "Verified PAID sends the request"],
        ]} />
        <details className={styles.details}>
          <summary>Fees, refunds and wallet + Swish</summary>
          <div className={styles.notes}>
            <p>Pay entirely with Swish, or choose Wallet to use your available balance. If it falls short, the QR charges only the remaining Swish amount. Review both amounts before paying; a changed balance needs a fresh review. Wallet-only payments need no QR. Approval never debits the wallet again. Earnings stay <strong>pending</strong> until <em>Complete demo rental</em>; a separate MSS payout is optional.</p>
            <p>Mixed payment example: a 150 SEK booking uses 100 SEK from your wallet and 50 SEK through Swish. On decline, 100 SEK returns to the wallet; the 50 SEK Swish part returns to its source in simulation, or to the wallet if you opted in. A failed mixed payment restores the reserved wallet funds and asks you to review before paying again. There is no real refund API call.</p>
            <p><a href="https://www.hygglo.se/tos">Hygglo Sweden&rsquo;s terms §7.1</a> verify the 20% owner fee; their renter fee varies by category and is not reproduced, and their terms name Stripe, not Swish, as payment provider. The Swish boundary is under <a href="#integration-swish">Integrations: Swish</a>.</p>
          </div>
        </details>
        <details className={styles.details}>
          <summary>Swish step map compared with the official guide</summary>
          <SwishFlowMap variant="overview" idPrefix="swish-map-overview" />
        </details>
        <details className={styles.details}>
          <summary>Balances and consistency</summary>
          <p className={styles.caveat}>
            Balances are database numbers, not held funds. Approving and declining overlaps, with their wallet and refund entries, is one database transaction. The Swish simulator sits outside it, so payments in flight are reconciled by idempotent recovery (a late verified payment for taken dates is declined and refunded, simulated). This is not a claim of distributed ACID or legal compliance. There is no real custody, KYC, bank payout or production BankID authorization; the optional BankID test (see Integrations) is a test-environment identity check only. The phone page only selects a simulator outcome; a verified provider response is still required before a request is funded. It is not a Swish app payment. Production Swish requires separate provider and bank onboarding.
          </p>
        </details>
        <details id="wallet" className={styles.details}>
          <summary>Wallet design &amp; Swedish regulation</summary>
          <p>The demo shows the <strong>marketplace experience</strong> only. In production the regulated parts would belong to a licensed provider. This is a product summary, not legal advice, and I have not had it reviewed by counsel.</p>
          <figure className={styles.figure}>
            <div className={styles.layers}>
              <div className={styles.layer}>
                <h3>Marketplace (this demo)</h3>
                <ul>
                  <li>Listings, requests, owner decisions</li>
                  <li>Shows balances, pending and available earnings</li>
                  <li>Collects the refund choice: original (default) or wallet (opt-in)</li>
                  <li>Sends instructions; reconciles with provider records</li>
                </ul>
              </div>
              <div className={`${styles.layer} ${styles.layerLicensed}`}>
                <h3>Licensed provider (not built)</h3>
                <ul>
                  <li>Holds and safeguards customer funds</li>
                  <li>Redeemability and refunds to the original source</li>
                  <li>Identity checks and anti-money-laundering duties</li>
                  <li>Pays out verified owners</li>
                </ul>
              </div>
            </div>
            <figcaption>Swish and bank rails sit beneath the provider. The demo simulates both layers with a database and the Merchant Swish Simulator.</figcaption>
          </figure>
          <ul className={styles.list}>
            <li><strong>Recommended production arrangement:</strong> use a provider whose verified capabilities cover marketplace payments, held funds and payouts. Swish alone gives no authorization to run a wallet.</li>
            <li><strong>Refund choice:</strong> refund to the original payment method by default; wallet credit only if the renter explicitly opts in, and wallet balances must stay redeemable.</li>
            <li><strong>Owner earnings:</strong> shown as pending until the rental is completed, then available for payout.</li>
            <li><strong>Funds:</strong> held and safeguarded by the licensed provider, not by the marketplace.</li>
            <li><strong>Still needed:</strong> review by counsel, written permission or confirmation from the provider and regulator where relevant, and Swish onboarding through a bank or provider.</li>
          </ul>
          <p>
            Read the <a href="/wallet-briefing.html">full wallet and fee briefing</a> (sources and evidence limits included). Starting points: <a href="https://www.fi.se/sv/betalningar/sok-tillstand/betaltjanster/">FI: payment-services authorization</a> and <a href="https://www.fi.se/sv/betalningar/sok-tillstand/elektroniska-pengar/">FI: e-money authorization</a>.
          </p>
        </details>
        <Back />
      </section>

      <section id="recommendations" className={`widget ${styles.section}`} aria-labelledby="h-rec">
        <Head id="h-rec" icon="recommend">Recommendations <Status kind="working" /></Head>
        <p className={styles.intro}><em>Recommended for you</em> is the default sort. It ranks on the server from completed rentals, with no external AI.</p>
        <ul className={styles.list}>
          <li>Leans towards categories you have rented and what similar renters rented.</li>
          <li>Your own listings are never recommended; explicit filters and sorts always win.</li>
          <li>Ranking stays invisible: no scores, hearts or trust badges are shown.</li>
        </ul>
        <details className={styles.details}>
          <summary>How the ranking works</summary>
          <ul className={styles.list}>
            <li><strong>Your rental history.</strong> A completed, paid, confirmed rental that ended before today (Stockholm date, or whose earnings are available) moves results towards that category, with a 180-day half-life. Failed, pending, unpaid and owner-only bookings are ignored.</li>
            <li><strong>Similar renters.</strong> Only completed paid rentals count, once per account and listing. Accounts are similar by cosine similarity and only if they share at least 2 listings; a candidate needs at least 2 similar accounts behind it. Other accounts&rsquo; identities and histories are not sent to your browser; these thresholds reduce weak matches but are not an anonymity guarantee.</li>
            <li><strong>Blend and popularity.</strong> Without personal signals, item rental history supplies the order; popularity and history are one signal, not counted twice. Above 500 listings or 20,000 interaction rows, personalisation is skipped, not browsing. Timeouts offer Retry.</li>
            <li><strong>Demo origin.</strong> Within Recommended only, listings created by demo accounts come before seeded mock listings (a seeded listing stays mock even if edited).</li>
            <li><strong>Testing it.</strong> There is no quick manual recipe: similar-renter candidates need completed paid rentals by at least two similar accounts. Recommendations are not a safety or quality guarantee.</li>
          </ul>
        </details>
        <details className={styles.details}><summary>When a recommendation succeeds</summary><p>Signed in on Recommended, cards at least half visible are reported privately as listing ids and times. If a later booking of that item becomes a completed paid rental, a view in the seven days before the booking counts as an attributed rental. Clicks and unanswered requests do not count. Generic Recommended cards are included even without personalised signals.</p><p>Views are deduplicated per account, item and hour, with at most 600 per account daily. The displayed rate is the share of distinct seen listings later rented, since tracking began. Reports are best-effort and browser-assisted: this is descriptive attribution, not proof the recommendation caused a rental. No external analytics service is used.</p></details>
        <aside id="future-message-analysis" className={styles.card} aria-labelledby="h-future-msg">
          <h3 id="h-future-msg">Future development <Status kind="planned">Planned, not implemented</Status></h3>
          <p>Later, with explicit consent, message analysis could pick up factual details about an item (for example accessories, condition or size) and suggest them as metadata. The owner would review the suggestions and approve only verified facts before anything becomes public.</p>
          <p>The aim is more accurate catalogue search matching and recommendation ranking, and better SEO (search engine) and AEO (answer engine) discoverability. No ranking or placement is guaranteed.</p>
          <p>Private messages, personal data and contact details would never be republished. Today none of this exists: recommendations use completed rental history, not messages. Chat is retired; only an optional private request note exists.</p>
        </aside>
        <RecommendationOutcomeStats />
        <Back />
      </section>

      <section id="ai" className={`widget ${styles.section}`} aria-labelledby="h-ai">
        <Head id="h-ai" icon="create">Create listing flow</Head>
        <p className={styles.intro}>Signed in at <Link href="/create">/create</Link>, a listing takes three steps. You review everything before it is published.</p>
        <Flow label="Create listing steps" steps={[
          ["Your item", "1–5 photos, a title and a cover"],
          ["Description", "Edit the suggested text, category and price"],
          ["Review and publish", "Check the summary, then publish"],
        ]} />
        <div className={styles.split}>
          <div>
            <h3>Photo suggestions <Status kind="working">Working · OpenAI</Status></h3>
            <p>OpenAI sees only the <strong>cover photo and title</strong>, with strict caps. The price is an estimate.</p>
          </div>
          <div>
            <h3>AI search <Status kind="working">Working · rule-based</Status></h3>
            <p>The sparkle button beside search answers from fixed rules, not OpenAI, and makes no paid AI calls.</p>
          </div>
        </div>
        <details className={styles.details}>
          <summary>AI inputs, caps and cache</summary>
          <ul className={styles.list}>
            <li>OpenAI (<code>gpt-4o-mini</code>) receives only your title and the cover photo, resized to 512 px for low-cost analysis, with output capped at 450 tokens. Other photos are not sent.</li>
            <li>It drafts description, category and price, written as a rental ad for the item. Review the draft; the price is an estimate.</li>
            <li>Identical requests reuse a 24-hour per-account cache. Reordering photos makes no AI call; Regenerate uses the new cover.</li>
            <li>Default limits: 50 paid attempts in total, 20 per UTC day and 5 per account per UTC day. Failed attempts also count.</li>
            <li>At the limit, or if AI is unavailable, title-based suggestions still work.</li>
            <li>AI search accepts English or Swedish; empty, it types example requests as a hint only (never sent).</li>
          </ul>
        </details>
        <details className={styles.details}>
          <summary>Fields, location and publishing</summary>
          <ul className={styles.list}>
            <li>Drag a photo to the first position or choose Make cover. Validation messages are plain English.</li>
            <li>&ldquo;Use my location&rdquo; never prompts automatically and sends only a rough nearest city.</li>
            <li>Availability is All dates (default) or Choose dates (inclusive, up to 365 days); the API treats other dates as unavailable.</li>
            <li>After publishing you land on the listing with a short confirmation. An interrupted publish is retried safely without creating a duplicate. Only the owner sees Edit listing (<code>/listings/[id]/edit</code>), and the API enforces ownership.</li>
            <li>Each listing records, immutably, whether it is seeded or created by a demo account, and how its description was written. AI is only claimed from a server-issued receipt, never from the browser, and recording it makes no extra paid call.</li>
          </ul>
        </details>
        <p className={styles.small}>How the OpenAI connection works and what production would add: <a href="#integration-openai">Integrations: OpenAI</a>.</p>
        <Back />
      </section>

      {/* ───────────── Engineering ───────────── */}

      <section id="architecture" className={`widget ${styles.section}`} aria-labelledby="h-arch">
        <Head id="h-arch" icon="arch">Architecture</Head>
        <p className={styles.intro}>Four layers, each with one job: browser, Next.js, Express API and PostgreSQL. Only servers talk to the database and outside providers. The diagram follows one QR payment from start to finish.</p>
        <ArchitectureFlow idPrefix="arch" />
        <ul className={styles.list}>
          <li><strong>Shared contracts:</strong> request and response shapes are Zod schemas in one package, used by web, API and mobile.</li>
          <li><strong>Private data is never cached:</strong> account, payment and personalised catalogue pages use <code>no-store</code>.</li>
        </ul>
        <details className={styles.details}>
          <summary>External services and caching</summary>
          <ul className={styles.list}>
            <li><strong>Swish Merchant Swish Simulator</strong> is called by the API server-side with mutual TLS. Test environment only.</li>
            <li><strong>OpenAI</strong> receives only the title and cover photo for Create listing suggestions. No other third-party service is called with user data, apart from the optional BankID test step, called by the server only when explicitly selected and configured (off by default; it authorises no payment). See <a href="#integrations">Integrations</a>.</li>
            <li><strong>Catalogue pages:</strong> server-rendered with <code>no-store</code>, since ranking and own-listing exclusion depend on the viewer. Public listing details and categories may be cached for 60 seconds.</li>
            <li><strong>Mobile:</strong> an Expo / React Native app with native screens. Development previews are separate from an app-store release; physical-phone testing remains a distinct check.</li>
          </ul>
        </details>
        <details className={styles.details}>
          <summary>Decisions and trade-offs</summary>
          <ul className={styles.list}>
            <li><strong>Separate web and API.</strong> The API serves web and native clients alike and scales or fails independently. Cost: two deployments and a proxy hop.</li>
            <li><strong>Same-origin proxy.</strong> The browser only calls the web origin, so secrets stay on the server and no cross-origin cookie rules are needed. Cost: Next.js is in the request path.</li>
            <li><strong>SEK is canonical.</strong> Rental rates are integer SEK per day; wallet entries and fees use integer öre. There is no currency switcher.</li>
            <li><strong>Location is opt-in.</strong> Nearest-first sorting asks for browser location only when chosen; a city can be picked manually.</li>
            <li><strong>Limited design system.</strong> Tamagui provides a small monochrome theme shared by web and native, with light and dark themes; plain CSS handles page layout. Cost: a heavier dependency.</li>
          </ul>
        </details>
        <details id="readiness" className={styles.details}>
          <summary>Production readiness: what is still missing</summary>
          <p>This is a demo with one small instance per service. Before it handled real users or money, I would expect at least:</p>
          <ul className={styles.list}>
            <li>Real money: legal counsel review, a licensed provider that holds funds, Swish onboarding, and accounting review covering refunds and payouts; the step-by-step plan is under <a href="#integration-swish">Integrations: Swish</a>. Nothing here claims any licence, certification or compliance.</li>
            <li>Phone-enabled Swish sandbox enrolment, so the approval step can be tested on a device.</li>
            <li>Physical native device tests of the mobile app.</li>
            <li>Photo AI: quality and safety evaluation, retention policy and production usage controls. Demo limits count attempts, not money, and do not cover other uses of the same API key.</li>
            <li>Authentication hardening: email verification, password reset, multi-factor options, and abuse and fraud controls.</li>
            <li>Admin tooling with access control and audit logging.</li>
            <li>Observability: structured logs, metrics, tracing, alerting and defined recovery objectives, plus backup and restore drills.</li>
            <li>Privacy work: data retention, deletion, consent and a data-protection assessment.</li>
            <li>Capacity planning, load testing, high availability and a dependency and vulnerability process.</li>
            <li>Moderation, dispute handling and insurance questions that a rental marketplace needs.</li>
          </ul>
        </details>
        <Back />
      </section>

      <section id="performance" className={`widget ${styles.section}`} aria-labelledby="h-perf">
        <Head id="h-perf" icon="perf">Performance</Head>
        <p className={styles.intro}>I prioritised a small first screen, reads that do not wait on each other, safe caching and bounded work. Each card gives the decision, why, its cost and what checks it. Speed under real load is not measured yet.</p>
        <PerformanceStory />
        <details className={styles.details}>
          <summary>Payment confirmation: remove waiting, not verification</summary>
          <p>The API checks the provider immediately after submission, then retries pending status after two seconds. A slow submission response no longer blocks the phone&rsquo;s status checks. Longer in-flight locks still prevent duplicate work; unknown outcomes back off rather than retrying payment.</p>
          <p>In the same isolated test, a provider ready after 600 ms reached the result in about 2.0 seconds instead of 12.2 seconds. This measures our scheduling change, not live Swish speed or performance under load. Success still requires a verified provider response.</p>
        </details>
        <Back />
      </section>

      <section id="security" className={`widget ${styles.section}`} aria-labelledby="h-sec">
        <Head id="h-sec" icon="security">Security</Head>
        <p className={styles.intro}>Secrets stay on the server, the server checks ownership, and money steps run in database transactions.</p>
        <p className={styles.caveat}>These describe how the code is designed. They are not the result of a security audit, penetration test or any certification.</p>
        <details className={styles.details}>
          <summary>Security principles in detail</summary>
          <ul className={styles.list}>
            <li><strong>Authentication:</strong> demo-account passwords are hashed with scrypt and a per-user salt and compared in constant time. Unknown accounts still run the hash to limit user enumeration. Sign-in attempts are rate limited.</li>
            <li><strong>Sessions:</strong> a cookie that is <code>HttpOnly</code> and <code>SameSite=Lax</code>, and <code>Secure</code> over HTTPS. State-changing API requests from a foreign <code>Origin</code> are refused.</li>
            <li><strong>Ownership:</strong> edits, removals, approvals and payouts check on the server that the signed-in account owns the listing, request or wallet. Owner views never show a renter&rsquo;s payment method or refund split.</li>
            <li><strong>Data integrity:</strong> all SQL is parameterized. Money-moving steps (wallet debits, approval with automatic declines, refunds) run in database transactions with row locks.</li>
            <li><strong>External payments:</strong> Swish is outside those transactions. Payment creation is idempotent by request ID and persisted before Swish is called; callbacks are notifications only and final status is read from Swish. An unknown network outcome stays &ldquo;unknown&rdquo; rather than being reported as paid or blindly retried.</li>
            <li><strong>Input and errors:</strong> inputs are validated against shared Zod schemas, and errors returned to clients do not include internals.</li>
            <li><strong>Secrets:</strong> the database URL, API keys and Swish certificates live in server-side configuration only, never in Git, images or browser code.</li>
            <li><strong>Platform:</strong> the API sets standard security headers (via Helmet) and containers run as a non-root user.</li>
            <li>Shared demo accounts must not receive personal information. This is a rule for users, not something the system can enforce.</li>
          </ul>
        </details>
        <Back />
      </section>

      <section id="test-suite" className={`widget ${styles.section}`} aria-labelledby="h-suite">
        <Head id="h-suite" icon="tests">Automated tests &amp; QA</Head>
        <p className={styles.intro}>A regression suite guards against user-reported problems coming back. See the latest recorded results here:</p>
        <Link className={styles.testsCta} href="/about/tests" data-about-tests-cta>
          <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false"><path d="M9 3h6M10 3v6l-5 9a2 2 0 0 0 1.8 3h10.4a2 2 0 0 0 1.8-3l-5-9V3" /><path d="m9.5 15 2 2 3.5-4" /></svg>
          <span>Open automated tests</span>
          <svg className={styles.testsCtaArrow} viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false"><path d="M5 12h14M13 6l6 6-6 6" /></svg>
        </Link>
        <ul className={styles.list}>
          <li>Results are grouped by feature. Expand a feature for compact rows; select a case for details.</li>
          <li>The page is read-only: visitors cannot start tests.</li>
          <li>The <Link href="/about/tests?tab=manual">Manual checklist</Link> tab saves your pass/fail marks in this browser only.</li>
        </ul>
        <details className={styles.details}>
          <summary>Run the suite locally</summary>
          <ul className={styles.list}>
            <li><code>npm run test:regression -w @demo/web</code>: the whole suite, helper tests then browser checks.</li>
            <li><code>npm run test:regression:unit -w @demo/web</code>: fast helper tests only, no server or database.</li>
            <li><code>npm run qa:regression -w @demo/web</code>: builds the web app and starts its own isolated production server and read-only fixture API on separate local ports, stopped afterwards. All fixtures are mocked: no real payment, database or AI. It never uses an already running server.</li>
            <li>The browser part needs <code>playwright-core</code> (override with <code>PLAYWRIGHT_MODULE</code>) and Chrome (<code>CHROME_PATH</code> optional).</li>
            <li>Sources: <code>apps/web/test/user-regressions.test.ts</code> and <code>apps/web/qa/user-regressions.cjs</code>.</li>
          </ul>
        </details>
        <details className={styles.details}>
          <summary>What the regression suite guards</summary>
          <ul className={styles.list}>
            <li>No standalone Swish lab link or retired explanatory paragraph on the listing page.</li>
            <li>One catalogue disclaimer; Sort sits with the results; no separate &ldquo;Prices in SEK&rdquo; note.</li>
            <li>No automatic or saved rental dates on a fresh search.</li>
            <li>Progressive listing calendar: the first click shows one date and a 1-day total, a second click shows Start and End.</li>
            <li>No save hearts or rental-history, trust or ranking scores on catalogue cards, listing details, related cards or profiles, signed in or out.</li>
            <li>No chat entry points; old chat routes redirect.</li>
            <li>Dialogs close with Escape and return focus, respect reduced motion, and closing never creates a payment. Only an unfinished payment window asks before closing.</li>
          </ul>
        </details>
        <details className={styles.details}>
          <summary>How the results page reports a run</summary>
          <p>The top summary shows the overall verdict, how many checks reported so far have a result (the total can grow during a run), the last update, the git commit and whether it was clean, and that the run was on a local developer machine, not this deployed site. Public cases show privacy-safe coverage summaries and actual metadata only; failures show only a generic error line. On a phone, case details fill the screen with a <em>Back to cases</em> button. The page refreshes while a run is live and pauses while the tab is hidden. A run with no heartbeat for about a minute is flagged as possibly interrupted, and unfinished checks show &ldquo;Last seen running&rdquo; or &ldquo;Never started&rdquo;, never passed. If no live run can be read, the page shows the older recorded snapshot (17 scoped checks) with a banner saying so.</p>
          <p>Manual checklist results are not tied to an account, can be exported as JSON, and <em>Reset run</em> archives the run (with failures and notes) instead of deleting it. History keeps the newest runs only.</p>
        </details>
        <details className={styles.details}>
          <summary>Other checks and how work is delivered</summary>
          <ul className={styles.list}>
            <li><code>npm run typecheck</code>, <code>npm test</code> and <code>npm run build</code> run across all workspaces. Contracts build first.</li>
            <li>Unit tests need no database. Integration tests run against an isolated schema created and removed per run, and are skipped without a test database.</li>
            <li>Feature browser checks in <code>apps/web/qa</code> cover desktop and phone-sized layouts, light and dark themes, and the Test steps guide. Physical-device testing and load testing remain outstanding.</li>
            <li>Work is split into parallel branches in separate Git worktrees. One owner reviews, merges and deploys; contributors never deploy.</li>
            <li>Migrations are versioned and run as the API release command, before traffic switches. Seed data is idempotent.</li>
          </ul>
        </details>
        <p className={styles.back}><Link href="/">Back to the catalogue</Link> · <a href="#contents">Back to contents</a></p>
      </section>

      {/* ───────────── Integrations ───────────── */}

      <section id="integrations" className={`widget ${styles.section}`} aria-labelledby="h-integrations">
        <Head id="h-integrations" icon="plug">Integrations</Head>
        <p className={styles.intro}>Three outside services. Only the API server talks to them; keys and certificates never reach the browser.</p>
        <nav aria-label="Integration providers">
          <ul className={styles.providerNav}>
            {(Object.keys(providers) as ProviderId[]).map((id) => (
              <li key={id}><a href={`#${providers[id].anchor}`}><ProviderLogo id={id} height={28} /><span><strong>{providers[id].name}</strong><small>{providers[id].role}</small></span></a></li>
            ))}
          </ul>
        </nav>
        <div className={styles.tableWrap} role="region" aria-label="Integration status" tabIndex={0}>
          <table className={`${styles.table} ${styles.statusTable}`}>
            <thead><tr><th scope="col">Provider</th><th scope="col">Today</th><th scope="col">Production</th></tr></thead>
            <tbody>
              <tr><th scope="row">Swish</th><td data-label="Today"><Status kind="simulated">Simulated · test only</Status> Payments and payouts on the official Merchant Swish Simulator. Refunds are local records.</td><td data-label="Production"><Status kind="planned" /> Needs an approved funds flow, agreements, certificates and reconciliation.</td></tr>
              <tr><th scope="row">OpenAI</th><td data-label="Today"><Status kind="working" /> Photo suggestions in Create listing, reviewed by you. AI search does not call OpenAI.</td><td data-label="Production"><Status kind="planned" /> Quality and safety evaluation, retention policy and spend controls.</td></tr>
              <tr><th scope="row">BankID</th><td data-label="Today"><Status kind="simulated">Simulated · web only</Status> No identity proof or BankID API call. The genuine test integration is off, needs setup and is not verified end to end.</td><td data-label="Production"><Status kind="planned" /> Needs a bank agreement and a bank-issued certificate.</td></tr>
            </tbody>
          </table>
        </div>
        <p className={styles.caveat}>Logos are trademarks of their owners, shown only to identify the service used. No affiliation, partnership, certification or endorsement is claimed.</p>
        <Back />
      </section>

      <section id="integration-swish" className={`widget ${styles.section}`} aria-labelledby="h-int-swish">
        <div className={styles.providerHead}><ProviderLogo id="swish" height={40} /><h2 id="h-int-swish">Swish <Status kind="simulated">Test only</Status></h2></div>
        <p className={styles.intro}>The demo&rsquo;s payment method, used only against Swish&rsquo;s official test simulator. No Swish app, SMS or real money.</p>
        <ul className={styles.list}>
          <li><strong>Payments:</strong> the API creates payment requests on the Merchant Swish Simulator (MSS) over mutual TLS, from a fixed fictional payer to the demo merchant alias.</li>
          <li><strong>Status:</strong> the request ID is stored before sending. Callbacks only notify; the final status is read back from Swish. An unknown outcome stays UNKNOWN and is never blindly resent.</li>
          <li><strong>Payouts</strong> are real simulator calls; <strong>refunds</strong> are local records only.</li>
        </ul>
        <p className={styles.small}>Booking rules, fees and the wallet: <a href="#money">Booking and payments</a> and <a href="#wallet">Wallet design</a>.</p>
        <details className={styles.details}>
          <summary>Current demo in detail</summary>
          <ul className={styles.list}>
            <li><strong>Optional identity step.</strong> A separate, off-by-default BankID test step can precede the simulator result: see <a href="#integration-bankid">Integrations: BankID</a>. The ordinary simulator payment needs no BankID.</li>
            <li><strong>Payouts:</strong> <em>Withdraw</em> sends a real signed payout request to the simulator, to a fixed fictional recipient, and keeps the wallet amount reserved until the result is reconciled.</li>
            <li><strong>Refunds:</strong> local only, never a provider call. The Swish part is recorded as a simulated refund to the original source, or credited to the demo wallet if the renter opted in.</li>
            <li><strong>Commission:</strong> the whole payment goes to the demo merchant alias; the 20% owner fee and owner net are entries in the demo database, credited after <em>Complete demo rental</em> (older bookings keep their approval-time release).</li>
            <li><strong>Not supported:</strong> cancelling or refunding a confirmed paid booking.</li>
          </ul>
        </details>
        <details className={styles.details}>
          <summary>Full 16-step guide mapping</summary>
          <SwishFlowMap variant="detail" idPrefix="swish-map-detail" />
        </details>
        <details className={styles.details}>
          <summary>Production plan: 7 gates <Status kind="planned">Not built</Status></summary>
          <p>Ordered gates; each must pass before the next. Everything here is future work.</p>
          <ol className={styles.list}>
            <li><strong>1. Funds flow and merchant contract.</strong> Written approval of the funds flow by a bank or licensed payment provider, with counsel: merchant of record, payee, owner onboarding, safeguarding and release. Payment services need permission from Finansinspektionen; no exemption is assumed. Then a production Swish Handel agreement, merchant number and certificates, server-only and separate from the simulator, with expiry monitoring and rotation. Simulator readiness is not production onboarding.</li>
            <li><strong>2. Official Swish request, QR and app.</strong> Replace our local /pay link with an official Swish payment request: the payment request token and Swish QR code from Swish, scanned or opened in the Swish app. The payer accepts in the Swish app, then continues from Swish to the BankID app to sign, handled by Swish (guide steps 4 to 14). Our BankID simulator and the optional BankID test sign-in leave the payment path; neither is Swish signing.</li>
            <li><strong>3. Immutable verified payments.</strong> A booking counts as paid only after a server-verified PAID status with matching amount, currency, payee and reference, never from a callback body, return URL or screenshot. Verified payment records are append-only, and callbacks are reconciled against status reads; unknown outcomes are never resubmitted.</li>
            <li><strong>4. Refunds and payouts.</strong> Refunds go through the Swish refund API against the original payment, not as a new payout. Owner payouts need Swish Utbetalning, a separate agreement with its own Swish number, or another approved route; eligibility, limits and release rules come first.</li>
            <li><strong>5. Commission as a ledger entry.</strong> A Swish payment names one payee; no reviewed source shows an automatic marketplace split. The 20% owner fee stays an internal ledger entry deducted before owner release, as agreed in gate 1.</li>
            <li><strong>6. Receipts and accounting.</strong> Receipts that separate rental, commission, any applicable VAT and refunds; a balanced ledger reconciled with Swish reports and the bank statement, reviewed by an accountant.</li>
            <li><strong>7. Operations, accessibility and a test pilot.</strong> Monitoring and alerts for stuck or unknown payments, certificate expiry and callback failures; support and incident routines; an accessibility review of checkout and receipts; then a small controlled pilot before any public launch.</li>
          </ol>
        </details>
        <details className={styles.details}>
          <summary>Marketplace recipient and commission</summary>
          <p>A Swish payment request names one payee. No reviewed source shows a native marketplace split or held-funds wallet, so splitting, holding and releasing owner money would be designed with the bank or a licensed provider. The platform commission would be an explicit ledger entry, not something Swish splits off. A booking or wallet reservation is not a card authorisation or escrow.</p>
          <p>Hygglo&rsquo;s own terms name Stripe as their payment provider; nothing here implies Hygglo uses Swish.</p>
        </details>
        <details className={styles.details}>
          <summary>Refunds versus payouts</summary>
          <p>A <strong>refund</strong> returns all or part of an original payment to the payer and needs the original payment reference. A <strong>payout</strong> is a new transfer from the business to an individual, under its own agreement. The demo calls the simulator for payouts but only simulates refunds. In production an unresolved refund or payout stays open until reconciled.</p>
        </details>
        <details className={styles.details}>
          <summary>Reconciliation, receipts and tax</summary>
          <ul className={styles.list}>
            <li>Reconcile provider IDs and statuses against the bank statement and the amounts owed to owners. Swedbank offers Swish reports in its internet bank; their format and automation are not verified here.</li>
            <li>Receipts separate the rental, the platform commission, any applicable VAT, and refunds or credit notes. A Swish confirmation alone is not a complete receipt.</li>
            <li>Bokföringsnämnden says each Swish payment needs its own verification data, and bank Swish specifications may need supplementing.</li>
            <li>VAT, invoicing roles and who is the seller need an accountant&rsquo;s review; no single VAT rate is assumed. Today the demo keeps wallet and booking entries, not a general ledger.</li>
          </ul>
        </details>
        <h3 className={styles.sourcesHead}>Sources</h3>
        <ul className={styles.sources}>
          <Src href="https://developer.swish.nu/documentation/guides/qr-codes-for-your-terminal">Swish developer guide: QR codes for your terminal (source of the 16 step numbers)</Src>
          <Src href="https://developer.swish.nu/documentation/guides/create-a-payment-request">Swish developer guide: create a payment request</Src>
          <Src href="https://developer.swish.nu/documentation/guides/refund-a-payment">Swish developer guide: refund a payment</Src>
          <Src href="https://developer.swish.nu/documentation/guides/make-a-payout">Swish developer guide: make a payout</Src>
          <Src href="https://www.swish.nu/technical-guide">Swish technical guide</Src>
          <Src href="https://www.swedbank.se/foretag/betala-och-ta-betalt/swish/swish-handel.html">Swedbank: Swish Handel</Src>
          <Src href="https://www.swedbank.se/foretag/betala-och-ta-betalt/swish/swish-utbetalning.html">Swedbank: Swish Utbetalning</Src>
          <Src href="https://www.fi.se/sv/betalningar/sok-tillstand/betaltjanster/">Finansinspektionen: payment-services authorisation</Src>
          <Src href="https://www.bfn.se/fragor-och-svar/bokforing/swishbetalningar/">Bokföringsnämnden: Swish payments in bookkeeping (updated 2024-10-02)</Src>
          <Src href="https://www.skatteverket.se/foretag/moms/saljavarorochtjanster/momslagensregleromfakturering.4.58d555751259e4d66168000403.html">Skatteverket: VAT invoicing rules</Src>
          <Src href="https://www.hygglo.se/tos">Hygglo Sweden terms (effective 2026-03-17)</Src>
        </ul>
        <p className={styles.caveat}>Product notes, not legal, tax or accounting advice. Some Swish developer pages render only with JavaScript and were checked through their official search excerpts.</p>
        <Back />
      </section>

      <section id="integration-openai" className={`widget ${styles.section}`} aria-labelledby="h-int-openai">
        <div className={styles.providerHead}><ProviderLogo id="openai" height={40} /><h2 id="h-int-openai">OpenAI <Status kind="working" /></h2></div>
        <p className={styles.intro}>Used for one feature: photo suggestions in Create listing. Exact inputs, cache and caps are in <a href="#ai">Create listing flow</a>.</p>
        <ul className={styles.list}>
          <li><strong>Real calls:</strong> the API sends your title and the cover photo to OpenAI and gets back a draft description, category and price.</li>
          <li><strong>Your review is required:</strong> every field stays editable, and nothing is published until you press publish.</li>
          <li><strong>No OpenAI search:</strong> AI search answers from fixed rules and makes no OpenAI call.</li>
        </ul>
        <details className={styles.details}>
          <summary>Quota and production plan <Status kind="planned">Not built</Status></summary>
          <ul className={styles.list}>
            <li><strong>Today:</strong> identical requests reuse a cached answer, and fixed attempt limits apply. At a limit, or if OpenAI is unavailable, title-based suggestions are used.</li>
            <li>Evaluate draft quality and safety, such as wrong categories, misleading prices and unsuitable photos, before wider use.</li>
            <li>Write a retention and privacy policy for what is sent. OpenAI documents abuse-monitoring logs kept for up to 30 days by default.</li>
            <li>Add spend controls per project. Today&rsquo;s limits count attempts, not money, and do not cover other uses of the same key.</li>
            <li>Keep mandatory human review; the price stays an estimate. Any AI-powered search would be a separate, evaluated change.</li>
          </ul>
        </details>
        <h3 className={styles.sourcesHead}>Sources</h3>
        <ul className={styles.sources}>
          <Src href="https://platform.openai.com/docs/guides/images-vision">OpenAI API: images and vision</Src>
          <Src href="https://platform.openai.com/docs/guides/your-data">OpenAI API: data controls</Src>
          <Src href="https://openai.com/policies/usage-policies/">OpenAI usage policies</Src>
          <Src href="https://openai.com/brand/">OpenAI brand guidelines</Src>
        </ul>
        <Back />
      </section>

      <section id="integration-bankid" className={`widget ${styles.section}`} aria-labelledby="h-int-bankid">
        <div className={styles.providerHead}><ProviderLogo id="bankid" height={40} /><h2 id="h-int-bankid">BankID <Status kind="simulated">Web simulation</Status></h2></div>
        <p className={styles.intro}>Two separate paths. Neither authorises a real payment, and the payment result always comes from the MSS status.</p>
        <div className={styles.paths}>
          <article className={styles.path} data-bankid-path="simulator">
            <h3>Web BankID simulator <Status kind="simulated">Simulated · in checkout</Status></h3>
            <ul>
              <li>Appears after you choose a test outcome on the phone page.</li>
              <li>Calls no BankID API and verifies no identity.</li>
              <li>Asks for no PIN or personal number; cannot sign in or switch accounts.</li>
              <li>No setup needed.</li>
            </ul>
          </article>
          <article className={`${styles.path} ${styles.pathDashed}`} data-bankid-path="genuine">
            <h3>Genuine BankID test <Status kind="off" /></h3>
            <ul>
              <li>Off by default and hidden unless the server is configured.</li>
              <li>Uses the real BankID <em>test</em> app on a spare phone.</li>
              <li>Proves a test sign-in only, not a payment authorisation.</li>
              <li>Not verified end to end yet.</li>
            </ul>
          </article>
        </div>
        <details className={styles.details}>
          <summary>Simulator behaviour in detail</summary>
          <p>In ordinary QR checkout, choose <em>Successful payment</em> or <em>Failed payment</em>, then <em>Simulate verification</em> to return to the payment result. This is our own labelled demo screen, not an official BankID simulator or identity proof. <em>Fail verification</em> shows a small <em>Something went wrong</em> popup. <em>Try again</em> returns to verification; <em>Cancel</em> returns to the payment choices. Failure, cancel, back or reload before confirmation starts no payment. Once submitted, the selected payment outcome stays tied to the existing backend operation; <em>Check again</em> recovers a failed or unknown status check. Only an authoritative MSS result can show payment success. The BankID mark is shown only to name the service; it does not mean the web simulator is genuine BankID.</p>
        </details>
        <details className={styles.details}>
          <summary>Genuine BankID test: setup and technical details</summary>
          <ul className={styles.list}>
            <li><strong>When it appears.</strong> Only when the server is configured and your demo account is linked to a test identity does the listing show <em>Verify with BankID (test)</em>. It is independent of Swish and you choose it explicitly. New Swish QR bookings made this way record <em>bankid-test</em> as their payment identity; wallet and older bookings are unchanged.</li>
            <li><strong>Flow.</strong> The phone page first sends you to the real BankID <em>test</em> app; the server then checks the linked test identity and the original browser binding, and only afterwards can you choose the simulator success or error result. It is not Swish signing, not a payment authorisation and not production compliance.</li>
            <li><strong>Setup.</strong> Use a spare phone you operate yourself, configured for BankID test (the CUST setting) with a test BankID issued to you; do not reconfigure your everyday BankID. The BankID app handles PIN or Touch ID and its look cannot be styled by this site.</li>
            <li><strong>Privacy.</strong> The raw personal number, name and PIN are never returned to the browser or stored or logged; the server only receives the issued test personal number transiently, to compare it by HMAC with the renter mapping. If the sign-in cookie is missing the app returns you to the original browser.</li>
            <li><strong>Not verified yet.</strong> No end-to-end run with a genuine BankID test app has been verified. Until setup is done the option stays hidden and nothing here is claimed to work end to end.</li>
            <li><strong>Production <Status kind="planned">Not built</Status></strong> Production BankID needs an agreement with a selling bank and a bank-issued certificate; the shared BankID test certificate and test CA are public and must never be used with production credentials. BankID publishes no price.</li>
          </ul>
        </details>
        <h3 className={styles.sourcesHead}>Sources</h3>
        <ul className={styles.sources}>
          <Src href="https://developers.bankid.com/getting-started/environments">BankID: environments (test and production)</Src>
          <Src href="https://developers.bankid.com/test-portal/bankid-for-test">BankID: BankID for test</Src>
        </ul>
        <Back />
      </section>

    </main>
  );
}
