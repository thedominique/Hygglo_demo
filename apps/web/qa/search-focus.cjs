// Usage: BASE=http://127.0.0.1:4442 PW=<playwright-core path> CHROME=<binary> [INJECT=1] node qa/search-focus.cjs
// INJECT=1 maps the module's focus rules (lines 17-22) onto the page's hashed classes, to preview against an older build.
const { chromium } = require(process.env.PW || "playwright-core");
const fs = require("fs"), path = require("path");
const base = process.env.BASE || "http://127.0.0.1:4442";
const black = (s) => /rgb\(10, 10, 10\)|rgb\(0, 0, 0\)(?!, 0)/.test(s);
(async () => {
  const b = await chromium.launch({ executablePath: process.env.CHROME });
  const p = await b.newPage({ colorScheme: "light", viewport: { width: 1280, height: 800 } });
  await p.goto(base + "/", { waitUntil: "networkidle" });
  if (process.env.INJECT) {
    const names = await p.evaluate(() => { const m = {}; document.querySelectorAll('[class*="_query"],[class*="_cityField"],[class*="_when"],[class*="_compactTrigger"],.hd-search').forEach((e) => e.classList.forEach((c) => { const k = c.replace(/^.*?_/, ""); if (["query","cityField","when","compactTrigger","bar","compact"].includes(k)) m[k] = c; })); return m; });
    const src = fs.readFileSync(path.join(__dirname, "../components/catalogue-search.module.css"), "utf8").split("\n").slice(16, 22).join("\n");
    await p.addStyleTag({ content: src.replace(/\.(bar|compact|query|cityField|when|compactTrigger)\b/g, (m, k) => "." + (names[k] || k)) });
  }
  const st = (s) => p.evaluate((s) => { const e = document.querySelector(s), f = e.closest(".hd-search__field") || e; return { field: getComputedStyle(f).boxShadow + "|" + getComputedStyle(f).backgroundColor, el: getComputedStyle(e).boxShadow + "|" + getComputedStyle(e).outlineStyle }; }, s);
  let fail = 0;
  for (const s of ["#q", "#city", '.hd-search:not(.hd-search--compact) button[aria-label^="When"]']) {
    await p.mouse.click(2, 2); await p.click(s); await p.waitForTimeout(250);
    const r = await st(s); console.log("click", s, JSON.stringify(r));
    if (black(r.field) || black(r.el)) { fail++; console.log("FAIL black on click", s); }
  }
  await p.mouse.click(2, 2); await p.focus("body"); await p.evaluate(() => document.getElementById("q").focus());
  await p.keyboard.press("Shift+Tab"); await p.keyboard.press("Tab"); await p.waitForTimeout(250);
  const kq = await st("#q"); console.log("keyboard What", JSON.stringify(kq));
  if (black(kq.field) || black(kq.el)) { fail++; console.log("FAIL black on keyboard What"); }
  await p.keyboard.press("Tab"); await p.keyboard.press("Tab"); await p.waitForTimeout(250);
  const kw = await p.evaluate(() => { const e = document.activeElement, f = e.closest(".hd-search__field") || e; return { tag: e.tagName, label: e.getAttribute("aria-label"), shadow: getComputedStyle(f).boxShadow }; });
  console.log("keyboard When", JSON.stringify(kw));
  if (black(kw.shadow) || kw.shadow === "none") { fail++; console.log("FAIL When keyboard ring"); }
  await b.close(); console.log(fail ? "FAILED" : "PASS"); process.exit(fail ? 1 : 0);
})();
