import type { MobileRoute } from "../state/AppContext";

/** Native "Test steps" guide: pure data and state. Progress is local to this device and never touches app data. */
export const NATIVE_TEST_STEPS_KEY = "native-test-steps";
export const NATIVE_TEST_STEPS_VERSION = 1;

export interface NativeTestStep {
  id: string; title: string; body: string;
  /** Static route the "Open" button navigates to. Never carries an id. */
  open: Extract<MobileRoute, { name: "catalogue" | "create" | "account" | "demand" | "tests" | "about" | "wanted" | "requests" }>;
  /** Needs an existing listing. Without a listing route open the guide tells the user to open one themselves. */
  needsListing?: boolean;
  /** Performed by hand only; the guide never triggers it. */
  manual?: boolean;
}

export const NATIVE_TEST_STEPS: readonly NativeTestStep[] = [
  { id: "search", title: "Search the catalogue", body: "Type what you need on Rent, or use the plain-word search. Your own items are hidden. Scroll for more results.", open: { name: "catalogue" } },
  { id: "filters", title: "Filter by category, city and dates", body: "Change category, city and dates, then clear them. Results and the result count should follow. No location prompt appears.", open: { name: "catalogue" } },
  { id: "photos", title: "Listing photos", body: "Open any listing from Rent. Check the photo area keeps its space while loading, and swipe or tap through photos if there is more than one.", open: { name: "catalogue" }, needsListing: true },
  { id: "dates", title: "Pick dates to book", body: "On a listing, choose start and end dates. Check the total updates and unavailable dates are blocked. Stop before sending a request.", open: { name: "catalogue" }, needsListing: true },
  { id: "message", title: "Optional note to the owner", body: "On a listing, type a note of up to 1000 characters. It is a note, not a chat. Do not send it unless you mean to.", open: { name: "catalogue" }, needsListing: true, manual: true },
  { id: "swish", title: "Demo Swish payment", body: "Checkout is simulated: no Swish app, BankID or real money. Test it by hand on a listing; this guide never pays for you.", open: { name: "catalogue" }, needsListing: true, manual: true },
  { id: "requests", title: "Requests and owner approval", body: "Open Account, then Requests. Incoming and outgoing requests and bookings are separate. Only owner approval reserves dates.", open: { name: "requests" } },
  { id: "waiting", title: "Waiting request", body: "Nothing matched? Open Wanted to see or post a request for an item. Posting is yours to do by hand.", open: { name: "wanted" } },
  { id: "wallet", title: "Wallet: demo money only", body: "In Account, check the fictional wallet balance. Owner earnings stay pending until a rental completes.", open: { name: "account" } },
  { id: "create", title: "Create a listing", body: "Your item, then Description, then Review. Add a photo first. This guide never generates with AI or publishes.", open: { name: "create" }, manual: true },
  { id: "removal", title: "Remove a listing or account", body: "Delete controls are in My listings and at the bottom of Account. Both ask for confirmation. This guide never deletes anything.", open: { name: "account" }, manual: true },
  { id: "profile", title: "Your city", body: "In Account, set your city. Your choice wins over suggestions. Only a city is saved, never coordinates.", open: { name: "account" } },
  { id: "demand", title: "Demo dashboard", body: "Counts only, no search text or names. Sign in with a demo account to see them.", open: { name: "demand" } },
  { id: "tests", title: "Test results and manual checklist", body: "Results come from a developer's local run. Nothing here is faked, and visitors cannot start tests.", open: { name: "tests" } },
  { id: "integrations", title: "Integrations", body: "About explains the demo Swish and AI integrations and what real payments would need. Read it; nothing is triggered.", open: { name: "about" } },
  { id: "manual", title: "Manual checks", body: "Work through the manual checklist on the Test results screen and mark what you verified yourself.", open: { name: "tests" }, manual: true },
  { id: "about", title: "About and how it was tested", body: "Features, tests and how this demo was built. Sign in or out of demo accounts any time from Account.", open: { name: "about" } },
];

export type GuideStatus = "active" | "minimised" | "done";
export interface GuideState { loaded: boolean; status: GuideStatus | null; step: number }
export const INITIAL_GUIDE_STATE: GuideState = { loaded: false, status: null, step: 0 };
const last = NATIVE_TEST_STEPS.length - 1;
const clamp = (n: number) => Math.max(0, Math.min(last, Math.floor(n)));

export function parseGuideState(raw: string | null): GuideState {
  const fresh: GuideState = { ...INITIAL_GUIDE_STATE, loaded: true };
  if (!raw) return fresh;
  try {
    const v = JSON.parse(raw) as Record<string, unknown> | null;
    if (!v || typeof v !== "object" || v.v !== NATIVE_TEST_STEPS_VERSION) return fresh;
    const status = v.status === "active" || v.status === "minimised" || v.status === "done" ? v.status : null;
    const step = typeof v.step === "number" && Number.isFinite(v.step) ? clamp(v.step) : 0;
    return { loaded: true, status, step };
  } catch { return fresh; }
}
export const serializeGuideState = (s: GuideState): string => JSON.stringify({ v: NATIVE_TEST_STEPS_VERSION, status: s.status, step: s.step });

export const startGuide = (s: GuideState): GuideState => ({ ...s, status: "active", step: s.status === "minimised" ? s.step : 0 });
export const nextGuideStep = (s: GuideState): GuideState => s.step >= last ? { ...s, status: "done", step: 0 } : { ...s, status: "active", step: s.step + 1 };
export const backGuideStep = (s: GuideState): GuideState => ({ ...s, step: clamp(s.step - 1) });
export const goToGuideStep = (s: GuideState, i: number): GuideState => ({ ...s, status: "active", step: clamp(i) });
export const minimiseGuide = (s: GuideState): GuideState => ({ ...s, status: "minimised" });
export const resumeGuide = (s: GuideState): GuideState => ({ ...s, status: "active" });
/** Reset only the guide's own progress. */
export const resetGuide = (): GuideState => ({ ...INITIAL_GUIDE_STATE, loaded: true });

/** What the Open button does: a static route, or an instruction when a listing step has no listing open. */
export function stepAction(step: NativeTestStep, route: MobileRoute): { kind: "open"; route: NativeTestStep["open"] } | { kind: "here" } | { kind: "need-listing"; route: NativeTestStep["open"]; hint: string } {
  if (step.needsListing) {
    if (route.name === "listing" && route.id) return { kind: "here" };
    return { kind: "need-listing", route: { name: "catalogue" }, hint: "Open a listing from Rent first, then come back to this step." };
  }
  return { kind: "open", route: step.open };
}
