// Run after `npm run build --workspace @demo/web`:
// npx tsx apps/web/test/navigation.production.ts
// Real Next production Data Cache, with a private API fixture; no DB or secrets.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { fileURLToPath } from "node:url";

const listing = { id: "1450b79c-66a4-42a7-9a7c-e31abc4be123", title: "Fixture tent", description: "Fictional tent.", category: "outdoor", city: "Stockholm", dailyPriceSek: 150 };
const second = { ...listing, id: "1450b79c-66a4-42a7-9a7c-e31abc4be124", title: "Fixture drill", description: "Fictional drill.", category: "tools", city: "Malmö", dailyPriceSek: 50 };
const counts = new Map<string, number>();
const api = createServer(async (req, res) => {
  const url = new URL(req.url!, "http://fixture");
  const key = url.pathname + url.search;
  counts.set(key, (counts.get(key) ?? 0) + 1);
  res.setHeader("Content-Type", "application/json");
  if (url.pathname === "/v1/categories") res.end(JSON.stringify({ items: [{ slug: "outdoor", name: "Outdoor" }, { slug: "tools", name: "Tools" }] }));
  else if (url.pathname.endsWith(listing.id)) res.end(JSON.stringify(listing));
  else if (counts.get(key) === 1) { res.statusCode = 503; res.end(JSON.stringify({ error: "private fixture error" })); }
  else if (counts.get(key) === 2) res.end(JSON.stringify({ invalid: true }));
  else {
    await new Promise((resolve) => setTimeout(resolve, 1200));
    res.end(JSON.stringify({ items: [{ ...listing, privateField: "never serialize this" }, second], total: 2 }));
  }
});
api.listen(0, "127.0.0.1");
await once(api, "listening");
const address = api.address();
assert.ok(address && typeof address !== "string");
const web = spawn(process.execPath, [fileURLToPath(new URL("../../../node_modules/next/dist/bin/next", import.meta.url)), "start", "--hostname", "127.0.0.1", "--port", "0"], {
  cwd: fileURLToPath(new URL("..", import.meta.url)),
  env: { ...process.env, API_BASE_URL: `http://127.0.0.1:${address.port}`, NEXT_TELEMETRY_DISABLED: "1" },
  stdio: ["ignore", "pipe", "pipe"],
});
let logs = "";
try {
  const origin = await new Promise<string>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Next startup timed out: ${logs}`)), 20_000);
    web.on("exit", (code) => { clearTimeout(timer); reject(new Error(`Next exited ${code}: ${logs}`)); });
    web.stderr.on("data", (data) => { logs += data; });
    web.stdout.on("data", (data) => {
      logs += data;
      if (logs.includes("Ready in")) {
        const match = logs.match(/http:\/\/127\.0\.0\.1:(\d+)/);
        if (match) { clearTimeout(timer); resolve(match[0]); }
      }
    });
  });
  async function html(path: string) {
    const response = await fetch(origin + path);
    assert.equal(response.status, 200);
    return response.text();
  }
  // Failures happen before a successful public catalogue enters the cache.
  assert.match(await html("/"), /couldn’t load the demo listings/);
  assert.match(await html("/"), /couldn’t load the demo listings/);
  assert.equal(counts.get("/v1/listings"), 2, "HTTP and schema failures must not be cached");
  const start = performance.now();
  const response = await fetch(origin + "/?q=tent");
  const reader = response.body!.getReader();
  let streamed = "";
  while (!streamed.includes("Loading the catalogue")) {
    const chunk = await reader.read();
    assert.ok(!chunk.done, "response ended without the loading boundary");
    streamed += new TextDecoder().decode(chunk.value);
  }
  const firstMs = performance.now() - start;
  assert.ok(firstMs < 1000, `loading shell was delayed ${firstMs}ms`);
  while (true) { const chunk = await reader.read(); if (chunk.done) break; streamed += new TextDecoder().decode(chunk.value); }
  assert.match(streamed, /<h3[^>]*><a[^>]*>Fixture tent<\/a><\/h3>/);
  assert.doesNotMatch(streamed, /<h3[^>]*><a[^>]*>Fixture drill<\/a><\/h3>/);
  const home = await html("/");
  assert.match(home, /<h1 id="catalogue-heading">Catalogue<\/h1>/);
  assert.doesNotMatch(home, /Borrow more|Catalogue summary|About this demo|privateField|never serialize this|private fixture error/);
  const form = home.match(/<form[^>]*>/)?.[0] ?? "";
  assert.match(form, /action="\/"/);
  assert.match(form, /method="get"/);
  assert.match(form, /role="search"/);
  assert.match(home, /<a[^>]*href="\/listings\//);
  const cssBytes = [...home.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)].reduce((sum, match) => sum + Buffer.byteLength(match[1]!), 0);
  assert.ok(cssBytes < 50_000, `CSS budget: ${cssBytes}`);
  await html("/");
  const city = await html("/?city=Malm%C3%B6");
  assert.match(city, /<h3[^>]*><a[^>]*>Fixture drill<\/a><\/h3>/);
  assert.doesNotMatch(city, /<h3[^>]*><a[^>]*>Fixture tent<\/a><\/h3>/);
  const category = await html("/?category=outdoor");
  assert.match(category, /<h3[^>]*><a[^>]*>Fixture tent<\/a><\/h3>/);
  assert.doesNotMatch(category, /<h3[^>]*><a[^>]*>Fixture drill<\/a><\/h3>/);
  const sorted = await html("/?sort=price-asc");
  assert.ok(sorted.indexOf(">Fixture drill</a>") < sorted.indexOf(">Fixture tent</a>"));
  assert.match(await html("/?q=empty"), /No items found this time/);
  assert.match(await html("/?q=empty"), /No items found this time/);
  assert.match(await html("/?q=one&q=two"), /Those filters could not be read/);
  assert.equal(counts.get("/v1/listings"), 3, "all searches reuse the same validated public cache, including empty filtered results");
  assert.equal(counts.get("/v1/categories"), 1);
  assert.deepEqual([...counts.keys()].filter((key) => key.startsWith("/v1/listings?")), [], "local filtering must not create per-query upstream calls");
  const detail = await html(`/listings/${listing.id}`); await html(`/listings/${listing.id}`);
  assert.match(detail, /aria-label="Listing owner"/, "description must render the owner/favourite section");
  assert.doesNotMatch(detail, /Message the owner|Contact owner/, "messaging is paused: the owner section has no chat entry");
  assert.equal(counts.get(`/v1/listings/${listing.id}`), 1, "metadata/page share one fetch and subsequent requests hit the cache");
  assert.equal([...counts.keys()].some((key) => key.endsWith("/availability")), false, "ordinary public browse does not request availability");
  console.log(`PASS production cache: one public catalogue, SSR text/city/category/price/empty filters, uncached failures, stripped private fields, metadata dedup; CSS ${cssBytes} bytes; loading shell ${Math.round(firstMs)}ms before 1200ms API response.`);
} finally {
  web.kill("SIGTERM");
  await once(web, "exit");
  api.close();
  api.closeAllConnections();
}
