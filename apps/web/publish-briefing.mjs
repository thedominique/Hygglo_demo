// Keep the public document synchronized with the single, sourced briefing.
import { readFile, writeFile } from "node:fs/promises";
const source = new URL("../../docs/marketplace-wallet-briefing.html", import.meta.url);
const target = new URL("./public/wallet-briefing.html", import.meta.url);
const html = await readFile(source, "utf8");
if (!html.includes('id="tldr"') || !html.includes('id="sources"') || !html.includes('href="/th.css"')) {
  throw new Error("Wallet briefing must include its summary, sources and stylesheet.");
}
await writeFile(target, html);
console.log("Published wallet-briefing.html from docs/marketplace-wallet-briefing.html");
