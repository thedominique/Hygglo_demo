import regions from "./currency-regions.json";
import type { Currency } from "./currency";
import { validCoordinates, type Coordinates } from "./currency-location";

// Natural Earth v5.1.2, 1:50m admin-0 countries, public domain.
// https://github.com/nvkelso/natural-earth-vector/blob/v5.1.2/geojson/ne_50m_admin_0_countries.geojson
// https://www.naturalearthdata.com/about/terms-of-use/
// Selected 25 countries, Douglas-Peucker tolerance 0.025 degrees, rounded to 0.001 degrees.
// Euro area membership (21 countries incl. Bulgaria from 1 Jan 2026):
// https://www.consilium.europa.eu/en/policies/joining-the-euro-area/
// This is an APPROXIMATE offline suggestion, not a precise country/border determination.
// Small islands and border positions may be ambiguous; the manual choice always wins.
type Point = number[];
type Vector = [number, number, number];
const radians = Math.PI / 180;
function vector(longitude: number, latitude: number): Vector {
  const lat = latitude * radians, lon = longitude * radians;
  return [Math.cos(lat) * Math.cos(lon), Math.cos(lat) * Math.sin(lon), Math.sin(lat)];
}
function dot(a: Vector, b: Vector) { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; }
function cross(a: Vector, b: Vector): Vector {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}
function angle(a: Vector, b: Vector) { return Math.atan2(Math.hypot(...cross(a, b)), dot(a, b)); }
function boundaryDistance(p: Vector, a: Vector, b: Vector): number {
  const normal = cross(a, b), length = Math.hypot(...normal);
  if (length < 1e-12) return angle(p, a);
  const unit = normal.map((x) => x / length) as Vector;
  const projection = p.map((x, i) => x - dot(p, unit) * unit[i]!) as Vector;
  const projectedLength = Math.hypot(...projection);
  if (projectedLength > 1e-12) {
    const nearest = projection.map((x) => x / projectedLength) as Vector;
    if (Math.abs(angle(a, nearest) + angle(nearest, b) - angle(a, b)) < 1e-8) return angle(p, nearest);
  }
  return Math.min(angle(p, a), angle(p, b));
}
function inRing(lon: number, lat: number, ring: Point[]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [x, y] = ring[i]!, [px, py] = ring[j]!;
    if ((y! > lat) !== (py! > lat) && lon < (px! - x!) * (lat - y!) / (py! - y!) + x!) inside = !inside;
  }
  return inside;
}

const prepared = regions.map((region) => ({
  ...region,
  boundaries: region.polygons.flatMap((polygon) => polygon.map((ring) => ring.map(([lon, lat]) => vector(lon!, lat!)))),
}));

/** Containment first, otherwise shortest spherical distance to a supported country's boundary. */
export function suggestCurrency(coords: Coordinates): Currency {
  if (!validCoordinates(coords)) return "SEK";
  const { latitude, longitude } = coords;
  for (const region of prepared) {
    if (region.polygons.some((polygon) => inRing(longitude, latitude, polygon[0]!)
      && !polygon.slice(1).some((hole) => inRing(longitude, latitude, hole)))) return region.currency as Currency;
  }
  const point = vector(longitude, latitude);
  let best = Infinity, currency: Currency = "SEK";
  for (const region of prepared) {
    for (const boundary of region.boundaries) {
      for (let i = 1; i < boundary.length; i++) {
        const distance = boundaryDistance(point, boundary[i - 1]!, boundary[i]!);
        if (distance < best) { best = distance; currency = region.currency as Currency; }
      }
    }
  }
  return currency;
}
