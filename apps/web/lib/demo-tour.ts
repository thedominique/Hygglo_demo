// Pure model for the opt-in guided tour. No React, no DOM: unit-testable.
// Only tour progress is ever stored here; accounts, bookings and wallets are never touched.

export const TOUR_STORAGE_KEY = "demo-tour:v1";
export const TOUR_VERSION = 1;

export type TourStep = {
  id: string;
  title: string;
  /** Short body. Mentions roles and demo-only money where relevant. */
  body: string;
  /** Page this step lives on. */
  href: string;
  /** True when the current pathname hosts the step. */
  match: (pathname: string) => boolean;
  /** Existing selectors, first visible match wins. */
  targets: string[];
  /** Explanation shown when the target is not on screen (signed out, no data, other page). */
  fallback: string;
};

const is = (path: string) => (pathname: string) => pathname === path || pathname === `${path}/`;
const starts = (prefix: string) => (pathname: string) => pathname.startsWith(prefix);

export const TOUR_STEPS: readonly TourStep[] = [
  { id: "search", title: "Search the catalogue", body: "Type what you need, even a rough spelling, or tap the sparkle for plain-word search. Your own items are hidden. Related items below results change nothing until expanded. No match? Post a request. Scrolling shrinks the logo to D under a darker top fade.", href: "/", match: is("/"), targets: ['form[role="search"]'], fallback: "The search bar lives on the home page." },
  { id: "filters", title: "Filter by category, city and dates", body: "Near uses your saved city or an own listing’s city. When starts with Any dates. Link filters and cleared choices win. Filters separates Category and Occasion; Sort sits above results. No location prompt.", href: "/#catalogue", match: is("/"), targets: ['[role="group"][aria-label="Categories and filters"]'], fallback: "Filters live on the home page above the listings." },
  { id: "photos", title: "Listing photos", body: "Opening an item shows a placeholder with a soft light sweep; reduced motion stays still. Photos keep their space while loading. Use arrows, dots or swipe. Back restores your place. Mock photos and crops are illustrative; uploads keep their own photos.", href: "/", match: starts("/listings/"), targets: ['[role="group"][aria-label$=" photos"]', '[aria-roledescription]', "main img"], fallback: "Open any listing from the catalogue to see its photo gallery. The tour will not open one for you." },
  { id: "dates", title: "Pick dates to book", body: "Pick dates and review the total; requests can exceed SEK 1,000. Close a paid receipt to pick new dates immediately; keyboard focus returns. View request opens details. Dashed marks are private pending requests; confirmed dates block others.", href: "/", match: starts("/listings/"), targets: ['.hd-mbar', 'aside[aria-label="Booking"]'], fallback: "The booking panel is on a listing page. Open a listing first." },
  { id: "swish", title: "Pay by QR (demo)", body: "Sign in; dates return. Swish: demo number on phones only → Pay → scan with your camera. Choose outcome → Simulate verification. Fail verification: Try again or Cancel. Results update automatically. Unknown stays recoverable. Real BankID test is separate.", href: "/", match: starts("/listings/"), targets: [".hd-mbar", 'aside[aria-label="Booking"]'], fallback: "Checkout starts from a listing: open one, pick dates, then Request to rent. The tour never opens it or pays for you." },
  { id: "requests", title: "Requests and owner approval", body: "Loading uses neutral placeholders. Requests to review and My requests are separate from Bookings. Ongoing rentals show days until return, without a Confirmed badge. Only owner approval reserves dates; overlaps are auto-declined and refunded.", href: "/account", match: is("/account"), targets: ["#account-overview", "#requests", "#bk", "main"], fallback: "Booking requests are on your account page. Sign in with a demo account to see them." },
  { id: "wallet", title: "Wallet: demo money only", body: "Use wallet funds, then Swish for any remainder. Owner earnings arrive after completion. Refunds return to their sources unless you chose wallet credit. All money is simulated. Wallet-only success shows a large blue check.", href: "/account", match: is("/account"), targets: ['section[aria-labelledby="wallet-heading"]'], fallback: "The wallet appears on your account page once you are signed in. Not shown signed out." },
  { id: "note", title: "Optional note to the owner", body: "Message to the owner grows as you type, then scrolls at three times its height. Up to 1000 characters; no chat. View request lets you edit or cancel while awaiting approval. Edits need price review and explicit replacement payment.", href: "/", match: starts("/listings/"), targets: [".hd-mbar", 'aside[aria-label="Booking"]'], fallback: "The booking panel is on a listing page. Open any item to see it." },
  { id: "create", title: "Create a listing", body: "Your item → Description → Review. Make cover or reorder photos without an AI call. Next step drafts from title and cover; review the price. Date fields ease into place; reduced motion stays still. This guide never generates or publishes.", href: "/create", match: is("/create"), targets: ["form", "main section"], fallback: "Creating a listing needs a signed-in demo account." },
  { id: "removal", title: "Remove a listing or your account", body: "Owners can remove a listing. Delete account is at the bottom of Account. Both require confirmation and wait for rentals and funds to settle. This guide never deletes anything.", href: "/account", match: is("/account"), targets: ['[data-tour="account-removal"]'], fallback: "Account removal is at the bottom of your account page. Sign in with a demo account to see it." },
  { id: "profile", title: "Your city, chosen by you", body: "Account → Your city. Your choice wins; otherwise, own listings then completed rentals suggest a city. Use my location asks only when clicked and saves a city, never coordinates. Nothing is overwritten. If loading fails, use Retry city.", href: "/account", match: is("/account"), targets: ['[data-tour="profile-location"]'], fallback: "Your city is a section of your account page. It is only shown when you are signed in with a demo account." },
  { id: "demand", title: "Demo dashboard", body: "Counts only, no search text or names. Signals are searches a signed-in account ran on purpose (Enter, Search, AI apply), with source and outcome. Create listing suggests an item only when 3 accounts asked in 30 days.", href: "/demand", match: is("/demand"), targets: ["#how-it-works", "main"], fallback: "The dashboard is at /demand. Sign in with a demo account to see the counts." },
  { id: "tests", title: "Test results and manual checklist", body: "Features start collapsed. Expand smoothly for compact rows, with a scrollbar beside the list. Select a case for details (mobile: Back to cases). Visitors cannot start tests. The manual checklist saves pass/fail, exports JSON; Reset run archives results.", href: "/about/tests?tab=manual", match: starts("/about/tests"), targets: ["[data-manual-test-checklist]", 'nav[aria-label="Test result views"]', "main"], fallback: "Test results are at /about/tests; the Manual checklist tab is next to Automated tests." },
  { id: "about", title: "About and how it was tested", body: "Architecture has a numbered flow; Performance explains decisions and trade-offs. Open automated tests. Integrations: numbered Swish flow map and roadmap. No ranking scores are shown. Message analysis is planned only.", href: "/about", match: is("/about"), targets: ["#walkthrough", "#checklist", "main"], fallback: "The About page documents how this demo is built and tested." },
];

export type TourStatus = "active" | "paused" | "done";
export type TourState = { loaded: boolean; status: TourStatus | null; step: number; inviteDismissed: boolean };

export const INITIAL_TOUR_STATE: TourState = { loaded: false, status: null, step: 0, inviteDismissed: false };
const clamp = (n: number) => Math.max(0, Math.min(TOUR_STEPS.length - 1, Math.floor(n)));

/** Parse stored JSON defensively. Anything unrecognised (or another version) is a fresh start. */
export function parseTourState(raw: string | null): TourState {
  const fresh = { ...INITIAL_TOUR_STATE, loaded: true };
  if (!raw) return fresh;
  try {
    const v = JSON.parse(raw) as Record<string, unknown>;
    if (!v || typeof v !== "object" || v.v !== TOUR_VERSION) return fresh;
    const status = v.status === "active" || v.status === "paused" || v.status === "done" ? v.status : null;
    const step = typeof v.step === "number" && Number.isFinite(v.step) ? clamp(v.step) : 0;
    return { loaded: true, status, step, inviteDismissed: v.inviteDismissed === true };
  } catch { return fresh; }
}

export function serializeTourState(s: TourState): string {
  return JSON.stringify({ v: TOUR_VERSION, status: s.status, step: s.step, inviteDismissed: s.inviteDismissed });
}

export const startTour = (s: TourState): TourState => ({ ...s, status: "active", step: s.status === "paused" ? s.step : 0 });
export const restartTour = (s: TourState): TourState => ({ ...s, status: "active", step: 0, inviteDismissed: true });
export const nextStep = (s: TourState): TourState => s.step >= TOUR_STEPS.length - 1 ? { ...s, status: "done", step: 0 } : { ...s, step: s.step + 1 };
export const backStep = (s: TourState): TourState => ({ ...s, step: clamp(s.step - 1) });
/** Jump to a step (clamped) and make the tour active. Only tour progress changes. */
export const goToStep = (s: TourState, i: number): TourState => ({ ...s, status: "active", step: clamp(i) });
/** One short sentence describing a step, for the all-steps list. */
export const stepBrief = (t: TourStep): string => { const m = /^.*?[.!?](?=\s|$)/.exec(t.body); const f = (m ? m[0] : t.body); return f.length > 110 ? `${f.slice(0, 107).trimEnd()}…` : f; };
export const pauseTour = (s: TourState): TourState => ({ ...s, status: "paused", inviteDismissed: true });
export const dismissInvite = (s: TourState): TourState => ({ ...s, inviteDismissed: true });
/** The full reset: back to what a first-time visitor has. Only tour progress, nothing else. */
export const resetTour = (): TourState => ({ ...INITIAL_TOUR_STATE, loaded: true });
/** Load stored progress for a fresh page (or another tab's change). A tour left "active" comes back paused at the
    same step, so nothing pops up unasked; the menu item resumes it. */
export function restoreTourState(raw: string | null): TourState {
  const s = parseTourState(raw);
  return s.status === "active" ? { ...s, status: "paused", inviteDismissed: true } : s;
}
/** The menu item: open the guide where it was (active/paused keep their step), or from step 1 when new or done. */
export const openTour = (s: TourState): TourState => s.status === "active" || s.status === "paused" ? { ...s, status: "active", inviteDismissed: true } : { ...s, status: "active", step: 0, inviteDismissed: true };
/** Menu item label for the current progress. */
export const tourMenuLabel = (s: TourState): string => s.status === "paused" ? `Resume test steps · ${s.step + 1}/${TOUR_STEPS.length}` : s.status === "active" ? `Test steps · ${s.step + 1}/${TOUR_STEPS.length}` : "Test steps";
