// Static About copy. Statements describe this repository's actual behaviour (see AGENTS.md); no provider claims beyond it.
export type Provider = "swish" | "openai";
export type AboutLink = { label: string; url: string };
export type AboutSection = { id: string; title: string; paragraphs: string[]; provider?: Provider; links?: AboutLink[] };

const SWISH_LINKS: AboutLink[] = [
  { label: "Swish developer documentation (official)", url: "https://developer.swish.nu/" },
  { label: "Swish: create a payment request (official)", url: "https://developer.swish.nu/documentation/guides/create-a-payment-request" },
  { label: "Swish: refund a payment (official)", url: "https://developer.swish.nu/documentation/guides/refund-a-payment" },
];
const OPENAI_LINKS: AboutLink[] = [
  { label: "OpenAI image input guide (official)", url: "https://platform.openai.com/docs/guides/images-vision" },
  { label: "OpenAI data controls (official)", url: "https://platform.openai.com/docs/guides/your-data" },
  { label: "OpenAI brand guidelines (official)", url: "https://openai.com/brand/" },
];

export const ABOUT_SECTIONS: readonly AboutSection[] = [
  { id: "what", title: "What this is", paragraphs: [
    "An independent interview/demo rental marketplace. It is not affiliated with Hygglo, and all listings, people, prices and balances are fictional demo content.",
    "The native app and the website use the same demo API and the same demo rules. The app is not claimed to be verified on a physical device yet.",
  ] },
  { id: "demo", title: "What works in the demo", paragraphs: [
    "Browsing the catalogue is public. Fictional demo accounts can create demo bookings, listings and wanted requests, stored in the demo database.",
    "Shared test accounts must not receive personal information. Favourites and chat entry points are retired; replying to wanted requests is paused.",
    "A confirmed reservation is never treated as paid.",
  ] },
  { id: "payments", title: "Payments and Swish", provider: "swish", links: SWISH_LINKS, paragraphs: [
    "Current demo: the API creates payment requests only against the official Merchant Swish Simulator, from a fixed fictional payer to the demo merchant alias. There is no Swish app, BankID, production endpoint or real money.",
    "A callback is only a notification. The final status is read back from Swish by the server, and an unknown outcome stays unknown and is never blindly resent.",
    "Commission: the whole payment goes to the demo merchant alias. The 20% owner service fee and the owner's net amount are entries in the demo database, credited once after the owner presses Complete demo rental. The renter booking fee is waived.",
    "Refunds and balance: refunds are local only, never a provider call. The Swish part is recorded as a simulated refund to the original source, or credited to the demo wallet if the renter opted in; wallet balance used is restored on decline. Cancelling or refunding a confirmed paid booking is not supported.",
    "This is not escrow and not a real payment. A booking or wallet reservation is not a card authorisation.",
    "Production plan (not built): a written agreement with a bank or licensed payment provider on who holds and releases money; a production Swish Handel agreement with its own certificates kept server-only and separate from the simulator; payments counted as paid only after a server-verified status with matching amount, currency and payee; owner payouts under a separate Swish agreement with eligibility checks; refunds through the Swish Refund API against the original payment; bank reconciliation and receipts that separate rental, commission, any VAT and refunds.",
  ] },
  { id: "limits", title: "Limitations versus production", paragraphs: [
    "No real money, identity checks, KYC, or payment-provider contract. Shared demo accounts mean a count is accounts, not people.",
    "The native app is built to cover the catalogue, listing photos and photo AI, sign-in and demo accounts, creating and editing listings, bookings and request replacement, the wallet, Wanted, About and Tests, and it has not been device-verified yet. Report any gap on the Tests checklist.",
    "Only the standalone Swish lab is a website page; the rest of the Swish-backed demo checkout is in the app. Sessions use the platform cookie store.",
    "A production marketplace would additionally need regulated payment handling, moderation, support, legal terms and monitoring that this demo does not provide.",
  ] },
  { id: "demand", title: "Local demand and privacy", paragraphs: [
    "Demand uses fixed keyword rules (rules-v1), no AI. Only searches a signed-in account ran on purpose count, one per account, request and city per day, over 30 days.",
    "A suggestion needs at least 3 distinct demo accounts. The app shows aggregates and your own profile city, never other accounts' searches or private data.",
  ] },
  { id: "ai", title: "AI search and OpenAI", provider: "openai", links: OPENAI_LINKS, paragraphs: [
    "AI search answers from fixed rules in this deployment and makes no OpenAI call. Wanted requests record whether you came from a traditional or AI search only as a client-reported label, not proof of a model call.",
    "OpenAI is used for one feature, in both the app and the website: photo suggestions in Create listing. Nothing is sent until you explicitly press the generate button. Then the API sends only your title and the cover photo (resized to 512 px, output capped at 450 tokens) to gpt-4o-mini and gets back a draft description, category and price. Other photos are not sent. Every field stays editable and nothing is published until you confirm.",
    "Default limits are 50 attempts in total, 20 per UTC day and 5 per account per UTC day; failed attempts count. Identical requests reuse a cached answer, and at a limit, or if OpenAI is unavailable, title-based suggestions are used. Limits count attempts, not money.",
    "Production would need quality and safety evaluation, a retention and privacy policy for what is sent, and per-project spend controls; none of that is built.",
  ] },
  { id: "tests", title: "Tests and Test steps", paragraphs: [
    "Tests shows the latest automated run the server received from the developer machine, grouped by feature. Nothing is run from the app, and nothing is shown as passed unless the server reported it.",
    "It also has a manual checklist for this app's own screens; Pass/Fail notes stay on this device and can be shared as JSON.",
    "The guided Test steps tour is opened from the header (Test steps, or Resume when you have progress). Progress is stored locally on the device and the guide never performs actions for you.",
  ] },
  { id: "stack", title: "Integrations and stack", paragraphs: [
    "Integrations: the Merchant Swish Simulator for demo payments and payouts, and OpenAI for listing photo suggestions. Provider marks belong to their owners; no affiliation, partnership or endorsement is implied.",
    "Expo and React Native app, Next.js website, Express API with PostgreSQL, shared Zod contracts, hosted on Fly.io. No secrets are bundled in the app.",
  ] },
];
/** Only these fixed HTTPS origins may be opened from About. */
export const ABOUT_LINKS: readonly AboutLink[] = [
  { label: "Open the demo website", url: "https://dominique-hygglo-demo.fly.dev/about" },
  ...SWISH_LINKS, ...OPENAI_LINKS,
];
export const isAllowedAboutUrl = (url: string) => ABOUT_LINKS.some(l => l.url === url);
