export interface BasinSummary {
  basin: string;
  stationCount: number;
  averageWellDepthMeters: number;
}

export interface Station {
  id: number;
  stationCode: string;
  name: string;
  basin: string;
  latitude: number;
  longitude: number;
  wellDepthMeters?: number;
  warningThresholdMeters?: number;
  criticalThresholdMeters?: number;
  latestWaterLevelMeters?: number;
}

export interface Reading {
  id?: number;
  waterLevelMeters: number;
  source?: string;
  recordedAt?: string;
}

export interface StationDetail {
  station: Station;
  readings: Reading[];
}

export interface GeoJsonBoundary {
  type: "Polygon" | "MultiPolygon";
  coordinates: unknown;
}

export interface NominatimPlace {
  display_name: string;
  lat: string;
  lon: string;
  type?: string;
  boundingbox?: [string, string, string, string];
  geojson?: GeoJsonBoundary | { type: string; coordinates?: unknown };
}

/** A village well from the APK's embedded table. Values are unverified; see village-wells.json. */
export interface VillageWell {
  id: string;
  name: string;
  mandal: string;
  district: string;
  lat: number;
  lon: number;
  depthM: number;
  preMonsoonDepthM: number;
  flowDirection: string;
  gradientMPerKm: number;
  formation: string;
  yieldLps: number;
}

export interface FactorScores {
  telemetryScore?: number | null;
  terrainScore?: number | null;
  surfaceWaterScore?: number | null;
  climateScore?: number | null;
}

export interface CandidateZone {
  rank: number;
  lat: number;
  lon: number;
  targetRadiusMeters: number;
  suitabilityScore: number;
  grade: string;
  confidence: string;
  estimatedWaterDepthMeters?: number | null;
  elevationMeters?: number | null;
  nearestWaterBody?: string | null;
  nearestWaterKm?: number | null;
  nearestStationCode?: string | null;
  nearestStationKm?: number | null;
  factors?: FactorScores | null;
  reasons: string[];
}

export interface HeatmapCell {
  lat: number;
  lon: number;
  score: number;
}

export interface BoreAnalysisResponse {
  minLat: number;
  maxLat: number;
  minLon: number;
  maxLon: number;
  cellLatStep: number;
  cellLonStep: number;
  elapsedMs: number;
  stationsEvaluated: number;
  dataSourcesUsed: string[];
  fieldAdvisory: string;
  recommendations: CandidateZone[];
  heatmapCells: HeatmapCell[];
}

export interface BoundsBox {
  minLat: number;
  maxLat: number;
  minLon: number;
  maxLon: number;
}

export type CameraTarget =
  | { kind: "fly"; center: [number, number]; zoom: number; nonce: number }
  | { kind: "bounds"; bounds: [[number, number], [number, number]]; nonce: number };