"use strict";
// Loopback mock of the shared demo API for the React-Native-Web smoke harness.
// Fixtures are validated against the real @demo/contracts zod schemas (packages/contracts/dist).
// Strict policy: any POST/PUT/PATCH/DELETE not in the allowlist is refused with 403 and recorded
// in `violations`; allowlisted mutations only touch in-memory state. No AI, payment, payout or
// account call ever leaves the machine.
const http = require("node:http");
const crypto = require("node:crypto");
const contracts = () => import("@demo/contracts");

const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const USER = { id: id(1), name: "Demo Tester", email: "tester@example.test" };
const OTHER = { id: id(2), name: "Demo Owner", email: "owner@example.test" };
const NOW = "2026-11-28T10:00:00.000Z";
const day = (n) => new Date(Date.UTC(2026, 10, 28 + n)).toISOString().slice(0, 10);

const CATEGORIES = [{ slug: "tools", name: "Tools" }, { slug: "outdoor", name: "Outdoor" }, { slug: "party", name: "Party" }];
const LISTINGS = [
  { id: id(101), title: "Cordless drill set", description: "Fictional demo drill with two batteries.", category: "tools", city: "Stockholm", dailyPriceSek: 120, listingSource: "mock", hasPhoto: false, photoCount: 0, rentalHistory: { completedRentals: 3, trustScore: 72 } },
  { id: id(102), title: "Two-person tent", description: "Fictional demo tent for a weekend hike.", category: "outdoor", city: "Göteborg", dailyPriceSek: 200, listingSource: "mock", hasPhoto: false, photoCount: 0 },
  { id: id(103), title: "Party speaker", description: "Fictional demo speaker, loud but friendly.", category: "party", city: "Malmö", dailyPriceSek: 150, listingSource: "mock", hasPhoto: false, photoCount: 0 },
  { id: id(104), title: "My own mock lamp", description: "Owned by the signed-in demo user.", category: "tools", city: "Stockholm", dailyPriceSek: 60, listingSource: "user", descriptionOrigin: "manual", owner: undefined, hasPhoto: false, photoCount: 0 },
];
const OWNER_OF = { [id(101)]: OTHER, [id(102)]: OTHER, [id(103)]: OTHER, [id(104)]: USER };

// Allowed mutations (method + path regex). Everything else is a violation.
const ALLOW = [
  ["POST", /^\/v1\/auth\/login$/], ["POST", /^\/v1\/auth\/logout$/], ["POST", /^\/v1\/auth\/register$/],
  ["POST", /^\/v1\/bookings$/],              // checkout request: simulated in memory, never reaches Swish
  ["POST", /^\/v1\/listings\/suggestions$/], // cover/description regenerate: canned MOCK draft, no AI
  ["POST", /^\/v1\/listings$/], ["PUT", /^\/v1\/listings\/[0-9a-f-]{36}\/edit$/],
  ["POST", /^\/v1\/rental-requests$/], ["POST", /^\/v1\/demand\/signals$/],
  ["POST", /^\/v1\/notifications\/[0-9a-f-]{36}\/read$/],
  ["POST", /^\/v1\/recommendation-impressions$/], ["POST", /^\/v1\/demand-signals$/],
  ["POST", /^\/v1\/search\/assist$/],      // AI search assistant: canned MOCK reply, the real model is never called
  ["POST", /^\/v1\/bookings\/[0-9a-f-]{36}\/(cancel|replace)$/],
  ["POST", /^\/v1\/bookings\/[0-9a-f-]{36}\/payment-challenge$/],    // mints an in-memory phone-page token
  ["POST", /^\/v1\/booking-payment-challenges\/(inspect|resolve)$/], // anonymous loopback simulator page only
];

function createMockApi({ port = 4898, origins = ["http://127.0.0.1:8088", "http://localhost:8088"] } = {}) {
  const state = { user: null, bookings: [], created: [], failNextBooking: false, suggestionCalls: 0, challenges: new Map(), mintDelayMs: 0, settleDelayMs: 0, failNextMint: false };
  const log = []; const violations = []; const unmocked = []; const schemaFailures = [];
  let C;

  const body = (req) => new Promise((resolve) => { const parts = []; req.on("data", (c) => parts.push(c)); req.on("end", () => { try { resolve(JSON.parse(Buffer.concat(parts).toString() || "null")); } catch { resolve(undefined); } }); });
  const check = (schema, value, label) => { const r = C[schema].safeParse(value); if (!r.success) schemaFailures.push(`${label}: ${r.error.issues[0]?.message}`); return value; };
  const listingOut = (l) => { const { owner, ...rest } = l; return check("listingSchema", { ...rest, createdAt: NOW, revision: 1 }, `listing ${l.id}`); };
  const all = () => [...LISTINGS, ...state.created];
  const catalogue = (q) => {
    const text = (q.get("q") || "").toLowerCase(); const cat = q.get("category") || "";
    const items = all().filter((l) => (!text || `${l.title} ${l.description}`.toLowerCase().includes(text)) && (!cat || l.category === cat));
    return { items: items.map(listingOut), total: items.length, nextOffset: null, cities: ["Stockholm", "Göteborg", "Malmö"], nextAvailable: {}, ranking: { source: "none", completedRentals: 0 } };
  };
  const booking = (req, status) => {
    const l = all().find((x) => x.id === req.listingId) || LISTINGS[0];
    const days = Math.max(1, (Date.parse(req.endDate) - Date.parse(req.startDate)) / 86400000 + 1);
    const total = l.dailyPriceSek * days;
    return { id: id(900 + state.bookings.length), listingId: l.id, listingTitle: l.title, startDate: req.startDate, endDate: req.endDate, renter: { id: USER.id, name: USER.name }, owner: { id: (OWNER_OF[l.id] || OTHER).id, name: (OWNER_OF[l.id] || OTHER).name }, days, dailyPriceSek: l.dailyPriceSek, totalPriceSek: total, status, paymentStatus: status === "payment_failed" ? "failed" : "paid", environment: "mss", payment: null, totalOre: total * 100, walletAppliedOre: 0, swishAmountOre: total * 100, walletReturnedOre: 0, fundingSource: "swish", ownerCredited: false, approvedAt: null, holdExpiresAt: null, createdAt: NOW };
  };

  const createBooking = (req, parentId) => {
    const bk = booking(req, "pending_approval"); bk.environment = "mss"; bk.paymentChoice = null;
    // Immutable fields the request editor needs (eligibility window, refund policy, note).
    Object.assign(bk, { holdExpiresAt: "2099-11-29T10:00:00.000Z", note: req.note, refundPreference: req.refundPreference || "original", financialPolicyVersion: "original-source-v1" });
    if (req.paymentFlow === "qr") Object.assign(bk, { status: "pending_payment", paymentStatus: "not_paid", paymentFlow: "qr" });
    else { bk.paymentFlow = "direct"; bk.paymentStatus = "paid"; if (req.useBalance) Object.assign(bk, { walletAppliedOre: req.expectedWalletAppliedOre, swishAmountOre: bk.totalOre - req.expectedWalletAppliedOre, fundingSource: req.expectedWalletAppliedOre === bk.totalOre ? "wallet" : "mixed" }); }
    if (parentId) bk.replacesBookingId = parentId;
    return bk;
  };
  async function handle(req, res) {
    const url = new URL(req.url, `http://127.0.0.1:${port}`); const p = url.pathname; const m = req.method;
    const origin = req.headers.origin;
    if (origin && origins.includes(origin)) { res.setHeader("access-control-allow-origin", origin); res.setHeader("access-control-allow-credentials", "true"); res.setHeader("vary", "origin"); }
    res.setHeader("access-control-allow-headers", "content-type, x-demo-expected-user, x-demo-expected-user-id, x-demo-api-key, accept"); res.setHeader("access-control-allow-methods", "GET,POST,PUT,PATCH,DELETE,OPTIONS");
    const send = (status, json) => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(json)); };
    const entry = { method: m, path: p + url.search, status: 0 }; log.push(entry);
    const done = (status, json) => { entry.status = status; send(status, json); };
    if (m === "OPTIONS") { entry.status = 204; res.writeHead(204); return res.end(); }
    const mutating = m !== "GET" && m !== "HEAD";
    if (mutating && !ALLOW.some(([am, re]) => am === m && re.test(p))) { violations.push(`${m} ${p}`); return done(403, { error: { code: "qa_blocked", message: "Blocked by QA harness." } }); }
    const b = mutating ? await body(req) : undefined; entry.body = b;
    const need = () => { if (!state.user) { done(401, { error: { code: "unauthorized", message: "Sign in" } }); return false; } return true; };

    if (m === "GET" && p === "/healthz") return done(200, { status: "ok", service: "api" });
    if (m === "GET" && p === "/v1/auth/session") return done(200, check("sessionResponseSchema", { user: state.user }, "session"));
    if (m === "POST" && p === "/v1/auth/login") {
      if (b?.password === "wrong-password") return done(401, { error: { code: "invalid_credentials", message: "Wrong" } });
      state.user = b?.email?.startsWith("owner") ? OTHER : USER; return done(200, check("sessionResponseSchema", { user: state.user }, "login"));
    }
    if (m === "POST" && p === "/v1/auth/logout") { state.user = null; return done(200, { user: null }); }
    if (m === "POST" && p === "/v1/auth/register") { state.user = { ...USER, name: b?.name || USER.name, email: b?.email || USER.email }; return done(201, { user: state.user }); }
    if (m === "GET" && p === "/v1/categories") return done(200, check("categoriesResponseSchema", { items: CATEGORIES }, "categories"));
    if (m === "GET" && (p === "/v1/catalogue")) return done(200, check("catalogueResponseSchema", catalogue(url.searchParams), "catalogue"));
    if (m === "GET" && p === "/v1/listings") { const c = catalogue(url.searchParams); return done(200, { items: c.items, total: c.total }); }
    let r;
    if (m === "GET" && (r = /^\/v1\/listings\/([0-9a-f-]{36})\/availability$/.exec(p))) {
      const l = all().find((x) => x.id === r[1]); if (!l) return done(404, { error: { code: "not_found", message: "No" } });
      const o = OWNER_OF[l.id] || OTHER;
      return done(200, check("availabilitySchema", { listingId: l.id, owner: { id: o.id, name: o.name }, blocked: [{ startDate: day(5), endDate: day(6) }], today: day(0), maxDate: day(180), checkoutAvailable: true, checkoutMaxTotalSek: C.BOOKING_MAX_TOTAL_SEK, dailyPriceSek: l.dailyPriceSek }, "availability"));
    }
    if (m === "GET" && (r = /^\/v1\/listings\/([0-9a-f-]{36})$/.exec(p))) { const l = all().find((x) => x.id === r[1]); return l ? done(200, listingOut(l)) : done(404, { error: { code: "not_found", message: "No" } }); }
    if (m === "GET" && (r = /^\/v1\/listings\/([0-9a-f-]{36})\/edit$/.exec(p))) { const l = all().find((x) => x.id === r[1]); return l ? done(200, listingOut(l)) : done(404, { error: { code: "not_found", message: "No" } }); }
    if (m === "GET" && /\/photos\/\d+$/.test(p)) { res.writeHead(404); entry.status = 404; return res.end(); }
    if (m === "GET" && p === "/v1/bookings") { if (!need()) return; return done(200, check("bookingsResponseSchema", { items: state.bookings }, "bookings")); }
    if (m === "POST" && p === "/v1/bookings") {
      if (!need()) return;
      const parsed = C.bookingCreateSchema.safeParse(b); if (!parsed.success) return done(400, { error: { code: "invalid_request", message: "Bad" } });
      if (state.failNextBooking) { state.failNextBooking = false; return done(502, { error: { code: "payment_unavailable", message: "Simulated MOCK failure" } }); }
      const bk = createBooking(parsed.data, null); state.bookings.push(bk);
      return done(201, check("bookingSchema", bk, "booking"));
    }
    if (m === "POST" && (r = /^\/v1\/bookings\/([0-9a-f-]{36})\/replace$/.exec(p))) {
      if (!need()) return; const parsed = C.bookingReplacementSchema.safeParse(b); if (!parsed.success) return done(400, { error: { code: "invalid_request", message: "Bad" } });
      const bk = createBooking(parsed.data.request, r[1]); state.bookings.push(bk);
      return done(201, check("bookingSchema", bk, "replacement"));
    }
    if (m === "POST" && (r = /^\/v1\/bookings\/([0-9a-f-]{36})\/payment-challenge$/.exec(p))) {
      if (!need()) return; const bk = state.bookings.find((x) => x.id === r[1]);
      if (state.mintDelayMs) await new Promise((ok) => setTimeout(ok, state.mintDelayMs));
      if (state.failNextMint) { state.failNextMint = false; return done(503, { error: { code: "unavailable", message: "MOCK mint failure" } }); }
      if (!bk || bk.paymentFlow !== "qr" || bk.status !== "pending_payment") return done(404, { error: { code: "not_found", message: "No" } });
      if (bk.paymentChoice) return done(409, { error: { code: "payment_choice_made", message: "Already chosen" } });
      for (const [t, c] of state.challenges) if (c.bookingId === bk.id) state.challenges.delete(t);
      const token = crypto.randomBytes(32).toString("hex");
      const c = { bookingId: bk.id, amountOre: bk.swishAmountOre, expiresAt: new Date(Date.now() + 600000).toISOString(), status: "waiting", scenario: null };
      state.challenges.set(token, c);
      return done(201, check("bookingPaymentChallengeMintSchema", { token, amountOre: c.amountOre, expiresAt: c.expiresAt, status: c.status, scenario: c.scenario }, "mint"));
    }
    if (m === "POST" && (r = /^\/v1\/booking-payment-challenges\/(inspect|resolve)$/.exec(p))) {
      const parsed = C[r[1] === "inspect" ? "bookingPaymentChallengeInspectSchema" : "bookingPaymentChallengeResolveSchema"].safeParse(b);
      const c = parsed.success && state.challenges.get(parsed.data.token); if (!c) return done(404, { error: { code: "not_found", message: "Unknown link" } });
      const bk = state.bookings.find((x) => x.id === c.bookingId);
      if (r[1] === "resolve" && !c.scenario) {
        c.scenario = parsed.data.scenario; c.status = "processing"; bk.paymentChoice = c.scenario; bk.paymentStatus = "pending";
        setTimeout(() => { if (c.scenario === "success") { bk.status = "pending_approval"; bk.paymentStatus = "paid"; c.status = "paid"; } else { bk.status = "payment_failed"; bk.paymentStatus = "failed"; c.status = "failed"; } }, state.settleDelayMs);
      }
      return done(200, check("bookingPaymentChallengeSchema", { amountOre: c.amountOre, expiresAt: c.expiresAt, status: c.status, scenario: c.scenario }, r[1]));
    }
    if (m === "GET" && p === "/pay") { res.writeHead(200, { "content-type": "text/html" }); entry.status = 200; return res.end(PAY_PAGE); }
    if (m === "GET" && (r = /^\/v1\/bookings\/([0-9a-f-]{36})$/.exec(p))) { if (!need()) return; const bk = state.bookings.find((x) => x.id === r[1]); return bk ? done(200, check("bookingSchema", bk, "booking get")) : done(404, { error: { code: "not_found", message: "No" } }); }
    if (m === "POST" && (r = /^\/v1\/bookings\/([0-9a-f-]{36})\/cancel$/.exec(p))) { if (!need()) return; const bk = state.bookings.find((x) => x.id === r[1]); if (!bk) return done(404, { error: { code: "not_found", message: "No" } }); bk.status = "cancelled"; return done(200, bk); }
    if (m === "POST" && p === "/v1/search/assist") return done(200, { mode: "rules", message: "MOCK assistant: showing tent results (no AI used).", filters: { q: "tent", category: "", city: "", startDate: "", endDate: "" }, missing: ["dates"], notice: "QA mock reply." });
    if (m === "POST" && p === "/v1/demand-signals") return done(200, { recorded: false });
    if (m === "POST" && p === "/v1/recommendation-impressions") return done(200, { recorded: 0 });
    if (m === "GET" && p === "/v1/notifications") { if (!need()) return; return done(200, { items: [] }); }
    if (m === "GET" && p === "/v1/wallet") { if (!need()) return; return done(200, check("walletResponseSchema", { balanceOre: state.walletOre ?? 25000, entries: [], payouts: [], payoutAvailable: false, maxPayoutOre: 100000 }, "wallet")); }
    if (m === "POST" && p === "/v1/listings/suggestions") {
      state.suggestionCalls++; // canned MOCK draft; the real endpoint calls a paid model and is never reached
      return done(200, { description: `MOCK description v${state.suggestionCalls} (no AI used).`, category: "tools", dailyPriceSek: 100 + state.suggestionCalls, source: "title" });
    }
    if (m === "POST" && p === "/v1/listings") {
      if (!need()) return; const l = { id: id(200 + state.created.length), title: String(b?.title || "Untitled"), description: String(b?.description || "MOCK"), category: String(b?.category || "tools"), city: String(b?.city || "Stockholm"), dailyPriceSek: Number(b?.dailyPriceSek) || 100, listingSource: "user", hasPhoto: false, photoCount: 0 };
      state.created.push(l); OWNER_OF[l.id] = USER; return done(201, listingOut(l));
    }
    if (m === "GET" && p === "/v1/profile-location") { if (!need()) return; return done(200, check("profileLocationSchema", { manualCity: null, deviceCity: null, city: null, source: "none", confidence: "none", evidenceCount: 0, mismatch: false, cities: ["Stockholm", "Göteborg", "Malmö"] }, "profile-location")); }
    if (m === "GET" && p === "/v1/my-listings") { if (!need()) return; const c = catalogue(url.searchParams); const mine = c.items.filter((l) => (OWNER_OF[l.id] || {}).id === state.user.id); return done(200, { ...c, items: mine, total: mine.length }); }
    if (m === "GET" && p === "/v1/rental-requests") return done(200, check("rentalRequestsResponseSchema", { items: [] }, "rental-requests"));
    if (m === "GET" && p === "/v1/demand") return done(200, { groups: [], total: 0, nextOffset: null, cities: [] });
    if (m === "GET" && p === "/v1/test-runs") return done(200, check("testRunsResponseSchema", { generatedAt: NOW, latest: null, lastFinished: null }, "test-runs"));
    if (mutating) return done(200, { ok: true });
    unmocked.push(`${m} ${p}`); return done(404, { error: { code: "not_mocked", message: "QA fixture missing" } });
  }

  let server;
  return {
    state, log, violations, unmocked, schemaFailures,
    async start() { C = await contracts(); server = http.createServer((q, s) => handle(q, s).catch((e) => { s.writeHead(500); s.end(String(e)); })); await new Promise((ok, no) => { server.once("error", no); server.listen(port, "127.0.0.1", ok); }); return `http://127.0.0.1:${port}`; },
    stop() { return new Promise((ok) => server.close(ok)); },
    reset() { state.user = null; state.bookings = []; state.created = []; state.failNextBooking = false; state.suggestionCalls = 0; state.challenges = new Map(); state.mintDelayMs = 0; state.settleDelayMs = 0; state.failNextMint = false; },
  };
}
// Loopback stand-in for the website's phone page: reads the fragment token, never a path/query.
const PAY_PAGE = `<!doctype html><meta name=viewport content="width=device-width"><title>MOCK payment simulator</title><h1>MOCK payment simulator</h1><p id=s>Loading</p>
<button id=ok>Successful test payment</button> <button id=no>Unsuccessful test payment</button><script>
const t=new URLSearchParams(location.hash.slice(1)).get("token");const s=document.getElementById("s");
const call=(path,extra)=>fetch("/v1/booking-payment-challenges/"+path,{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({token:t,...extra})}).then(r=>r.json()).then(j=>{s.textContent=j.status?(j.status+" "+(j.amountOre/100).toFixed(2)+" SEK"):"error"});
call("inspect");document.getElementById("ok").onclick=()=>call("resolve",{scenario:"success"});document.getElementById("no").onclick=()=>call("resolve",{scenario:"error"});</script>`;
module.exports = { createMockApi, USER, OTHER, LISTINGS, id };
