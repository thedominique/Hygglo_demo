import { Router, json, type ErrorRequestHandler, type RequestHandler } from "express";
import type pg from "pg";
import { PROFILE_CITY_CENTRES, profileCitySchema, profileLocationUpdateSchema, type ProfileCity, type ProfileLocation } from "@demo/contracts";
import { activeSession } from "./auth.ts";
import { completedRentalSql } from "./rentalHistory.ts";

export type CityEvidence = { city: string; count: number };
const canonicalCity = (city: string, choices: readonly string[] = PROFILE_CITY_CENTRES): ProfileCity | null => {
  const parsed = profileCitySchema.safeParse(city);
  if (!parsed.success) return null;
  return choices.find(candidate => candidate.toLocaleLowerCase("sv") === parsed.data.toLocaleLowerCase("sv")) ?? parsed.data;
};
function grouped(evidence: CityEvidence[]): { city: ProfileCity; count: number }[] {
  const counts = new Map<string, { city: ProfileCity; count: number }>();
  for (const row of evidence) {
    const city = canonicalCity(row.city);
    if (!city || !Number.isSafeInteger(Number(row.count)) || Number(row.count) <= 0) continue;
    const key = city.toLocaleLowerCase("sv"), prior = counts.get(key);
    counts.set(key, { city: prior && prior.city.localeCompare(city, "sv") < 0 ? prior.city : city, count: (prior?.count ?? 0) + Number(row.count) });
  }
  return [...counts.values()].sort((a, b) => b.count - a.count || a.city.localeCompare(b.city, "sv"));
}

/** Strict priority, never a weighted vote against an explicit preference. */
export function resolveProfileLocation(manualCity: ProfileCity | null, deviceCity: ProfileCity | null, listings: CityEvidence[], rentals: CityEvidence[], supportedCities: string[] = []): ProfileLocation {
  const owned = grouped(listings), rented = grouped(rentals);
  const evidence = owned.length ? owned : rented;
  const cities = [...new Set([...PROFILE_CITY_CENTRES, ...supportedCities, ...owned.map(row => row.city), ...rented.map(row => row.city), ...(manualCity ? [manualCity] : []), ...(deviceCity ? [deviceCity] : [])])].filter(city => profileCitySchema.safeParse(city).success).sort((a, b) => a.localeCompare(b, "sv"));
  const total = evidence.reduce((sum, row) => sum + row.count, 0);
  if (manualCity) return { manualCity, deviceCity, city: manualCity, source: "manual", confidence: "explicit", evidenceCount: total, mismatch: Boolean(deviceCity && deviceCity !== manualCity), cities };
  if (deviceCity) return { manualCity, deviceCity, city: deviceCity, source: "device", confidence: "high", evidenceCount: total, mismatch: false, cities };
  if (!evidence[0]) return { manualCity, deviceCity, city: null, source: "none", confidence: "none", evidenceCount: 0, mismatch: false, cities };
  return { manualCity, deviceCity, city: evidence[0].city, source: owned.length ? "listings" : "rentals", confidence: evidence.length > 1 ? "low" : owned.length && total > 1 ? "high" : "medium", evidenceCount: total, mismatch: false, cities };
}

class LocationError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string, message: string) { super(message); this.status = status; this.code = code; }
}
export function createProfileLocationRouter({ pool, corsOrigins = [] }: { pool: pg.Pool; corsOrigins?: string[] }): Router {
  const router = Router();
  const wrap = (fn: RequestHandler): RequestHandler => (req, res, next) => { Promise.resolve(fn(req, res, next)).catch(next); };
  router.use("/profile-location", (req, res, next) => {
    res.setHeader("Cache-Control", "private, no-store");
    res.setHeader("Vary", "Cookie, X-Demo-Expected-User");
    if (!["GET", "PUT"].includes(req.method)) return res.status(405).json({ error: { code: "method_not_allowed", message: "Use GET or PUT." } });
    if (req.method === "PUT" && req.headers.origin && !corsOrigins.includes(req.headers.origin)) return res.status(403).json({ error: { code: "origin_forbidden", message: "Request origin is not allowed." } });
    next();
  });
  router.use("/profile-location", json({ limit: "1kb", strict: true }));
  const handle: RequestHandler = wrap(async (req, res) => {
    if (Object.keys(req.query).length) throw new LocationError(400, "invalid_query", "This request takes no query parameters.");
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SET LOCAL statement_timeout='3000ms'");
      // User lock only: account deletion takes this lock after listing locks. No
      // listing/booking locks here, so the deletion lock order cannot cycle.
      const user = await activeSession(client, req.headers.cookie, true);
      if (!user) throw new LocationError(401, "unauthorized", "Sign in to manage your city.");
      const expected = req.headers["x-demo-expected-user"];
      if (typeof expected !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(expected)) throw new LocationError(400, "invalid_expected_user", "Confirm the current account.");
      if (expected.toLowerCase() !== user.id.toLowerCase()) throw new LocationError(409, "account_changed", "The signed-in account changed. Reload before continuing.");
      const saved = (await client.query<{ manual_city: ProfileCity | null; device_city: ProfileCity | null }>("SELECT manual_city,device_city FROM demo_profile_locations WHERE user_id=$1", [user.id])).rows[0];
      const catalogue = await client.query<{ city: string }>(`SELECT DISTINCT l.city FROM listings l JOIN demo_users u ON u.id=l.owner_id WHERE l.removed_at IS NULL AND u.deleted_at IS NULL ORDER BY l.city`);
      const supported = [...new Set([...PROFILE_CITY_CENTRES, ...catalogue.rows.map(row => canonicalCity(row.city)).filter((city): city is string => city !== null), ...(saved?.manual_city ? [saved.manual_city] : []), ...(saved?.device_city ? [saved.device_city] : [])])];
      if (req.method === "PUT") {
        const parsed = profileLocationUpdateSchema.safeParse(req.body);
        if (!parsed.success) throw new LocationError(400, "invalid_request", "Choose a supported city or clear it. Coordinates are not accepted.");
        const input = parsed.data;
        for (const key of ["manualCity", "deviceCity"] as const) {
          const city = input[key];
          if (city === undefined || city === null) continue;
          const choice = supported.find(candidate => candidate.toLocaleLowerCase("sv") === city.toLocaleLowerCase("sv"));
          if (!choice) throw new LocationError(400, "unsupported_city", "Choose one of the current supported cities.");
          input[key] = choice;
        }
        await client.query(`INSERT INTO demo_profile_locations(user_id,manual_city,device_city) VALUES($1,$2,$3)
          ON CONFLICT(user_id) DO UPDATE SET
          manual_city=CASE WHEN $4 THEN EXCLUDED.manual_city ELSE demo_profile_locations.manual_city END,
          device_city=CASE WHEN $5 THEN EXCLUDED.device_city ELSE demo_profile_locations.device_city END, updated_at=clock_timestamp()`,
        [user.id, input.manualCity ?? null, input.deviceCity ?? null, input.manualCity !== undefined, input.deviceCity !== undefined]);
      }
      const preference = (await client.query<{ manual_city: ProfileCity | null; device_city: ProfileCity | null }>("SELECT manual_city,device_city FROM demo_profile_locations WHERE user_id=$1", [user.id])).rows[0];
      const listings = await client.query<CityEvidence>(`SELECT l.city,count(*)::int AS count FROM listings l JOIN demo_users u ON u.id=l.owner_id
        WHERE l.owner_id=$1 AND l.removed_at IS NULL AND u.deleted_at IS NULL GROUP BY l.city`, [user.id]);
      const rentals = await client.query<CityEvidence>(`SELECT l.city,count(*)::int AS count FROM demo_bookings b JOIN listings l ON l.id=b.listing_id
        WHERE b.renter_id=$1 AND ${completedRentalSql("b")} GROUP BY l.city`, [user.id]);
      const result = resolveProfileLocation(preference?.manual_city ?? null, preference?.device_city ?? null, listings.rows, rentals.rows, supported);
      // Revalidate session identity at the end too; a revoked/expired session must
      // never receive its previously-read private evidence.
      const current = await activeSession(client, req.headers.cookie);
      if (!current || current.id !== user.id) throw new LocationError(401, "unauthorized", "Sign in to manage your city.");
      await client.query("COMMIT");
      res.json(result);
    } catch (error) { await client.query("ROLLBACK").catch(() => undefined); throw error; }
    finally { client.release(); }
  });
  router.get("/profile-location", handle);
  router.put("/profile-location", handle);
  const errors: ErrorRequestHandler = (error: unknown, _req, res, next) => {
    if (error instanceof LocationError) { res.status(error.status).json({ error: { code: error.code, message: error.message } }); return; }
    const type = (error as { type?: string } | null)?.type;
    if (type === "entity.parse.failed" || type === "entity.too.large") { res.status(400).json({ error: { code: "invalid_request", message: "Send only a supported city choice." } }); return; }
    next(error);
  };
  router.use(errors);
  return router;
}
