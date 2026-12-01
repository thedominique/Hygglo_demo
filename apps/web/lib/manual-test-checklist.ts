// Manual test checklist: typed cases and a browser-local store. Pure functions, no React, no network.
export type CaseStatus = "notrun" | "pass" | "fail";
export type ChecklistCase = { id: string; group: string; title: string; steps: string; expected: string; href: string; linkLabel: string };

const DRILL = "/listings/7b1f3a52-0c1e-4a57-9a6e-1d1c0b2a0001";
export const CHECKLIST_GROUPS = ["Search", "Gallery and cover", "Photo AI", "Listings", "Requests", "Checkout and money", "Account", "AI search", "Tour, notifications, recommendations"] as const;
const c = (id: string, group: string, title: string, steps: string, expected: string, href: string, linkLabel: string): ChecklistCase => ({ id, group, title, steps, expected, href, linkLabel });

export const MANUAL_CASES: readonly ChecklistCase[] = [
  c("search-defaults", "Search", "Fresh search has no date limit", "Open the catalogue in a fresh browser. Read What, Near and When.", "When shows Any dates and results are not date-limited. Near shows your saved city, a city from your own listing, or All cities. No location prompt appears.", "/", "Catalogue"),
  c("search-filters", "Search", "Category and occasion filters", "Open Filters. Pick a category, then an occasion chip such as Party. Use Clear filters.", "Results narrow to matching items, or an empty-results notice appears for an occasion with no matches. Clear filters restores the full list and stays cleared.", "/", "Catalogue"),
  c("search-pages", "Search", "More results load from the server", "Scroll to the end of the results and load further pages. Open a listing and go back.", "Further pages append without duplicates. Going back restores your filters, loaded results and scroll position.", "/", "Catalogue"),
  c("loading-layout", "Search", "Slow loading and failed content", "With a slow or offline connection, open the catalogue and an item. Retry after restoring the connection. Try a gallery image that cannot load.", "Placeholders reserve room and show a light sweep; reduced motion stays still. Existing results stay while more load. Data errors offer retry, and a failed image shows Photo unavailable instead of an endless skeleton. Payment status is never invented.", "/", "Catalogue"),
  c("navigation-arrival", "Search", "Smooth logo and listing navigation", "Scroll About, then use the logo. Open a listing and go Back. Repeat with reduced motion enabled.", "No full-page reload on the logo; an item-shaped placeholder eases into the item. Back restores catalogue filters and scroll. Reduced motion disables the reveal.", "/about", "About"),
  c("search-dates-empty", "Search", "Date filter and empty results", "Choose dates in When, then search for something missing such as tält in Stockholm.", "Only items available for those dates show. An empty result shows a short notice, nearby alternatives and a form to post what you need.", "/", "Catalogue"),
  c("search-own-exclusion", "Search", "Own listings are left out", "Sign in as a user who owns a listing. Search for that listing's title.", "Your own listing does not appear in results or recommendations, and its page shows no Save control.", "/login", "Sign in"),
  c("gallery-nav", "Gallery and cover", "Gallery navigation", "Open a listing with several photos. Use the arrow buttons, the dots, swipe and the keyboard.", "Each method moves between photos, the position is announced, and seed listings show only hand-picked illustrative images.", DRILL, "Drill listing"),
  c("cover-order", "Gallery and cover", "Cover photo ordering", "Create or edit a listing with 3 photos. Make the second photo the cover, then view the listing and catalogue card.", "The chosen cover is first in the gallery and is the image on the catalogue card.", "/create", "Create listing"),
  c("photo-ai-limits", "Photo AI", "Photo AI warns about limits, no automatic call", "On Create, add a cover photo. Read the AI helper text before pressing anything.", "The limits and budget are explained. Nothing is sent to AI until you press the draft button. Pressing it fills description, category and price, and every field stays editable.", "/create", "Create listing"),
  c("listing-create", "Listings", "Create a listing", "Sign in. Complete the three steps (item, description, review) with 1 to 5 photos and publish.", "The listing appears under My listings and on its own page with your details. Validation errors are shown inline.", "/create", "Create listing"),
  c("listing-edit", "Listings", "Edit a listing", "Open your listing and press Edit. Change the price and save.", "The new price shows on the listing and in My listings. Another user cannot edit it.", "/account", "Account"),
  c("listing-remove", "Listings", "Remove a listing", "With a throwaway listing, press Remove listing and confirm.", "The listing disappears from the catalogue, pending requests are declined and refunded, and Escape closes the confirmation without removing anything.", "/account", "Account"),
  c("request-one-day", "Requests", "Request a single day", "Signed out, pick a free date and press Request to rent. Sign in from the popup, then return to the listing.", "Payment methods stay hidden until login. The selected dates return for review; no request is sent automatically. As a renter, check the 1-day total before choosing payment.", DRILL, "Drill listing"),
  c("request-range", "Requests", "Request a date range", "Click a second date after the first.", "Start and End show and the total matches days times price, including totals above 1,000 SEK.", DRILL, "Drill listing"),
  c("request-repeat-private", "Requests", "Repeat request and private pending dates", "Close a successful payment receipt with Escape or Close, then pick a different free date immediately. Reload too. View the listing as another user.", "Focus returns to a usable calendar control. The existing request stays above it with View request. New dates show Request to rent, without an extra reset or payment. Pending dates are private; only confirmed bookings block other users.", DRILL, "Drill listing"),
  c("request-edit", "Requests", "Edit a pending request", "Open your funded pending request using View request. Edit dates or the note, review the fresh quote and explicitly confirm the replacement.", "The old request is withdrawn and its funding returned using its original refund choice. A linked new request needs owner approval. A failed new payment does not restore the original; unknown results offer only an exact saved retry.", "/account/requests", "My requests"),
  c("request-edit-approval", "Requests", "Approval while an edit is open", "Start editing a pending request as its renter. In another browser, approve the original as its owner. Return to the editor and resubmit.", "The edit is refused without changing or charging the confirmed booking. Your draft remains visible. If replacement is submitted first instead, the owner cannot approve the old request and must review the replacement.", "/account/requests", "My requests"),
  c("checkout-note", "Checkout and money", "Optional note to the owner", "In Choose payment, type several lines in Message to the owner, then delete them. Include <b>tags</b> in a submitted note.", "The field grows from 48 to 144 pixels, then scrolls with a subtle scrollbar, and shrinks when cleared. The note is optional, limited to 1000 characters, and shows as plain text, never markup.", DRILL, "Drill listing"),
  c("checkout-balance", "Checkout and money", "Choose payment: Swish or wallet", "After Request to rent, read Choose payment. Try with a zero balance, a small balance below the total, and a balance covering it. Check that the refund checkbox is directly above Pay, below the other fields.", "Wallet appears with positive balance. If short, review the split; Pay with wallet + Swish needs a demo number only on phones; its QR charges only the remainder. Full wallet needs no QR. Nothing is preselected; no Successful/Unsuccessful selector here. Refund defaults to the original method. A changed balance requires review, never an automatic extra charge.", DRILL, "Drill listing"),
  c("checkout-wallet-receipt", "Checkout and money", "Wallet success is not Swish", "With a wallet balance covering the total, pay with wallet. Compare the result with a Swish payment, and check both themes and reduced motion.", "Only the verified wallet-only result shows a large blue check on a neutral surface, without green Swish branding or sparkles. Swish and mixed receipts remain green. The 30-second timer, Keep open and request status are unchanged; unknown is never successful.", DRILL, "Drill listing"),
  c("checkout-qr-pay", "Checkout and money", "Swish QR to a phone page", "Choose Swish on desktop and phone. Only on a phone, type letters and digits in Demo mobile number; focus it with the keyboard open. Press Pay with Swish. Scan the QR or use Open simulator on this device.", "Desktop shows no number field. On phones it stays above the keyboard, keeps digits only and is never stored or sent. A black-and-white QR with the Swish mark opens our HTTPS demo, not the Swish app. A camera icon explains scanning; the bold total is below the code. Our BankID simulator is not real identity verification; no app or SMS is needed. Checkout stays unpaid until verified.", DRILL, "Drill listing"),
  c("checkout-qr-result", "Checkout and money", "Phone result updates the checkout", "Choose Successful payment, then Simulate verification. Repeat with Failed payment; the initial buttons sit side by side. Try expired links, reload and offline. While unpaid, click the backdrop, then Escape and Cancel and close.", "The phone keeps checking if submission is slow; only a verified result updates either screen. Failure or unknown is never paid or resubmitted. Backdrop never closes an unpaid window; Close/Escape asks. Continue keeps the request; Cancel and close waits for the server; processing or unknown stays open; a winning payment shows its receipt.", DRILL, "Drill listing"),
  c("checkout-bankid-simulator", "Checkout and money", "Web-only BankID simulator", "Choose either phone payment outcome. Press Fail verification, then Try again. Fail once more and Cancel. Choose again and press Simulate verification twice quickly. Try offline status checking.", "Something went wrong offers retry or cancel without submitting payment. Retry keeps the outcome; cancel returns to choices. Only explicit verification sends it once. No identity check or PIN. Normal status checks are automatic; Check again recovers a failed check or unknown result, never a second payment.", DRILL, "Drill listing"),
  c("checkout-tap-receipt", "Checkout and money", "Tap the green receipt", "After a verified successful payment, tap different points on the phone's green header, then outside it and while scrolling. Repeat with reduced motion enabled.", "The curved green header sits above a dark receipt. Dots begin at the tap position only, stay inside green and fade away. There are no idle particles; scrolling and outside taps do nothing. Reduced motion disables bursts. No extra payment is sent.", DRILL, "Drill listing"),
  c("checkout-failure-retry", "Checkout and money", "Failed payment and a new QR", "Choose Failed payment on the phone, then Simulate verification. On the laptop, try Payment options without paying, then repeat the failure and use Try again. Also test an unknown result.", "Both devices show Payment failed in a compact information card. Payment options creates nothing. Try again verifies the failure and current quote, then creates one fresh QR attempt; changed dates or price require review. An unknown result only checks the existing payment.", DRILL, "Drill listing"),
  c("checkout-bankid-test", "Checkout and money", "Optional BankID test step", "Needs server setup, a linked test account and a spare phone set to BankID test (CUST) with a test BankID; keep everyday BankID unchanged. Tick Verify with BankID (test), scan the QR, confirm in the app, pick a result. If unconfigured, check it is absent; leave Not run.", "Off by default; shown only when configured. The BankID app asks for the PIN, not the site. The two result buttons unlock only after the server confirms a matching identity; mismatch, cancel or expiry stays unpaid. No personal number shown. A test sign-in, not Swish signing. Never PASS if unconfigured.", DRILL, "Drill listing"),
  c("checkout-approve-overlap", "Checkout and money", "Approval and automatic overlap decline", "Two renters pay for the same free day. As the owner approve one request.", "The approved dates are confirmed, owner net earnings stay pending, and the other overlapping funded request is declined and refunded automatically.", "/account", "Account"),
  c("account-requests", "Account", "Requests and bookings", "Open Account as renter and as owner.", "Requests, bookings and statuses match what you did. The lead card shows the first needed action, and the owner sees a red dot while approvals wait.", "/account", "Account"),
  c("account-loading", "Account", "Account loading and switching", "With a slow connection, open Account, then choose another demo account while the first is still loading. Check Your city in light and dark themes and after a failed load.", "Neutral placeholders never invent balances or expose old private details. Late responses cannot replace the new account. Your city stays readable in both themes; failures show a short message and Retry city, not technical details. Reduced motion disables the fade.", "/account", "Account"),
  c("account-listings", "Account", "My listings", "Open My listings on the account page.", "Your items show with View and Edit, and See all my listings opens the full list.", "/account", "Account"),
  c("ai-sticky", "AI search", "Sticky AI search shortcut", "Scroll past the AI-search button in the catalogue.", "A shortcut appears in the navigation. It opens the same conversation and keeps messages, draft and filters.", "/", "Catalogue"),
  c("ai-rule-based", "AI search", "Rule-based AI search", "Ask the AI search for something such as a drill in Stockholm.", "Results and chosen filters appear with an explanation and no external AI call. A request it cannot match gives a clear fallback.", "/", "Catalogue"),
  c("tour-steps", "Tour, notifications, recommendations", "Test steps and results", "Open Test steps from the top-nav dropdown. Minimise, reopen, try All steps and Reset test steps. Check smooth menu/arrow motion, then expand and scroll Automated tests. Repeat with reduced motion.", "The guide is hidden by default, including saved progress on a fresh visit. The menu resumes your place; reset clears it. Test sections start collapsed, open and close smoothly, and keep the scrollbar beside the cards. Closed cases cannot receive focus. Reduced motion removes the transition.", "/about", "About"),
  c("integration-facts", "Tour, notifications, recommendations", "Integration map and production roadmap", "Open About → Booking and payments, then Integrations → Swish. Read the numbered map and source links. Check all three provider logos in both themes. Use Open automated tests in Engineering to reach the results.", "The 16 guide steps distinguish implemented test calls, simulation, different behaviour and missing features. Our HTTPS QR and web BankID simulation are not real Swish signing. The production roadmap covers fees, payouts, refunds, receipts and reconciliation. Reading starts no payment or AI call.", "/about#integrations", "Integrations"),
  c("notify-recs-favs", "Tour, notifications, recommendations", "Notifications and recommendations", "Trigger a decision as the owner, then check the renter. Open Recommended for you and look at the listing cards.", "Red dots and toasts appear and go away when handled. Recommendations never include your own items. Cards show only photo, category, title, city and price per day, with no save heart. Signed in and out, catalogue cards, listing details, related cards and profiles show no rental-history, trust or ranking score, including in tooltips.", "/", "Catalogue"),
];

export const MAX_NOTE = 1000;
export const MAX_RUNS = 50;
export const STORAGE_KEY = "demo-manual-checklist:v1";
export const STORE_VERSION = 1;

export type CaseResult = { status: CaseStatus; at: string | null; expected?: string; note?: string };
export type Run = { id: string; startedAt: string; endedAt?: string; results: Record<string, CaseResult> };
export type Store = { v: 1; current: Run; history: Run[]; droppedRuns: number };

const knownIds = new Set(MANUAL_CASES.map(x => x.id));
export const caseById = (id: string) => MANUAL_CASES.find(x => x.id === id);

export function cleanNote(value: unknown): string {
  if (typeof value !== "string") return "";
  // eslint-disable-next-line no-control-regex
  return value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "").slice(0, MAX_NOTE);
}
const iso = (v: unknown): string | null => typeof v === "string" && v.length < 40 && !Number.isNaN(Date.parse(v)) ? v : null;
export const newRun = (now: Date, seq: number): Run => ({ id: `run-${now.getTime().toString(36)}-${seq}`, startedAt: now.toISOString(), results: {} });
export const emptyStore = (now: Date = new Date()): Store => ({ v: 1, current: newRun(now, 0), history: [], droppedRuns: 0 });

function cleanRun(raw: unknown, ids: Set<string> | null): Run | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const startedAt = iso(r.startedAt);
  if (typeof r.id !== "string" || !r.id || r.id.length > 80 || !startedAt) return null;
  const results: Record<string, CaseResult> = {};
  if (r.results && typeof r.results === "object" && !Array.isArray(r.results)) {
    for (const [key, val] of Object.entries(r.results as Record<string, unknown>)) {
      if (!val || typeof val !== "object" || key.length > 80 || (ids && !ids.has(key))) continue;
      const v = val as Record<string, unknown>;
      if (v.status !== "pass" && v.status !== "fail" && v.status !== "notrun") continue;
      const out: CaseResult = { status: v.status, at: v.status === "notrun" ? null : iso(v.at) };
      if (v.status !== "notrun" && !out.at) continue;
      if (v.status === "fail") { if (typeof v.expected === "string") out.expected = v.expected.slice(0, 600); const n = cleanNote(v.note); if (n) out.note = n; }
      if (out.status !== "notrun") results[key] = out;
    }
  }
  const out: Run = { id: r.id, startedAt, results };
  const e = iso(r.endedAt); if (e) out.endedAt = e;
  return out;
}

export type HydrateResult = { store: Store; issue: "none" | "empty" | "corrupt" | "version" };
/** Parse stored text defensively. Malformed data never throws and never yields partial garbage. */
export function hydrate(raw: string | null, now: Date = new Date()): HydrateResult {
  if (raw == null) return { store: emptyStore(now), issue: "empty" };
  let parsed: unknown;
  try { parsed = JSON.parse(raw); } catch { return { store: emptyStore(now), issue: "corrupt" }; }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return { store: emptyStore(now), issue: "corrupt" };
  const p = parsed as Record<string, unknown>;
  if (p.v !== STORE_VERSION) return { store: emptyStore(now), issue: "version" };
  const current = cleanRun(p.current, knownIds);
  if (!current) return { store: emptyStore(now), issue: "corrupt" };
  const history: Run[] = [];
  if (Array.isArray(p.history)) for (const h of p.history) { const r = cleanRun(h, null); if (r && !history.some(x => x.id === r.id) && r.id !== current.id) history.push(r); }
  const extra = Math.max(0, history.length - MAX_RUNS);
  const dropped = typeof p.droppedRuns === "number" && Number.isInteger(p.droppedRuns) && p.droppedRuns >= 0 && p.droppedRuns < 1e9 ? p.droppedRuns : 0;
  return { store: { v: 1, current, history: history.slice(extra), droppedRuns: dropped + extra }, issue: "none" };
}

export function setStatus(s: Store, id: string, status: CaseStatus, now: Date = new Date()): Store {
  const k = caseById(id); if (!k) return s;
  const results = { ...s.current.results };
  if (status === "notrun") delete results[id];
  else if (status === "pass") results[id] = { status, at: now.toISOString() };
  else {
    const prev = results[id];
    results[id] = prev?.status === "fail" ? prev : { status, at: now.toISOString(), expected: k.expected };
  }
  return { ...s, current: { ...s.current, results } };
}
export function setNote(s: Store, id: string, note: string): Store {
  const r = s.current.results[id];
  if (!r || r.status !== "fail") return s;
  const n = cleanNote(note);
  const next: CaseResult = { ...r }; if (n) next.note = n; else delete next.note;
  return { ...s, current: { ...s.current, results: { ...s.current.results, [id]: next } } };
}
export const counts = (run: Run) => {
  let pass = 0, fail = 0;
  for (const k of MANUAL_CASES) { const st = run.results[k.id]?.status; if (st === "pass") pass++; else if (st === "fail") fail++; }
  return { pass, fail, notrun: MANUAL_CASES.length - pass - fail, total: MANUAL_CASES.length };
};
export const willDropOnReset = (s: Store) => s.history.length >= MAX_RUNS;
/** Archive the current run (even unfinished) and start a clean one. History is only dropped past MAX_RUNS, and then counted. */
export function resetRun(s: Store, now: Date = new Date()): Store {
  const archived: Run = { ...s.current, endedAt: now.toISOString() };
  let history = [...s.history, archived], dropped = s.droppedRuns;
  if (history.length > MAX_RUNS) { dropped += history.length - MAX_RUNS; history = history.slice(history.length - MAX_RUNS); }
  return { v: 1, current: newRun(now, s.history.length + dropped + 1), history, droppedRuns: dropped };
}

export type FailureStat = { id: string; title: string; failedRuns: number; recurring: boolean; lastAt: string; notes: string[] };
/** Failures per case across archived and current runs; recurring means at least two distinct runs. */
export function failureStats(s: Store): FailureStat[] {
  const out: FailureStat[] = [];
  for (const k of MANUAL_CASES) {
    let n = 0, last = ""; const notes: string[] = [];
    for (const run of [...s.history, s.current]) {
      const r = run.results[k.id];
      if (r?.status === "fail") { n++; if (r.at && r.at > last) last = r.at; if (r.note) notes.push(r.note); }
    }
    if (n) out.push({ id: k.id, title: k.title, failedRuns: n, recurring: n >= 2, lastAt: last, notes });
  }
  return out.sort((a, b) => b.failedRuns - a.failedRuns || a.title.localeCompare(b.title));
}

export const exportJson = (s: Store, now: Date = new Date()) => JSON.stringify({ kind: "manual-test-checklist", exportedAt: now.toISOString(), droppedRuns: s.droppedRuns, maxRuns: MAX_RUNS, current: s.current, history: s.history, recurringFailures: failureStats(s).filter(f => f.recurring) }, null, 2);

export type StorageLike = Pick<Storage, "getItem" | "setItem">;
export function load(storage: StorageLike | null, now: Date = new Date()): HydrateResult & { readable: boolean } {
  try { if (!storage) throw new Error("none"); return { ...hydrate(storage.getItem(STORAGE_KEY), now), readable: true }; }
  catch { return { store: emptyStore(now), issue: "empty", readable: false }; }
}
/** ok is true only when setItem returned without throwing. */
export function save(storage: StorageLike | null, s: Store): { ok: boolean } {
  try { if (!storage) return { ok: false }; storage.setItem(STORAGE_KEY, JSON.stringify(s)); return { ok: true }; } catch { return { ok: false }; }
}
