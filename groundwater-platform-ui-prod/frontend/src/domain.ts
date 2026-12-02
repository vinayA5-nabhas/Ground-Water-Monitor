import type { BoundsBox, Reading } from "./types";

/*
 * Domain rules shared by several components. Keep these in step with the backend:
 *   - GRADE_BANDS mirrors BoreAnalysisService.buildCandidateZone
 *   - MAX_SCAN_SPAN_DEG mirrors the 1.5-degree limit in BoreAnalysisController
 */
export const GRADE_BANDS = { MODERATE: 46, GOOD: 62, EXCELLENT: 78 } as const;

export const MAX_SCAN_SPAN_DEG = 1.5;

export type LevelStatus = "NORMAL" | "WARNING" | "CRITICAL" | "NO_DATA";

/**
 * Depth to water: a larger number means a deeper, worse water table. The critical threshold
 * is therefore checked first.
 */
export function levelStatus(
  levelM: number | null | undefined,
  warningM: number | null | undefined,
  criticalM: number | null | undefined,
): LevelStatus {
  if (levelM == null || !Number.isFinite(levelM)) return "NO_DATA";
  if (criticalM != null && levelM >= criticalM) return "CRITICAL";
  if (warningM != null && levelM >= warningM) return "WARNING";
  return "NORMAL";
}

const STATUS_LABELS: Record<LevelStatus, string> = {
  NORMAL: "Normal",
  WARNING: "Warning",
  CRITICAL: "Critical",
  NO_DATA: "No data",
};

export function statusLabel(status: LevelStatus): string {
  return STATUS_LABELS[status];
}

function timeOf(reading: Reading): number {
  const t = reading.recordedAt ? Date.parse(reading.recordedAt) : Number.NaN;
  return Number.isNaN(t) ? Number.NEGATIVE_INFINITY : t;
}

/** Returns a new array of readings, newest first. Readings with bad timestamps sort last. */
export function newestFirst(readings: Reading[]): Reading[] {
  return [...readings].sort((a, b) => {
    const ta = timeOf(a);
    const tb = timeOf(b);
    if (ta === tb) return 0;
    return tb > ta ? 1 : -1;
  });
}

const METERS_PER_DEGREE = 111_320;
const COORD_DECIMALS = 5; // about 1 m, the precision the backend returns

/** Decimal coordinates for copying and display, e.g. "17.45000, 78.45000". */
export function formatCoords(lat: number, lon: number): string {
  return `${lat.toFixed(COORD_DECIMALS)}, ${lon.toFixed(COORD_DECIMALS)}`;
}

/**
 * Degrees, minutes and seconds, e.g. 17°27′00.0″N. Works in tenths of a second, so rounding
 * can never produce 60 seconds or 60 minutes.
 */
export function formatDms(value: number, positiveHemisphere: string, negativeHemisphere: string): string {
  const hemisphere = value < 0 ? negativeHemisphere : positiveHemisphere;
  const tenths = Math.round(Math.abs(value) * 36000);
  const degrees = Math.floor(tenths / 36000);
  const remainder = tenths % 36000;
  const minutes = Math.floor(remainder / 600);
  const seconds = (remainder % 600) / 10;
  return `${degrees}°${String(minutes).padStart(2, "0")}′${seconds.toFixed(1).padStart(4, "0")}″${hemisphere}`;
}

function mapsQuery(lat: number, lon: number): string {
  return `${lat.toFixed(COORD_DECIMALS)},${lon.toFixed(COORD_DECIMALS)}`;
}

/** Opens the point in Google Maps (on a phone, in the Maps app if it is installed). */
export function googleSearchUrl(lat: number, lon: number): string {
  return `https://www.google.com/maps/search/?api=1&query=${mapsQuery(lat, lon)}`;
}

/** Starts turn-by-turn directions to the point. */
export function googleDirectionsUrl(lat: number, lon: number): string {
  return `https://www.google.com/maps/dir/?api=1&destination=${mapsQuery(lat, lon)}`;
}

/** Ground size of one scan cell, in metres. */
export function cellSizeMeters(
  latStepDeg: number,
  lonStepDeg: number,
  latDeg: number
): { northSouthM: number; eastWestM: number } {
  return {
    northSouthM: Math.round(latStepDeg * METERS_PER_DEGREE),
    eastWestM: Math.round(lonStepDeg * METERS_PER_DEGREE * Math.cos((latDeg * Math.PI) / 180)),
  };
}

/* ---------- Land boundary, distances and nearby wells ---------- */

/** A point as [lat, lon]. */
export type LatLon = [number, number];

const EARTH_MEAN_RADIUS_M = 6371000;
const EARTH_EQUATORIAL_RADIUS_M = 6378137;
const SQ_METRES_PER_ACRE = 4046.8564224;

function toRad(deg: number): number {
  return (deg * Math.PI) / 180;
}

function toDeg(rad: number): number {
  return (rad * 180) / Math.PI;
}

/** Great-circle distance in metres between two points. */
export function haversineM(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_MEAN_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(a)));
}

/** The point reached by travelling distanceM from (lat, lon) on a bearing (0 = north, 90 = east). */
export function destinationPoint(lat: number, lon: number, distanceM: number, bearingDeg: number): LatLon {
  const d = distanceM / EARTH_MEAN_RADIUS_M;
  const brng = toRad(bearingDeg);
  const phi1 = toRad(lat);
  const lambda1 = toRad(lon);
  const phi2 = Math.asin(Math.sin(phi1) * Math.cos(d) + Math.cos(phi1) * Math.sin(d) * Math.cos(brng));
  const lambda2 =
    lambda1 + Math.atan2(Math.sin(brng) * Math.sin(d) * Math.cos(phi1), Math.cos(d) - Math.sin(phi1) * Math.sin(phi2));
  return [toDeg(phi2), ((toDeg(lambda2) + 540) % 360) - 180];
}

/** A ring of points about radiusM from a centre, as [lat, lon]. Used for accuracy circles. */
export function circlePolygon(lat: number, lon: number, radiusM: number, steps = 48): LatLon[] {
  const ring: LatLon[] = [];
  for (let i = 0; i < steps; i++) {
    ring.push(destinationPoint(lat, lon, radiusM, (360 * i) / steps));
  }
  return ring;
}

/** A square scan box centred on a point, with sides of 2 × halfSideM. */
export function boxAroundPoint(lat: number, lon: number, halfSideM: number): BoundsBox {
  const dLat = halfSideM / 111320;
  const dLon = halfSideM / (111320 * Math.cos(toRad(lat)));
  return { minLat: lat - dLat, maxLat: lat + dLat, minLon: lon - dLon, maxLon: lon + dLon };
}

/** The smallest box that contains every point. */
export function polygonBounds(points: LatLon[]): BoundsBox {
  const lats = points.map((p) => p[0]);
  const lons = points.map((p) => p[1]);
  return {
    minLat: Math.min(...lats),
    maxLat: Math.max(...lats),
    minLon: Math.min(...lons),
    maxLon: Math.max(...lons),
  };
}

/**
 * Area of a closed polygon on the sphere, in square metres. The points are [lat, lon] and may run
 * either way round. This uses the spherical trapezoid form with a factor of 1/2. The APK version
 * used 1/4 and reported half the true area.
 */
export function polygonAreaSqM(points: LatLon[]): number {
  if (points.length < 3) return 0;
  const R = EARTH_EQUATORIAL_RADIUS_M;
  let sum = 0;
  for (let i = 0; i < points.length; i++) {
    const [lat1, lon1] = points[i];
    const [lat2, lon2] = points[(i + 1) % points.length];
    sum += toRad(lon2 - lon1) * (2 + Math.sin(toRad(lat1)) + Math.sin(toRad(lat2)));
  }
  return Math.abs((sum * R * R) / 2);
}

/**
 * Even-odd ray casting: true when (lat, lon) lies inside the polygon. The backend uses the same test
 * to drop scan cells outside a land boundary.
 */
export function pointInPolygon(lat: number, lon: number, points: LatLon[]): boolean {
  let inside = false;
  const n = points.length;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const [yi, xi] = points[i];
    const [yj, xj] = points[j];
    if ((yi > lat) !== (yj > lat) && lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) {
      inside = !inside;
    }
  }
  return inside;
}

/** Area in acres and hectares, or square metres for very small areas. */
export function formatArea(sqm: number): string {
  if (sqm < SQ_METRES_PER_ACRE * 0.1) {
    return `${Math.round(sqm)} m²`;
  }
  const acres = sqm / SQ_METRES_PER_ACRE;
  const ha = sqm / 10000;
  return `${acres.toFixed(acres < 10 ? 2 : 1)} acres (${ha.toFixed(2)} ha)`;
}

/** Distance in metres below 1 km, kilometres above. */
export function formatDistance(metres: number): string {
  return metres < 1000 ? `${Math.round(metres)} m` : `${(metres / 1000).toFixed(1)} km`;
}

/** The nearest item to a point, with its distance in metres, or null for an empty list. */
export function nearestPoint<T extends { lat: number; lon: number }>(
  lat: number,
  lon: number,
  items: T[]
): { item: T; distanceM: number } | null {
  let best: { item: T; distanceM: number } | null = null;
  for (const item of items) {
    const distanceM = haversineM(lat, lon, item.lat, item.lon);
    if (!best || distanceM < best.distanceM) {
      best = { item, distanceM };
    }
  }
  return best;
}

export type DepthClass = "shallow" | "moderate" | "deep";

/** Display band for a well's depth below ground. This is for colouring only, not a hydrogeological rule. */
export function depthClass(depthM: number): DepthClass {
  if (depthM < 10) return "shallow";
  if (depthM <= 20) return "moderate";
  return "deep";
}

const HTML_ESCAPES: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

/** Escapes text before it is placed into HTML (for map popups built from data). */
export function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (c) => HTML_ESCAPES[c]);
}
