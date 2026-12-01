import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const page = readFileSync(new URL("../app/about/page.tsx", import.meta.url), "utf8");
const section = (id: string) => {
  const start = page.indexOf(`<section id="${id}"`);
  assert.ok(start >= 0, id);
  return page.slice(start, page.indexOf("</section>", start));
};

test("About keeps the exact intro and the requested information architecture", () => {
  assert.match(page, /A demo made by Dominique, inspired by Hygglo&rsquo;s product, showcasing the features of a fictional rental marketplace\./);
  const order = ["overview", "walkthrough", "features", "money", "recommendations", "ai", "architecture", "performance", "security", "test-suite", "integrations", "integration-swish", "integration-openai", "integration-bankid"];
  const positions = order.map((id) => page.indexOf(`<section id="${id}"`));
  assert.ok(positions.every((p) => p > 0), "every section exists");
  assert.deepEqual([...positions].sort((a, b) => a - b), positions, "sections appear in order");
  for (const label of ['"Start"', '"Overview"', '"How to test"', '"Product"', '"Features"', '"Booking and payments"', '"Recommendations"', '"Create listing flow"', '"Engineering"', '"Architecture"', '"Performance"', '"Security"', '"Automated tests & QA"']) assert.ok(page.includes(label), label);
  for (const id of ["contents", "checklist", "local-demand", "hypotheses", "wallet", "readiness", "future-message-analysis"]) assert.match(page, new RegExp(`id="${id}"`), id);
});

test("each section leads with a short plain intro and keeps depth in titled details", () => {
  const intros = [...page.matchAll(/<p className=\{styles\.intro\}>([\s\S]*?)<\/p>/g)].map((m) => m[1].replace(/<[^>]+>|\{[^}]*\}/g, ""));
  assert.ok(intros.length >= 14, `intro count ${intros.length}`);
  for (const t of intros) assert.ok(t.split(/\s+/).length <= 40, `intro too long: ${t}`);
  const summaries = [...page.matchAll(/<summary>([^<]+)/g)].map((m) => m[1].trim());
  assert.ok(summaries.length >= 20 && summaries.every((s) => s.length > 3), "details have clear titles");
  assert.equal((page.match(/<details[^>]*\sopen/g) ?? []).length, 0, "technical details start collapsed");
});

test("status vocabulary is explicit and honest", () => {
  for (const k of ["working", "simulated", "planned", "off"]) assert.match(page, new RegExp(`<Status kind="${k}"`));
  assert.match(section("overview"), /no real money moves/);
  assert.doesNotMatch(page, /In this release/);
  assert.match(section("ai"), /cover photo and title/);
  assert.match(section("ai"), /fixed rules, not OpenAI/);
  assert.match(section("features"), /no save hearts and no visible rental-history, trust or ranking scores/);
});

test("overview status legend lists each category as scannable nested bullets", () => {
  const overview = section("overview");
  const legend = overview.slice(overview.indexOf("<ul className={styles.legend}"), overview.indexOf("<details"));
  const groups = legend.split(/<li>\s*<Status kind="/).slice(1);
  assert.deepEqual(groups.map((g) => g.slice(0, g.indexOf('"'))), ["working", "simulated", "planned"]);
  const items = groups.map((g) => [...g.matchAll(/<li>([^<]+)<\/li>/g)].map((m) => m[1]));
  assert.deepEqual(items, [
    ["Catalogue", "Rule-based search", "Demo accounts", "Listings", "Photo suggestions"],
    ["Swish test payments", "The demo wallet", "Refunds", "The web BankID simulator"],
    ["Production payments", "Production BankID", "Message analysis"],
  ]);
  for (const g of groups) {
    assert.match(g, /<span className=\{styles\.legendLead\}>[^<]+<\/span>\s*<ul className=\{styles\.legendItems\}>/);
  }
  assert.doesNotMatch(groups[0], /BankID/, "BankID is never listed as working");
});

test("BankID is a two-path comparison with setup details collapsed", () => {
  const b = section("integration-bankid");
  assert.match(b, /data-bankid-path="simulator"/);
  assert.match(b, /data-bankid-path="genuine"/);
  assert.match(b, /Calls no BankID API and verifies no identity/);
  assert.match(b, /Asks for no PIN or personal number/);
  assert.match(b, /payment result always comes from the MSS status/);
  assert.match(b, /<Status kind="off" \/>/);
  assert.match(b, /Not verified end to end yet/);
  const visible = b.slice(0, b.indexOf("<details"));
  assert.ok(visible.replace(/<[^>]+>/g, " ").split(/\s+/).filter(Boolean).length < 220, "upfront BankID copy stays short");
});

test("booking facts match the code and the tests CTA stays prominent", () => {
  const m = section("money");
  for (const re of [/20%/, /150 SEK gives 120 SEK net and 30 SEK commission/, /renter booking fee \(waived\)/, /1&ndash;30 days/, /Mixed payment example/, /QR charges only the remaining Swish amount/]) assert.match(m, re);
  const t = section("test-suite");
  assert.ok(t.indexOf("data-about-tests-cta") < t.indexOf("<details"), "CTA comes before details");
  assert.match(t, /Open automated tests/);
  assert.doesNotMatch(page, /\b\d{2,3}% (faster|uptime|conversion)|ms p\d\d/i);
});

test("checkout guide explains login, phone-only fields and failure recovery without claiming real identity", () => {
  const guide = section("walkthrough");
  for (const fact of [/Guests see a sign-in prompt first/, /restores the selected dates/, /no payment starts automatically/, /Only phone browsers/, /desktop needs no number/, /above the keyboard/, /Fail verification/, /Something went wrong/, /Check again/, /never creates another/]) assert.match(guide, fact);
  assert.match(section("features"), /Hidden by default/);
  assert.match(section("features"), /top-nav dropdown/);
  const bankid = section("integration-bankid");
  for (const fact of [/Try again/, /Cancel/, /no payment/, /not an official BankID simulator/]) assert.match(bankid, fact);
});
