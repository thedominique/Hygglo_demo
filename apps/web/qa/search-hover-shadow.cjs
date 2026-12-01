// Search-bar hover/focus QA. Run from apps/web:
//   PW=<playwright-core> CHROME=<binary> node qa/search-hover-shadow.cjs            (static harness from the repo CSS)
//   QA_BASE=http://127.0.0.1:4442 PW=... CHROME=... node qa/search-hover-shadow.cjs  (running app, GET + pointer/keyboard only)
// Optional QA_SHOTS=<dir> writes screenshots. Exits 1 on any failed assertion.
const { chromium } = require(process.env.PW || "playwright-core");
const fs = require("fs");
const R = (f) => fs.readFileSync(process.cwd() + "/" + f, "utf8");
const base = process.env.QA_BASE, shots = process.env.QA_SHOTS;
if (shots) fs.mkdirSync(shots, { recursive: true });
const css = () => R("app/design-system/tokens.css") + R("app/design-system/components.css") + R("app/globals.css").replace(/@import[^;]*;/g, "").replace(/^\.bar \{.*$/m, "") + R("components/catalogue-search.module.css");
const html = () => `<html data-theme="light"><style>${css()}</style><body style="padding:20px;background:var(--bg)"><form class="panel" onsubmit="return false"><div class="hd-search bar">
<label class="hd-search__field query" for="q"><span class="hd-search__label">What</span><span class="hd-search__value"><input id="q" type="search" placeholder="What do you want to rent?"></span></label>
<div class="field hd-search__field cityField"><label for="city">Near</label><div class="selectWrap"><select id="city"><option>Anywhere</option><option>Stockholm</option></select><svg viewBox="0 0 20 20"><path d="M5 8l5 5 5-5" stroke="currentColor" fill="none"/></svg></div></div>
<button type="button" class="hd-search__field when" aria-expanded="false" aria-label="When: Any dates" onclick="this.setAttribute('aria-expanded',this.getAttribute('aria-expanded')==='true'?'false':'true')"><span class="hd-search__label">When</span><span class="hd-search__value"><span>Any dates</span></span></button>
<button class="hd-btn hd-btn--primary go" type="submit">Search</button></div>
<div class="hd-search hd-search--compact compact"><button type="button" class="hd-search__field compactTrigger" aria-label="Open search" aria-expanded="false" onclick="this.setAttribute('aria-expanded',this.getAttribute('aria-expanded')==='true'?'false':'true')"><span class="hd-search__value">Search</span></button><button class="hd-btn hd-btn--primary hd-btn--icon go" type="button">Go</button></div></form></body></html>`;
let fails = 0;
const ok = (c, m) => { console.log((c ? "ok   " : "FAIL ") + m); if (!c) fails++; };
const notGrey = (bg, surface) => bg === surface || /^rgba\(0, 0, 0, 0\)$/.test(bg); // compact trigger is transparent over the white bar
const dark = (s) => /rgb\(\s*(10, 10, 10|0, 0, 0)\s*\)(?!, 0)/.test(s) || /rgba\((10, 10, 10|0, 0, 0), (0\.[89]|1)\)/.test(s);
(async () => {
  const b = await chromium.launch({ executablePath: process.env.CHROME });
  for (const reduced of [false, true]) for (const w of [1280, 390]) {
    const tag = `${w}${reduced ? "-reduced" : ""}`;
    const p = await b.newPage({ colorScheme: "light", reducedMotion: reduced ? "reduce" : "no-preference", viewport: { width: w, height: 800 } });
    if (base) await p.goto(base + "/", { waitUntil: "networkidle" }); else await p.setContent(html());
    const surface = await p.evaluate(() => { const d = document.createElement("div"); d.style.background = "var(--surface)"; document.body.appendChild(d); const c = getComputedStyle(d).backgroundColor; d.remove(); return c; });
    const read = (s) => p.evaluate((s) => { const e = document.querySelector(s), f = e.closest(".hd-search__field") || e, c = getComputedStyle(f), i = getComputedStyle(e); return { bg: c.backgroundColor, shadow: c.boxShadow, outline: c.outlineStyle + " " + c.outlineColor, inner: i.boxShadow, border: ["Top", "Right", "Bottom", "Left"].map((x) => i["border" + x + "Width"] + i["border" + x + "Style"] + i["border" + x + "Color"]).join(" "), fborder: ["Bottom"].map((x) => c["border" + x + "Width"] + c["border" + x + "Style"]).join(" ") }; }, s);
    const wait = () => p.waitForTimeout(reduced ? 60 : 320);
    const fields = w > 600 ? ["#q", "#city", 'button[aria-label^="When"]'] : ['button[aria-label="Open search"]'];
    await p.mouse.move(2, 2); await wait();
    for (const s of fields) {
      await p.mouse.move(2, 2); await wait(); const rest = await read(s);
      await p.hover(s); await wait(); const h = await read(s);
      ok(notGrey(h.bg, surface), `${tag} ${s} hover bg is surface/transparent, not grey (${h.bg})`);
      ok(h.shadow !== "none" && !/^rgba\(0, 0, 0, 0\) 0px 0px 0px 0px/.test(h.shadow), `${tag} ${s} hover has shadow`);
      ok(!dark(h.inner) && !dark(h.shadow.split(", ").filter((x) => /0px 0px 0px [24]px/.test(x)).join()), `${tag} ${s} hover no dark ring`);
      ok(/^0px|none/.test(h.fborder), `${tag} ${s} no field border`);
      if (shots) await p.screenshot({ path: `${shots}/hover-${tag}-${s.replace(/\W+/g, "")}.png` });
      await p.mouse.move(2, 2); await wait();
      const back = await read(s); ok(back.shadow === rest.shadow || /rgba\(0, 0, 0, 0\)/.test(back.shadow) || back.shadow === "none", `${tag} ${s} shadow leaves after pointer leaves`);
      await p.click(s); await wait();
      const c = await read(s); ok(notGrey(c.bg, surface) && !dark(c.inner) && !dark(c.shadow.split(", ").filter((x) => /0px 0px 0px [24]px/.test(x)).join()), `${tag} ${s} click: surface bg, no dark ring`);
      if (s.startsWith("button")) {
        const expanded = await p.getAttribute(s, "aria-expanded");
        await p.mouse.move(2, 2); await wait(); const away = await read(s);
        ok(expanded === "true" ? away.shadow !== "none" && !/^rgba\(0, 0, 0, 0\)/.test(away.shadow) : true, `${tag} ${s} aria-expanded=${expanded}: shadow stays after pointer leaves`);
        ok(expanded === "true", `${tag} ${s} click sets aria-expanded=true`);
        await p.click(s); await wait();
        if (await p.getAttribute(s, "aria-expanded") === "true") await p.keyboard.press("Escape");
        await p.mouse.move(2, 2); await wait();
      }
      if (shots) await p.screenshot({ path: `${shots}/click-${tag}-${s.replace(/\W+/g, "")}.png` });
    }
    if (w > 600) {
      await p.click("#q"); await p.fill("#q", "x".repeat(100)); await wait();
      ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${tag} long query: no horizontal overflow`);
      ok(await p.evaluate(() => { const b = document.querySelector("#q").closest(".hd-search"); return b.scrollWidth <= b.clientWidth + 1; }), `${tag} long query: bar does not overflow`);
      await p.fill("#q", "");
      await p.focus("#q"); await p.keyboard.press("Tab"); await wait();
      const n = await read("#city"); ok(!dark(n.inner) && !dark(n.shadow.split(", ").filter((x) => /0px 0px 0px [24]px/.test(x)).join()) && !dark(n.outline), `${tag} Near keyboard focus: no dark ring (${n.outline})`);
      await p.keyboard.press("Tab"); await wait();
      const kw = await p.evaluate(() => { const e = document.activeElement, c = getComputedStyle(e); return { label: e.getAttribute("aria-label"), outline: c.outlineStyle + " " + c.outlineWidth + " " + c.outlineColor }; });
      ok(/^When/.test(kw.label || "") && /^solid 2px/.test(kw.outline) && !dark(kw.outline), `${tag} When keyboard focus: grey 2px outline (${kw.outline})`);
      if (shots) await p.screenshot({ path: `${shots}/keyboard-${tag}.png` });
    } else {
      ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${tag} no horizontal overflow`);
    }
    await p.close();
  }
  await b.close();
  console.log(fails ? `FAILED (${fails})` : "PASS"); process.exit(fails ? 1 : 0);
})();
