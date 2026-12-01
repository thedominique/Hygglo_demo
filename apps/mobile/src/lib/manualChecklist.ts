// Native manual checklist: cases to verify by hand in THIS app, plus pure store logic adapted from the website checklist.
// Each case opens a native screen. Nothing here runs tests or marks a result; only the user's own Pass/Fail is stored.
export type CaseStatus = "notrun" | "pass" | "fail";
export type CaseRoute = "catalogue" | "create" | "account" | "requests" | "my-listings" | "wanted" | "demand" | "about" | "tests" | "login";
export type ChecklistCase = { id: string; group: string; title: string; steps: string; expected: string; route: CaseRoute; linkLabel: string };

export const CHECKLIST_GROUPS = ["Search", "Listings", "Requests", "Checkout and money", "Account", "Wanted and demand", "About and tests"] as const;
const c = (id: string, group: string, title: string, steps: string, expected: string, route: CaseRoute, linkLabel: string): ChecklistCase => ({ id, group, title, steps, expected, route, linkLabel });

export const MANUAL_CASES: readonly ChecklistCase[] = [
  c("search-defaults", "Search", "Fresh catalogue has no date limit", "Open the catalogue after a fresh app start. Read the What, Near and When controls.", "When shows any dates and results are not date-limited. Near shows your saved city or all cities. No location permission prompt appears.", "catalogue", "Catalogue"),
  c("search-filters", "Search", "Category filters", "Pick a category, then clear the filters.", "Results narrow to the category or an empty notice appears. Clearing restores the full list.", "catalogue", "Catalogue"),
  c("search-pages", "Search", "More results and back navigation", "Scroll to the end and load more. Open a listing and go back.", "More results append without duplicates. Going back keeps your filters and results.", "catalogue", "Catalogue"),
  c("loading-layout", "Search", "Slow loading and failed content", "With a slow or offline connection open the catalogue and a listing, then restore the connection and retry.", "Loading states reserve space, errors offer Retry, and nothing shows a payment as complete while loading.", "catalogue", "Catalogue"),
  c("search-empty", "Search", "Empty results lead to Wanted", "Search for something missing, such as a tent in a small city.", "A short empty notice appears, and you can post what you need without it being posted automatically.", "catalogue", "Catalogue"),
  c("search-own-exclusion", "Search", "Own listings are left out", "Sign in as a user who owns a listing and search for its title.", "Your own listing does not appear in results or recommendations.", "login", "Sign in"),
  c("listing-photos", "Listings", "Listing photos", "Open a listing with several photos and swipe between them.", "Photos change, the position is shown, and a photo that fails to load shows an unavailable placeholder.", "catalogue", "Catalogue"),
  c("listing-create", "Listings", "Create a listing", "Sign in, complete the create steps with 1 to 5 photos and publish a throwaway listing.", "The listing appears under My listings and on its own page. Validation errors show inline.", "create", "Create listing"),
  c("photo-ai-limits", "Listings", "Photo AI only on request", "On Create add a cover photo and read the AI helper text before pressing anything.", "Nothing is sent to AI until you press the draft button. Every field stays editable and nothing publishes without your confirmation.", "create", "Create listing"),
  c("listing-edit", "Listings", "Edit and remove a listing", "Edit the price of your throwaway listing, then remove it and confirm.", "The new price shows in My listings; removal needs confirmation and the listing leaves the catalogue.", "my-listings", "My listings"),
  c("request-range", "Requests", "Request a date range", "Signed in as a renter, open a listing, choose a start and end date.", "The total equals days times price, including totals above 1,000 SEK, and signed out you see a sign-in prompt.", "catalogue", "Catalogue"),
  c("request-repeat-private", "Requests", "Repeat requests and private pending dates", "After a successful request choose a different free date. View the listing as another user.", "The existing request is shown with a way to open it, new dates can still be requested, and another user does not see your pending dates.", "requests", "Requests"),
  c("request-edit", "Requests", "Edit a pending request", "Open your funded pending request, change dates or the note and confirm the replacement after reading the new quote.", "The old request is withdrawn and refunded as chosen, the new one needs owner approval, and an unknown payment result is never shown as paid.", "requests", "Requests"),
  c("checkout-note", "Checkout and money", "Optional note to the owner", "At payment choose to type a note, including <b>tags</b>, up to the limit.", "The note is optional, limited to 1000 characters and shown only as plain text to you and the owner.", "catalogue", "Catalogue"),
  c("checkout-balance", "Checkout and money", "Wallet balance and refund preference", "With a positive balance choose Use my balance, check the refund options, then have the owner decline.", "Wallet is used only when positive, refund defaults to the original method, and the wallet part is restored on decline. Use only the simulated outcomes.", "requests", "Requests"),
  c("checkout-approve-overlap", "Checkout and money", "Approval and overlap decline", "Two renters pay for the same free day, then the owner approves one.", "The approved dates are confirmed and the overlapping funded request is declined and refunded automatically.", "requests", "Requests"),
  c("account-requests", "Account", "Requests and bookings", "Open Account and Requests as renter and as owner.", "Requests, bookings and statuses match what you did, and a confirmed reservation is never shown as paid unless it is.", "account", "Account"),
  c("account-switch", "Account", "Switching accounts", "Sign out and sign in as another demo account while a screen is loading.", "Placeholders never invent balances or show the previous account's private details, and late responses cannot replace the new account.", "account", "Account"),
  c("wanted-post", "Wanted and demand", "Post a wanted request", "Open Wanted, fill the form with valid dates and press Post request.", "Nothing is posted before you press Post. The new request appears in the list, and reloading does not post it twice.", "wanted", "Wanted"),
  c("wanted-draft", "Wanted and demand", "Wanted draft is private to the account", "Type a partial request, switch to another demo account and open Wanted.", "The other account does not see the first account's draft. Your own draft returns when you sign back in.", "wanted", "Wanted"),
  c("wanted-list", "Wanted and demand", "Browse and filter open requests", "On Wanted search the open requests by text and by city, then clear the filters.", "Each request shows its full title, details, city, dates and poster. Replying to requests is paused, so no reply or chat control appears.", "wanted", "Wanted"),
  c("demand-privacy", "Wanted and demand", "Local demand shows aggregates only", "Open Local demand and switch between your city and all cities.", "Groups show distinct demo account counts and the 3-account threshold, never other accounts' searches or private data.", "demand", "Local demand"),
  c("about-sections", "About and tests", "About is accurate and collapsible", "Open About and expand each section.", "Sections open and close, state the demo's limitations versus production, and make no claim of real payments or paid AI search.", "about", "About"),
  c("tests-report", "About and tests", "Automated test report", "Open Tests and read the Automated tab.", "It shows the server's last run with revision and timestamps, or an empty notice. Nothing is shown as passed that the server did not report.", "tests", "Tests"),
  c("tests-manual-persist", "About and tests", "Manual results persist", "Mark a case Fail with a note, close and reopen the app, then start a new run.", "Your result and note come back, a new run archives the old one, and recurring failures are counted.", "tests", "Tests"),
];

export const MAX_NOTE = 1000;
export const MAX_RUNS = 50;
export const STORAGE_KEY = "native-manual-checklist:v1";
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


/** Serialise for AsyncStorage-style string storage. */
export const serialize = (s: Store): string => JSON.stringify(s);
