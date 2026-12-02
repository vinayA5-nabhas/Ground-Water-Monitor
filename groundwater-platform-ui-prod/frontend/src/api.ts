import { createLogger } from "./logger";
import type {
  BasinSummary,
  BoreAnalysisResponse,
  BoundsBox,
  NominatimPlace,
  Station,
  StationDetail,
  VillageWell,
} from "./types";

const log = createLogger("api");

/**
 * fetch() with timing and logging. The X-Request-Id response header links a browser log line
 * to the matching line in the server log file.
 */
async function call(url: string, init?: RequestInit): Promise<Response> {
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
 * Scans a box for candidate borewell zones. When `polygon` (a land boundary as [lat, lon] corners)
 * is given, only cells inside it are considered. Pass an AbortSignal to cancel a superseded scan.
 */
export async function detectBorePoints(
  box: BoundsBox,
  signal?: AbortSignal,
  polygon?: [number, number][]
): Promise<BoreAnalysisResponse> {
  const res = await call("/api/bore-points/detect", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ...box, gridResolution: polygon ? 16 : 10, topCount: 3, polygon }),
    signal,
  });
  return readJson<BoreAnalysisResponse>(res);
}

/** Village wells shipped with the app. The file states that its values are unverified. */
export async function fetchVillageWells(): Promise<VillageWell[]> {
  const doc = await readJson<{ wells: VillageWell[] }>(await call("/data/village-wells.json"));
  return doc.wells;
}

export async function searchGlobalPlaces(query: string): Promise<NominatimPlace[]> {
  const url =
    `https://nominatim.openstreetmap.org/search?format=json&limit=5` +
    `&polygon_geojson=1&polygon_threshold=0.002&q=${encodeURIComponent(query)}`;
  return readJson<NominatimPlace[]>(await call(url));
}
