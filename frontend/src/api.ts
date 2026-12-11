import { hasGoogleMapsKey, searchGooglePlaces } from "./googleMapsLoader";
import { createLogger } from "./logger";
import type {
  AlertStatus,
  AnomalyAlert,
  BasinSummary,
  BoreAnalysisResponse,
  BoundsBox,
  BulkImportResult,
  LocationPrecisionMeters,
  NominatimPlace,
  SimulatorConfig,
  SimulatorStatus,
  Station,
  StationDetail,
  StationSearchResult,
  VillageWell,
} from "./types";

const log = createLogger("api");

const API_BASE = (import.meta.env.VITE_API_BASE ?? "").replace(/\/+$/, "");
const BORE_API_BASE = (import.meta.env.VITE_BORE_API_BASE ?? API_BASE).replace(/\/+$/, "");

function resolveUrl(path: string): string {
  if (/^https?:\/\//i.test(path)) return path;
  if (path.startsWith("/api/bore-points")) {
    return BORE_API_BASE ? `${BORE_API_BASE}${path}` : path;
  }
  if (path.startsWith("/api/")) {
    return API_BASE ? `${API_BASE}${path}` : path;
  }
  return path;
}

/**
 * fetch() with timing and logging. The X-Request-Id response header links a browser log line
 * to the matching line in the server log file.
 */
async function call(rawUrl: string, init?: RequestInit): Promise<Response> {
  const url = resolveUrl(rawUrl);
  const method = init?.method ?? "GET";
  const started = performance.now();
  log.debug(`${method} ${url}`);
  try {
    const res = await fetch(url, init);
    const ms = Math.round(performance.now() - started);
    const requestId = res.headers.get("X-Request-Id") ?? "-";
    const line = `${method} ${url} -> ${res.status} in ${ms} ms (request ${requestId})`;
    if (res.ok) {
      log.debug(line);
    } else {
      log.warn(line);
    }
    return res;
  } catch (err) {
    const ms = Math.round(performance.now() - started);
    if (err instanceof DOMException && err.name === "AbortError") {
      log.debug(`${method} ${url} cancelled after ${ms} ms`);
    } else {
      log.error(`${method} ${url} failed after ${ms} ms (network error)`, err);
    }
    throw err;
  }
}

/**
 * Parses a JSON response. Non-2xx responses throw an Error with the server's message and the
 * request id, so the text on screen can be matched to the server log.
 */
async function readJson<T>(res: Response): Promise<T> {
  const body: unknown = await res.json().catch(() => null);
  if (!res.ok) {
    const message =
      body !== null && typeof body === "object" && "message" in body && typeof body.message === "string"
        ? body.message
        : body !== null && typeof body === "object" && "detail" in body && typeof body.detail === "string"
          ? body.detail
          : `HTTP ${res.status}`;
    const requestId = res.headers.get("X-Request-Id");
    throw new Error(requestId ? `${message} (request ${requestId})` : message);
  }
  return body as T;
}

export async function fetchBasins(): Promise<BasinSummary[]> {
  return readJson<BasinSummary[]>(await call("/api/stations/basins"));
}

export async function fetchStations(): Promise<Station[]> {
  return readJson<Station[]>(await call("/api/stations"));
}

export async function fetchStationDetail(id: number): Promise<StationDetail> {
  const raw = await readJson<Partial<StationDetail> & Station>(await call(`/api/stations/${id}`));
  return {
    station: raw.station ?? raw,
    readings: raw.readings ?? [],
  };
}

export async function logStationReading(
  id: number,
  waterLevelMeters: number,
  source: string
): Promise<void> {
  const res = await call(`/api/stations/${id}/readings`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ waterLevelMeters, source }),
  });
  await readJson<unknown>(res);
}

/**
 * Scans strictly inside a closed polygon loop at the requested meter precision (1 m, 5 m, or 10 m).
 * Pass an AbortSignal to cancel a superseded scan.
 */
export async function detectBorePoints(
  box: BoundsBox,
  polygon: [number, number][],
  precisionMeters: LocationPrecisionMeters,
  signal?: AbortSignal
): Promise<BoreAnalysisResponse> {
  const res = await call("/api/bore-points/detect", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      ...box,
      gridResolution: 16,
      topCount: 3,
      polygon,
      precisionMeters,
    }),
    signal,
  });
  return readJson<BoreAnalysisResponse>(res);
}

/** Village wells shipped with the app. The file states that its values are unverified. */
export async function fetchVillageWells(): Promise<VillageWell[]> {
  const doc = await readJson<{ wells: VillageWell[] }>(await call("/data/village-wells.json"));
  return doc.wells;
}

interface PhotonFeature {
  geometry?: { coordinates?: [number, number] };
  properties?: {
    name?: string;
    street?: string;
    locality?: string;
    district?: string;
    city?: string;
    county?: string;
    state?: string;
    country?: string;
    osm_value?: string;
    type?: string;
    extent?: [number, number, number, number];
  };
}

interface PhotonResponse {
  features?: PhotonFeature[];
}

function photonFeatureToPlace(feat: PhotonFeature): NominatimPlace | null {
  const coords = feat.geometry?.coordinates;
  const props = feat.properties;
  if (!coords || coords.length < 2 || !props) return null;
  const [lon, lat] = coords;
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;

  const rawParts = [
    props.name,
    props.street,
    props.locality,
    props.district,
    props.city,
    props.county,
    props.state,
    props.country,
  ];
  const parts: string[] = [];
  for (const part of rawParts) {
    if (!part) continue;
    const trimmed = part.trim();
    if (!trimmed) continue;
    if (!parts.some((existing) => existing.toLowerCase() === trimmed.toLowerCase())) {
      parts.push(trimmed);
    }
  }
  if (parts.length === 0) return null;

  let boundingbox: [string, string, string, string] | undefined;
  if (props.extent && props.extent.length === 4) {
    // Photon extent is [west, north, east, south]; normalize to Nominatim [south, north, west, east]
    const [x1, y1, x2, y2] = props.extent;
    if ([x1, y1, x2, y2].every(Number.isFinite)) {
      boundingbox = [
        String(Math.min(y1, y2)),
        String(Math.max(y1, y2)),
        String(Math.min(x1, x2)),
        String(Math.max(x1, x2)),
      ];
    }
  }

  return {
    display_name: parts.join(", "),
    lat: String(lat),
    lon: String(lon),
    type: props.osm_value ?? props.type ?? "place",
    boundingbox,
  };
}

/**
 * Searches places via Google Places API (New) when VITE_GOOGLE_MAPS_API_KEY is configured,
 * falling back to Komoot Photon + OpenStreetMap Nominatim so search never breaks.
 */
export async function searchGlobalPlaces(query: string): Promise<NominatimPlace[]> {
  const q = query.trim();
  if (!q) return [];

  if (hasGoogleMapsKey()) {
    try {
      const googleHits = await searchGooglePlaces(q);
      if (googleHits.length > 0) return googleHits;
    } catch (err) {
      log.warn("Google place search failed; falling back to Photon/Nominatim", err);
    }
  }

  const photonUrl =
    `https://photon.komoot.io/api?limit=6&lang=en&lat=17.6&lon=78.8` +
    `&location_bias_scale=0.35&q=${encodeURIComponent(q)}`;
  const nominatimUrl =
    `https://nominatim.openstreetmap.org/search?format=json&limit=4` +
    `&polygon_geojson=1&polygon_threshold=0.002&q=${encodeURIComponent(q)}`;

  const [photonRes, nominatimRes] = await Promise.allSettled([
    call(photonUrl).then((r) => readJson<PhotonResponse>(r)),
    call(nominatimUrl).then((r) => readJson<NominatimPlace[]>(r)),
  ]);

  const photonPlaces: NominatimPlace[] =
    photonRes.status === "fulfilled"
      ? (photonRes.value.features ?? [])
          .map(photonFeatureToPlace)
          .filter((p): p is NominatimPlace => p !== null)
      : [];

  const nominatimPlaces: NominatimPlace[] =
    nominatimRes.status === "fulfilled" && Array.isArray(nominatimRes.value)
      ? nominatimRes.value
      : [];

  if (photonPlaces.length === 0 && nominatimPlaces.length === 0) {
    if (photonRes.status === "rejected" && nominatimRes.status === "rejected") {
      throw photonRes.reason;
    }
    return [];
  }

  // Merge: prefer Nominatim when it matched the same place with a boundary polygon,
  // while keeping Photon's richer village/locality/mandal hits.
  const merged: NominatimPlace[] = [];
  const isDuplicate = (a: NominatimPlace, b: NominatimPlace): boolean => {
    const aHead = a.display_name.split(",")[0].trim().toLowerCase();
    const bHead = b.display_name.split(",")[0].trim().toLowerCase();
    const dLat = Math.abs(Number(a.lat) - Number(b.lat));
    const dLon = Math.abs(Number(a.lon) - Number(b.lon));
    return aHead === bHead && dLat < 0.03 && dLon < 0.03;
  };

  for (const p of photonPlaces) {
    const polyMatch = nominatimPlaces.find((n) => isDuplicate(p, n) && n.geojson);
    const chosen = polyMatch ?? p;
    if (!merged.some((m) => isDuplicate(m, chosen))) {
      merged.push(chosen);
    }
  }
  for (const n of nominatimPlaces) {
    if (!merged.some((m) => isDuplicate(m, n))) {
      merged.push(n);
    }
  }

  return merged.slice(0, 7);
}

export async function fetchAlerts(status?: AlertStatus): Promise<AnomalyAlert[]> {
  const qs = status ? `?status=${encodeURIComponent(status)}` : "";
  return readJson<AnomalyAlert[]>(await call(`/api/alerts${qs}`));
}

export async function syncAlerts(): Promise<AnomalyAlert[]> {
  return readJson<AnomalyAlert[]>(await call("/api/alerts/sync", { method: "POST" }));
}

export async function acknowledgeAlert(id: number, acknowledgedBy = "operator"): Promise<AnomalyAlert> {
  const res = await call(`/api/alerts/${id}/acknowledge`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ acknowledgedBy }),
  });
  return readJson<AnomalyAlert>(res);
}

export async function resolveAlert(id: number): Promise<AnomalyAlert> {
  return readJson<AnomalyAlert>(await call(`/api/alerts/${id}/resolve`, { method: "PATCH" }));
}

export async function fetchSimulatorStatus(): Promise<SimulatorStatus> {
  return readJson<SimulatorStatus>(await call("/api/simulator/status"));
}

export async function startSimulator(config?: SimulatorConfig): Promise<SimulatorStatus> {
  const res = await call("/api/simulator/start", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(config ?? {}),
  });
  return readJson<SimulatorStatus>(res);
}

export async function stopSimulator(): Promise<SimulatorStatus> {
  return readJson<SimulatorStatus>(await call("/api/simulator/stop", { method: "POST" }));
}

export async function updateSimulatorSpeed(config: SimulatorConfig): Promise<SimulatorStatus> {
  const res = await call("/api/simulator/speed", {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(config),
  });
  return readJson<SimulatorStatus>(res);
}

export async function triggerSimulatorTick(): Promise<SimulatorStatus> {
  return readJson<SimulatorStatus>(await call("/api/simulator/tick", { method: "POST" }));
}

export async function importReadingsCsv(
  csvText: string,
  options: { dryRun: boolean; atomic: boolean; skipDuplicates: boolean }
): Promise<BulkImportResult> {
  const params = new URLSearchParams({
    dryRun: String(options.dryRun),
    atomic: String(options.atomic),
    skipDuplicates: String(options.skipDuplicates),
  });
  const res = await call(`/api/readings/import?${params.toString()}`, {
    method: "POST",
    headers: { "Content-Type": "text/csv" },
    body: csvText,
  });
  // HTTP 422 returns a valid BulkImportResult payload when atomic rollback triggers
  if (res.status === 422) {
    return (await res.json()) as BulkImportResult;
  }
  return readJson<BulkImportResult>(res);
}

export async function searchStationsSpatial(params: {
  lat?: number;
  lon?: number;
  radiusKm?: number;
  minLat?: number;
  maxLat?: number;
  minLon?: number;
  maxLon?: number;
  basin?: string;
}): Promise<StationSearchResult[]> {
  const qs = new URLSearchParams();
  Object.entries(params).forEach(([key, value]) => {
    if (value !== undefined && value !== null && value !== "") {
      qs.set(key, String(value));
    }
  });
  return readJson<StationSearchResult[]>(await call(`/api/stations/search?${qs.toString()}`));
}
