import { createLogger } from "./logger";
import type {
  AlertStatus,
  AnomalyAlert,
  BasinSummary,
  BoreAnalysisResponse,
  BoundsBox,
  BulkImportResult,
  NominatimPlace,
  SimulatorConfig,
  SimulatorStatus,
  Station,
  StationDetail,
  StationSearchResult,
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
