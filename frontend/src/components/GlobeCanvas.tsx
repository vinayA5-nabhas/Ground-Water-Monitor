import { useEffect, useRef, useState } from "react";
import {
  circlePolygon,
  depthClass,
  formatArea,
  formatCoords,
  formatDistance,
  haversineM,
  levelStatus,
  orderClosedLoop,
  pointInPolygon,
  polygonAreaSqM,
} from "../domain";
import {
  hasGoogleMapsKey,
  loadGoogleMaps,
  onGoogleMapsAuthFailure,
} from "../googleMapsLoader";
import type {
  GMap3DCenter,
  GMap3DElement,
  GMapCircle,
  GMapInstance,
  GMapListener,
  GMapMouseEvent,
  GMapOverlayView,
  GMapPolygon,
  GMaps3DLibrary,
  GMarker3DInteractiveElement,
  GMarkerLibrary,
  GPolygon3DElement,
  GoogleMapsNamespace,
} from "../googleMapsLoader";
import type { GpsFix } from "../location";
import { createLogger } from "../logger";
import { soundFx } from "../soundFx";
import type {
  BoreAnalysisResponse,
  CameraTarget,
  CandidateZone,
  GeoJsonBoundary,
  LocationPrecisionMeters,
  MapViewMode,
  SearchPin,
  Station,
  VillageWell,
} from "../types";

const log = createLogger("globe");
const SVG_NS = "http://www.w3.org/2000/svg";
const FULL_GLOBE_RANGE_M = 14_500_000;
const TAN_HALF_FOV_35 = Math.tan((17.5 * Math.PI) / 180);

const SCORE_STOPS: [number, [number, number, number]][] = [
  [30, [255, 77, 109]],  // #ff4d6d
  [46, [255, 183, 3]],   // #ffb703
  [62, [163, 230, 53]],  // #a3e635
  [78, [16, 185, 129]],  // #10b981
  [92, [0, 245, 212]],   // #00f5d4
];

function scoreToColor(score: number): string {
  const s = Math.max(30, Math.min(92, score));
  for (let i = 0; i < SCORE_STOPS.length - 1; i++) {
    const [s0, c0] = SCORE_STOPS[i];
    const [s1, c1] = SCORE_STOPS[i + 1];
    if (s <= s1) {
      const t = (s - s0) / (s1 - s0);
      const r = Math.round(c0[0] + (c1[0] - c0[0]) * t);
      const g = Math.round(c0[1] + (c1[1] - c0[1]) * t);
      const b = Math.round(c0[2] + (c1[2] - c0[2]) * t);
      return `rgb(${r},${g},${b})`;
    }
  }
  return "rgb(0,245,212)";
}

/** Converts a 2D Mercator zoom level into an equivalent 3D Map3DElement camera range (in meters). */
function zoomToRange3D(zoom: number, lat: number): number {
  if (zoom <= 2.6) return FULL_GLOBE_RANGE_M;
  const vh = Math.max(400, window.innerHeight || 800);
  const cosLat = Math.max(0.15, Math.cos((lat * Math.PI) / 180));
  const metersPerPixel = (156543.03392 * cosLat) / Math.pow(2, zoom);
  const visibleMeters = vh * metersPerPixel;
  const range = visibleMeters / (2 * TAN_HALF_FOV_35);
  return Math.max(120, Math.min(16_000_000, range));
}

/** Converts a 3D Map3DElement camera range (meters) into an equivalent 2D Google Maps zoom level. */
function rangeToZoom2D(rangeMeters: number, lat: number): number {
  const vh = Math.max(400, window.innerHeight || 800);
  const cosLat = Math.max(0.15, Math.cos((lat * Math.PI) / 180));
  const visibleMeters = Math.max(80, rangeMeters) * 2 * TAN_HALF_FOV_35;
  const metersPerPixel = visibleMeters / vh;
  const zoom = Math.log2((156543.03392 * cosLat) / Math.max(0.01, metersPerPixel));
  return Math.max(2.5, Math.min(20.5, zoom));
}

/** Estimates an appropriate 3D camera center + range to fit a [[west, south], [east, north]] box. */
function boundsToCamera3D(bounds: [[number, number], [number, number]]): { lat: number; lng: number; range: number } {
  const [[west, south], [east, north]] = bounds;
  const lat = (south + north) / 2;
  const lng = (west + east) / 2;
  const spanM = Math.max(haversineM(south, west, north, east), 350);
  const range = Math.max(450, Math.min(FULL_GLOBE_RANGE_M, spanM * 1.85));
  return { lat, lng, range };
}

interface ClippedCell {
  minLat: number;
  maxLat: number;
  minLon: number;
  maxLon: number;
  bucket: number;
}

/** Precomputes clipped heatmap rectangles strictly inside the closed loop (bucketed for fast SVG rendering). */
function buildClippedCells(analysis: BoreAnalysisResponse, polygon: [number, number][]): ClippedCell[] {
  const halfLat = analysis.cellLatStep / 2;
  const halfLon = analysis.cellLonStep / 2;
  const sub = 4;
  const out: ClippedCell[] = [];

  for (const cell of analysis.heatmapCells) {
    const minLat = cell.lat - halfLat;
    const maxLat = cell.lat + halfLat;
    const minLon = cell.lon - halfLon;
    const maxLon = cell.lon + halfLon;
    const bucket = Math.round(Math.max(30, Math.min(92, cell.score)) / 2) * 2;

    const allInside =
      pointInPolygon(minLat, minLon, polygon) &&
      pointInPolygon(minLat, maxLon, polygon) &&
      pointInPolygon(maxLat, maxLon, polygon) &&
      pointInPolygon(maxLat, minLon, polygon);

    if (allInside) {
      out.push({ minLat, maxLat, minLon, maxLon, bucket });
      continue;
    }

    const subLat = (maxLat - minLat) / sub;
    const subLon = (maxLon - minLon) / sub;
    for (let r = 0; r < sub; r++) {
      const sMinLat = minLat + r * subLat;
      const sMaxLat = sMinLat + subLat;
      const sMidLat = (sMinLat + sMaxLat) / 2;
      for (let c = 0; c < sub; c++) {
        const sMinLon = minLon + c * subLon;
        const sMaxLon = sMinLon + subLon;
        const sMidLon = (sMinLon + sMaxLon) / 2;
        if (pointInPolygon(sMidLat, sMidLon, polygon)) {
          out.push({ minLat: sMinLat, maxLat: sMaxLat, minLon: sMinLon, maxLon: sMaxLon, bucket });
        }
      }
    }
  }
  return out;
}

function svgEl<K extends keyof SVGElementTagNameMap>(
  tag: K,
  attrs: Record<string, string | number>
): SVGElementTagNameMap[K] {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    el.setAttribute(k, String(v));
  }
  return el;
}

function appendSvgPill(
  parent: SVGSVGElement,
  cx: number,
  cy: number,
  text: string,
  cls: string
) {
  const approxWidth = Math.max(40, text.length * 6.6 + 14);
  const height = 20;
  const g = svgEl("g", { class: cls });
  g.appendChild(
    svgEl("rect", {
      x: cx - approxWidth / 2,
      y: cy - height / 2,
      width: approxWidth,
      height,
      rx: 6,
    })
  );
  const label = svgEl("text", {
    x: cx,
    y: cy + 3.8,
    "text-anchor": "middle",
  });
  label.textContent = text;
  g.appendChild(label);
  parent.appendChild(g);
}

/** Extracts outer/inner [lat, lng] rings from a GeoJSON Polygon or MultiPolygon. */
function geoJsonToGooglePaths(geo: GeoJsonBoundary): { lat: number; lng: number }[][][] {
  const polygons: { lat: number; lng: number }[][][] = [];
  const toRing = (ring: unknown): { lat: number; lng: number }[] => {
    if (!Array.isArray(ring)) return [];
    const pts: { lat: number; lng: number }[] = [];
    for (const pair of ring) {
      if (Array.isArray(pair) && pair.length >= 2) {
        const lng = Number(pair[0]);
        const lat = Number(pair[1]);
        if (Number.isFinite(lat) && Number.isFinite(lng)) {
          pts.push({ lat, lng });
        }
      }
    }
    return pts;
  };

  if (geo.type === "Polygon" && Array.isArray(geo.coordinates)) {
    const rings = geo.coordinates.map(toRing).filter((r) => r.length >= 3);
    if (rings.length > 0) polygons.push(rings);
  } else if (geo.type === "MultiPolygon" && Array.isArray(geo.coordinates)) {
    for (const poly of geo.coordinates) {
      if (!Array.isArray(poly)) continue;
      const rings = poly.map(toRing).filter((r) => r.length >= 3);
      if (rings.length > 0) polygons.push(rings);
    }
  }
  return polygons;
}

/** Helper to append a styled PinElement into a Marker3DInteractiveElement slot. */
function attachPin3D(
  marker: GMarker3DInteractiveElement,
  PinElementCtor: GMarkerLibrary["PinElement"] | undefined,
  opts: Record<string, unknown>
) {
  if (!PinElementCtor) return;
  try {
    const pin = new PinElementCtor(opts);
    const rawPin: unknown = pin;
    const node = rawPin instanceof HTMLElement ? rawPin : (pin.element ?? null);
    if (node) {
      marker.append(node);
    }
  } catch {
    /* Fallback to default 3D pin if PinElement options differ */
  }
}

interface PinEntry {
  el: HTMLElement;
  lat: number;
  lon: number;
}

interface GlobeCanvasProps {
  viewMode: MapViewMode;
  stations: Station[];
  stationAlertSeverity?: Record<number, "CRITICAL" | "WARNING">;
  baseLayer: "satellite" | "streets";
  showLabels: boolean;
  detectMode: boolean;
  selectionPoints: [number, number][];
  scannedPolygon: [number, number][] | null;
  searchBoundary: GeoJsonBoundary | null;
  searchPin?: SearchPin | null;
  onClearSearchPin?: () => void;
  onFallbackTo2D?: () => void;
  boreAnalysis: BoreAnalysisResponse | null;
  precisionMeters: LocationPrecisionMeters;
  cameraTarget: CameraTarget | null;
  onStationClick: (stationId: number) => void;
  onMapTap: (lat: number, lon: number) => void;
  onZonePinClick: (zone: CandidateZone) => void;
  userFix: GpsFix | null;
  villages: VillageWell[];
  showVillages: boolean;
}

export function GlobeCanvas({
  viewMode,
  stations,
  stationAlertSeverity,
  baseLayer,
  showLabels,
  detectMode,
  selectionPoints,
  scannedPolygon,
  searchBoundary,
  searchPin = null,
  onClearSearchPin,
  onFallbackTo2D,
  boreAnalysis,
  precisionMeters,
  cameraTarget,
  onStationClick,
  onMapTap,
  onZonePinClick,
  userFix,
  villages,
  showVillages,
}: GlobeCanvasProps) {
  // --- 3D Globe refs ---
  const container3DRef = useRef<HTMLDivElement>(null);
  const map3DRef = useRef<GMap3DElement | null>(null);
  const maps3DLibRef = useRef<GMaps3DLibrary | null>(null);
  const markerLibRef = useRef<GMarkerLibrary | null>(null);
  const station3DElsRef = useRef<HTMLElement[]>([]);
  const village3DElsRef = useRef<HTMLElement[]>([]);
  const boundary3DElsRef = useRef<HTMLElement[]>([]);
  const bore3DElsRef = useRef<HTMLElement[]>([]);
  const searchPin3DElRef = useRef<HTMLElement | null>(null);
  const user3DElsRef = useRef<HTMLElement[]>([]);
  const [map3DReady, setMap3DReady] = useState(false);

  // --- 2D Bore Mode refs (lazy-loaded on first 2D entry, then kept alive) ---
  const container2DRef = useRef<HTMLDivElement>(null);
  const overlaySvgRef = useRef<SVGSVGElement>(null);
  const pinsLayerRef = useRef<HTMLDivElement>(null);
  const villagePopup2DRef = useRef<HTMLDivElement>(null);
  const searchPin2DElRef = useRef<HTMLDivElement>(null);

  const gmapsRef = useRef<GoogleMapsNamespace | null>(null);
  const map2DRef = useRef<GMapInstance | null>(null);
  const overlay2DRef = useRef<GMapOverlayView | null>(null);
  const searchPolygons2DRef = useRef<GMapPolygon[]>([]);
  const userCircle2DRef = useRef<GMapCircle | null>(null);

  const stationPins2DRef = useRef<PinEntry[]>([]);
  const villagePins2DRef = useRef<PinEntry[]>([]);
  const borePins2DRef = useRef<PinEntry[]>([]);
  const userDotPin2DRef = useRef<PinEntry | null>(null);

  const [hasEntered2D, setHasEntered2D] = useState(() => viewMode === "2d");
  const [map2DReady, setMap2DReady] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [authError, setAuthError] = useState(false);
  const [activeVillage, setActiveVillage] = useState<VillageWell | null>(null);

  // Shared live camera snapshot so 3D <-> 2D transitions keep the exact location & zoom
  const sharedCameraRef = useRef<{ lat: number; lng: number; zoom: number; range: number }>({
    lat: 17.6,
    lng: 78.8,
    zoom: 6.7,
    range: FULL_GLOBE_RANGE_M,
  });
  const prevViewModeRef = useRef<MapViewMode>(viewMode);
  const lastCameraNonceRef = useRef<number>(0);

  // Latest props accessible inside map listeners & OverlayView.draw()
  const viewModeRef = useRef(viewMode);
  viewModeRef.current = viewMode;
  const detectModeRef = useRef(detectMode);
  detectModeRef.current = detectMode;
  const selectionPointsRef = useRef(selectionPoints);
  selectionPointsRef.current = selectionPoints;
  const scannedPolygonRef = useRef(scannedPolygon);
  scannedPolygonRef.current = scannedPolygon;
  const boreAnalysisRef = useRef(boreAnalysis);
  boreAnalysisRef.current = boreAnalysis;
  const precisionMetersRef = useRef(precisionMeters);
  precisionMetersRef.current = precisionMeters;
  const activeVillageRef = useRef(activeVillage);
  activeVillageRef.current = activeVillage;
  const searchPinRef = useRef(searchPin);
  searchPinRef.current = searchPin;
  const clippedCellsRef = useRef<ClippedCell[]>([]);
  const hoverLatLonRef = useRef<[number, number] | null>(null);

  const onStationClickRef = useRef(onStationClick);
  onStationClickRef.current = onStationClick;
  const onMapTapRef = useRef(onMapTap);
  onMapTapRef.current = onMapTap;
  const onZonePinClickRef = useRef(onZonePinClick);
  onZonePinClickRef.current = onZonePinClick;
  const onFallbackTo2DRef = useRef(onFallbackTo2D);
  onFallbackTo2DRef.current = onFallbackTo2D;

  const scheduleDraw2DRef = useRef<() => void>(() => {});

  // Trigger lazy-mount of 2D map the first time user enters 2D mode
  useEffect(() => {
    if (viewMode === "2d" && !hasEntered2D) {
      setHasEntered2D(true);
    }
  }, [viewMode, hasEntered2D]);

  // Precompute clipped heatmap cells only when analysis or scanned polygon changes
  useEffect(() => {
    if (!boreAnalysis || !scannedPolygon || scannedPolygon.length < 3) {
      clippedCellsRef.current = [];
    } else {
      clippedCellsRef.current = buildClippedCells(boreAnalysis, orderClosedLoop(scannedPolygon));
    }
    scheduleDraw2DRef.current();
  }, [boreAnalysis, scannedPolygon]);

  // ============================================================================
  // A. 3D GOOGLE GLOBE INITIALIZATION (Map3DElement — default landing view)
  // ============================================================================
  useEffect(() => {
    if (!hasGoogleMapsKey()) return;

    let cancelled = false;
    let cleanup3DListeners: (() => void) | null = null;
    const unsubscribeAuth = onGoogleMapsAuthFailure(() => {
      setAuthError(true);
    });

    loadGoogleMaps()
      .then(async (gmaps) => {
        if (cancelled || !container3DRef.current) return;
        gmapsRef.current = gmaps;

        let maps3dLib: GMaps3DLibrary;
        try {
          maps3dLib = (await gmaps.importLibrary("maps3d")) as GMaps3DLibrary;
        } catch (err) {
          if (!cancelled) {
            onFallbackTo2DRef.current?.();
          }
          log.warn("Google 3D Maps unavailable; falling back to 2D Hybrid", err);
          return;
        }

        let markerLib: GMarkerLibrary = {};
        try {
          markerLib = (await gmaps.importLibrary("marker")) as GMarkerLibrary;
        } catch {
          /* PinElement optional */
        }

        if (cancelled || !container3DRef.current || !maps3dLib.Map3DElement) {
          if (!cancelled) onFallbackTo2DRef.current?.();
          return;
        }

        maps3DLibRef.current = maps3dLib;
        markerLibRef.current = markerLib;

        const initial3DMode =
          baseLayer === "streets"
            ? (maps3dLib.MapMode?.ROADMAP ?? "ROADMAP")
            : showLabels
              ? (maps3dLib.MapMode?.HYBRID ?? "HYBRID")
              : (maps3dLib.MapMode?.SATELLITE ?? "SATELLITE");

        const map3d = new maps3dLib.Map3DElement({
          center: { lat: 17.6, lng: 78.8, altitude: 0 },
          range: FULL_GLOBE_RANGE_M,
          tilt: 0,
          heading: 0,
          mode: initial3DMode,
          defaultUIHidden: true,
        });
        map3d.className = "gm-3d-element";

        const onCenterChange = () => {
          const c = map3d.center;
          if (!c || !Number.isFinite(c.lat) || !Number.isFinite(c.lng)) return;
          const r = typeof map3d.range === "number" && Number.isFinite(map3d.range)
            ? map3d.range
            : sharedCameraRef.current.range;
          sharedCameraRef.current = {
            lat: c.lat,
            lng: c.lng,
            range: r,
            zoom: rangeToZoom2D(r, c.lat),
          };
        };

        const onRangeChange = () => {
          const r = map3d.range;
          if (typeof r !== "number" || !Number.isFinite(r)) return;
          const c = map3d.center;
          const lat = c && Number.isFinite(c.lat) ? c.lat : sharedCameraRef.current.lat;
          const lng = c && Number.isFinite(c.lng) ? c.lng : sharedCameraRef.current.lng;
          sharedCameraRef.current = {
            lat,
            lng,
            range: r,
            zoom: rangeToZoom2D(r, lat),
          };
        };

        const onMap3DClick = () => {
          setActiveVillage(null);
        };

        const onMap3DError = () => {
          if (!cancelled) {
            onFallbackTo2DRef.current?.();
          }
        };

        map3d.addEventListener("gmp-centerchange", onCenterChange);
        map3d.addEventListener("gmp-rangechange", onRangeChange);
        map3d.addEventListener("gmp-click", onMap3DClick);
        map3d.addEventListener("gmp-error", onMap3DError);

        container3DRef.current.replaceChildren(map3d);
        map3DRef.current = map3d;
        setLoadError(null);
        setMap3DReady(true);

        cleanup3DListeners = () => {
          map3d.removeEventListener("gmp-centerchange", onCenterChange);
          map3d.removeEventListener("gmp-rangechange", onRangeChange);
          map3d.removeEventListener("gmp-click", onMap3DClick);
          map3d.removeEventListener("gmp-error", onMap3DError);
        };
      })
      .catch((err) => {
        if (cancelled) return;
        setLoadError(err instanceof Error ? err.message : "Failed to load Google Maps.");
      });

    return () => {
      cancelled = true;
      unsubscribeAuth();
      cleanup3DListeners?.();
      cleanup3DListeners = null;
      map3DRef.current?.remove();
      map3DRef.current = null;
      setMap3DReady(false);
    };
  }, []);

  // A2. Sync 3D Globe MapMode (HYBRID / SATELLITE / ROADMAP)
  useEffect(() => {
    const map3d = map3DRef.current;
    const lib = maps3DLibRef.current;
    if (!map3d || !lib) return;
    const nextMode =
      baseLayer === "streets"
        ? (lib.MapMode?.ROADMAP ?? "ROADMAP")
        : showLabels
          ? (lib.MapMode?.HYBRID ?? "HYBRID")
          : (lib.MapMode?.SATELLITE ?? "SATELLITE");
    map3d.mode = nextMode;
  }, [baseLayer, showLabels, map3DReady]);

  // A3. Sync 3D Telemetry Station Markers
  useEffect(() => {
    station3DElsRef.current.forEach((el) => el.remove());
    station3DElsRef.current = [];
    const map3d = map3DRef.current;
    const lib = maps3DLibRef.current;
    const MarkerCtor = lib?.Marker3DInteractiveElement ?? lib?.Marker3DElement;
    if (!map3d || !lib || !MarkerCtor || !map3DReady) return;

    const clampMode = lib.AltitudeMode?.CLAMP_TO_GROUND ?? "CLAMP_TO_GROUND";
    const PinCtor = markerLibRef.current?.PinElement;

    stations.forEach((s) => {
      const alertSev = stationAlertSeverity?.[s.id];
      const depthSt = levelStatus(
        s.latestWaterLevelMeters,
        s.warningThresholdMeters,
        s.criticalThresholdMeters
      );
      const status =
        alertSev === "CRITICAL" || depthSt === "CRITICAL"
          ? "CRITICAL"
          : alertSev === "WARNING" || depthSt === "WARNING"
            ? "WARNING"
            : "NORMAL";

      const bg = status === "CRITICAL" ? "#fb7185" : status === "WARNING" ? "#fbbf24" : "#38e8ff";
      const glyphColor = status === "CRITICAL" ? "#ffffff" : "#041422";

      const marker = new MarkerCtor({
        position: { lat: s.latitude, lng: s.longitude, altitude: 0 },
        altitudeMode: clampMode,
        title: `${s.stationCode} · ${s.name}`,
        label: s.stationCode,
        sizePreserved: true,
      });

      attachPin3D(marker, PinCtor, {
        background: bg,
        borderColor: "#ffffff",
        glyphColor,
        scale: 0.85,
      });

      marker.addEventListener("gmp-click", (ev) => {
        ev.stopPropagation();
        setActiveVillage(null);
        soundFx.playChime();
        onStationClickRef.current(s.id);
      });

      map3d.append(marker);
      station3DElsRef.current.push(marker);
    });
  }, [stations, stationAlertSeverity, map3DReady]);

  // A4. Sync 3D Village Well Markers
  useEffect(() => {
    village3DElsRef.current.forEach((el) => el.remove());
    village3DElsRef.current = [];
    const map3d = map3DRef.current;
    const lib = maps3DLibRef.current;
    const MarkerCtor = lib?.Marker3DInteractiveElement ?? lib?.Marker3DElement;
    if (!map3d || !lib || !MarkerCtor || !map3DReady || !showVillages) return;

    const clampMode = lib.AltitudeMode?.CLAMP_TO_GROUND ?? "CLAMP_TO_GROUND";
    const PinCtor = markerLibRef.current?.PinElement;

    villages.forEach((v) => {
      const cls = depthClass(v.depthM);
      const bg = cls === "shallow" ? "#34d399" : cls === "deep" ? "#fb7185" : "#fbbf24";

      const marker = new MarkerCtor({
        position: { lat: v.lat, lng: v.lon, altitude: 0 },
        altitudeMode: clampMode,
        title: `${v.name} (${v.depthM} m)`,
        sizePreserved: true,
      });

      attachPin3D(marker, PinCtor, {
        background: bg,
        borderColor: "#08101c",
        glyphColor: "#08101c",
        scale: 0.62,
      });

      marker.addEventListener("gmp-click", (ev) => {
        ev.stopPropagation();
        soundFx.playPop();
        setActiveVillage(v);
      });

      map3d.append(marker);
      village3DElsRef.current.push(marker);
    });
  }, [villages, showVillages, map3DReady]);

  // A5. Sync 3D Dropped Search Pin
  useEffect(() => {
    searchPin3DElRef.current?.remove();
    searchPin3DElRef.current = null;
    const map3d = map3DRef.current;
    const lib = maps3DLibRef.current;
    const MarkerCtor = lib?.Marker3DInteractiveElement ?? lib?.Marker3DElement;
    if (!map3d || !lib || !MarkerCtor || !map3DReady || !searchPin) return;

    const marker = new MarkerCtor({
      position: { lat: searchPin.lat, lng: searchPin.lon, altitude: 0 },
      altitudeMode: lib.AltitudeMode?.CLAMP_TO_GROUND ?? "CLAMP_TO_GROUND",
      title: searchPin.title,
      label: searchPin.title.slice(0, 28),
      sizePreserved: true,
    });

    attachPin3D(marker, markerLibRef.current?.PinElement, {
      background: "#ef4444",
      borderColor: "#ffffff",
      glyphColor: "#ffffff",
      scale: 1.05,
    });

    map3d.append(marker);
    searchPin3DElRef.current = marker;
  }, [searchPin, map3DReady]);

  // A6. Sync 3D Administrative Search Boundary Polygon
  useEffect(() => {
    boundary3DElsRef.current.forEach((el) => el.remove());
    boundary3DElsRef.current = [];
    const map3d = map3DRef.current;
    const lib = maps3DLibRef.current;
    const PolyCtor = lib?.Polygon3DElement;
    if (!map3d || !lib || !PolyCtor || !map3DReady || !searchBoundary) return;

    const clampMode = lib.AltitudeMode?.CLAMP_TO_GROUND ?? "CLAMP_TO_GROUND";
    const polys = geoJsonToGooglePaths(searchBoundary);
    for (const rings of polys) {
      if (rings.length === 0 || rings[0].length < 3) continue;
      const outer: GMap3DCenter[] = rings[0].map((p) => ({ lat: p.lat, lng: p.lng, altitude: 0 }));
      outer.push(outer[0]);
      const poly3d = new PolyCtor({
        altitudeMode: clampMode,
        fillColor: "rgba(56, 232, 255, 0.14)",
        strokeColor: "rgba(56, 232, 255, 0.92)",
        strokeWidth: 2.5,
      });
      poly3d.outerCoordinates = outer;
      map3d.append(poly3d);
      boundary3DElsRef.current.push(poly3d);
    }
  }, [searchBoundary, map3DReady]);

  // A7. Sync 3D User GPS Location
  useEffect(() => {
    user3DElsRef.current.forEach((el) => el.remove());
    user3DElsRef.current = [];
    const map3d = map3DRef.current;
    const lib = maps3DLibRef.current;
    if (!map3d || !lib || !map3DReady || !userFix) return;

    const clampMode = lib.AltitudeMode?.CLAMP_TO_GROUND ?? "CLAMP_TO_GROUND";
    if (lib.Polygon3DElement) {
      const ring = circlePolygon(userFix.lat, userFix.lon, Math.max(userFix.accuracyM, 3), 48).map(
        ([lat, lng]) => ({ lat, lng, altitude: 0 })
      );
      ring.push(ring[0]);
      const circle3d = new lib.Polygon3DElement({
        altitudeMode: clampMode,
        fillColor: "rgba(96, 165, 250, 0.18)",
        strokeColor: "rgba(96, 165, 250, 0.95)",
        strokeWidth: 2,
      });
      circle3d.outerCoordinates = ring;
      map3d.append(circle3d);
      user3DElsRef.current.push(circle3d);
    }

    const MarkerCtor = lib.Marker3DInteractiveElement ?? lib.Marker3DElement;
    if (MarkerCtor) {
      const marker = new MarkerCtor({
        position: { lat: userFix.lat, lng: userFix.lon, altitude: 0 },
        altitudeMode: clampMode,
        title: "My location",
        sizePreserved: true,
      });
      attachPin3D(marker, markerLibRef.current?.PinElement, {
        background: "#60a5fa",
        borderColor: "#ffffff",
        glyphColor: "#ffffff",
        scale: 0.85,
      });
      map3d.append(marker);
      user3DElsRef.current.push(marker);
    }
  }, [userFix, map3DReady]);

  // A8. Sync Scanned Closed Loop & #1–#3 Bore Points into 3D (so returning to 3D preserves your results)
  useEffect(() => {
    bore3DElsRef.current.forEach((el) => el.remove());
    bore3DElsRef.current = [];
    const map3d = map3DRef.current;
    const lib = maps3DLibRef.current;
    if (!map3d || !lib || !map3DReady || !scannedPolygon || scannedPolygon.length < 3) return;

    const clampMode = lib.AltitudeMode?.CLAMP_TO_GROUND ?? "CLAMP_TO_GROUND";
    const cleanPoly = orderClosedLoop(scannedPolygon);

    if (lib.Polygon3DElement) {
      const outer: GMap3DCenter[] = cleanPoly.map(([lat, lng]) => ({ lat, lng, altitude: 0 }));
      outer.push(outer[0]);
      const poly3d = new lib.Polygon3DElement({
        altitudeMode: clampMode,
        fillColor: "rgba(0, 245, 212, 0.16)",
        strokeColor: "rgba(230, 255, 251, 0.95)",
        strokeWidth: 3,
      });
      poly3d.outerCoordinates = outer;
      map3d.append(poly3d);
      bore3DElsRef.current.push(poly3d);
    }

    const MarkerCtor = lib.Marker3DInteractiveElement ?? lib.Marker3DElement;
    if (boreAnalysis && MarkerCtor) {
      const contained = boreAnalysis.recommendations.filter((z) =>
        pointInPolygon(z.lat, z.lon, cleanPoly)
      );
      contained.forEach((z) => {
        if (lib.Polygon3DElement) {
          const ring = circlePolygon(z.lat, z.lon, precisionMeters, 36).map(([lat, lng]) => ({
            lat,
            lng,
            altitude: 0,
          }));
          ring.push(ring[0]);
          const ring3d = new lib.Polygon3DElement({
            altitudeMode: clampMode,
            fillColor: "rgba(0, 245, 212, 0.26)",
            strokeColor: z.rank === 1 ? "#00f5d4" : z.rank === 2 ? "#38e8ff" : "#34d399",
            strokeWidth: 2.5,
          });
          ring3d.outerCoordinates = ring;
          map3d.append(ring3d);
          bore3DElsRef.current.push(ring3d);
        }

        const marker = new MarkerCtor({
          position: { lat: z.lat, lng: z.lon, altitude: 0 },
          altitudeMode: clampMode,
          title: `Bore Point #${z.rank}: ${z.suitabilityScore}/100 (${precisionMeters} m radius)`,
          label: `#${z.rank}`,
          sizePreserved: true,
        });
        attachPin3D(marker, markerLibRef.current?.PinElement, {
          background: z.rank === 1 ? "#00f5d4" : "#071620",
          borderColor: z.rank === 1 ? "#ffffff" : "#00f5d4",
          glyphColor: z.rank === 1 ? "#042422" : "#ffffff",
          scale: 0.95,
        });
        marker.addEventListener("gmp-click", (ev) => {
          ev.stopPropagation();
          soundFx.playChime();
          onZonePinClickRef.current(z);
        });
        map3d.append(marker);
        bore3DElsRef.current.push(marker);
      });
    }
  }, [scannedPolygon, boreAnalysis, precisionMeters, map3DReady]);

  // ============================================================================
  // B. 2D GOOGLE HYBRID BORE ENGINE (Lazy-loaded once on first 2D entry, kept alive)
  // ============================================================================
  useEffect(() => {
    if (!hasEntered2D || !hasGoogleMapsKey()) return;

    let cancelled = false;
    let rafId: number | null = null;
    const listeners: GMapListener[] = [];

    const project = (lat: number, lon: number): { x: number; y: number } | null => {
      const overlay = overlay2DRef.current;
      const gmaps = gmapsRef.current;
      if (!overlay || !gmaps) return null;
      const proj = overlay.getProjection();
      if (!proj) return null;
      const pt = proj.fromLatLngToContainerPixel(new gmaps.LatLng(lat, lon));
      if (!pt || !Number.isFinite(pt.x) || !Number.isFinite(pt.y)) return null;
      return { x: pt.x, y: pt.y };
    };

    const drawOverlay = () => {
      const svg = overlaySvgRef.current;
      const map = map2DRef.current;
      if (!svg || !map || viewModeRef.current !== "2d") return;

      const proj = overlay2DRef.current?.getProjection();
      if (!proj) return;

      const w = container2DRef.current?.clientWidth ?? window.innerWidth;
      const h = container2DRef.current?.clientHeight ?? window.innerHeight;
      const margin = 80;

      // A. Reposition all interactive DOM pins via GPU transform
      const positionPinList = (list: PinEntry[]) => {
        for (const pin of list) {
          const p = project(pin.lat, pin.lon);
          if (!p || p.x < -margin || p.x > w + margin || p.y < -margin || p.y > h + margin) {
            pin.el.style.display = "none";
          } else {
            pin.el.style.display = "";
            pin.el.style.transform = `translate3d(${p.x.toFixed(1)}px, ${p.y.toFixed(1)}px, 0) translate(-50%, -50%)`;
          }
        }
      };

      positionPinList(villagePins2DRef.current);
      positionPinList(stationPins2DRef.current);
      positionPinList(borePins2DRef.current);
      if (userDotPin2DRef.current) {
        positionPinList([userDotPin2DRef.current]);
      }

      // Reposition active village popup card if open
      const popupEl = villagePopup2DRef.current;
      const selVillage = activeVillageRef.current;
      if (popupEl && selVillage) {
        const vp = project(selVillage.lat, selVillage.lon);
        if (vp) {
          popupEl.style.display = "";
          popupEl.style.transform = `translate3d(${vp.x.toFixed(1)}px, ${(vp.y - 16).toFixed(1)}px, 0) translate(-50%, -100%)`;
        } else {
          popupEl.style.display = "none";
        }
      }

      // Reposition searched place/coordinate pin & callout
      const spEl = searchPin2DElRef.current;
      const sp = searchPinRef.current;
      if (spEl && sp) {
        const pt = project(sp.lat, sp.lon);
        if (!pt || pt.x < -margin || pt.x > w + margin || pt.y < -margin || pt.y > h + margin) {
          spEl.style.display = "none";
        } else {
          spEl.style.display = "";
          spEl.style.transform = `translate3d(${pt.x.toFixed(1)}px, ${pt.y.toFixed(1)}px, 0)`;
        }
      }

      // B. Redraw SVG layer (heatmap, 1m/5m/10m bore radius circles, closed-loop boundary, live preview)
      svg.replaceChildren();

      const isDetecting = detectModeRef.current;
      const rawPts = isDetecting
        ? selectionPointsRef.current
        : (scannedPolygonRef.current ?? selectionPointsRef.current);
      const pts = orderClosedLoop(rawPts);
      const hover = isDetecting ? hoverLatLonRef.current : null;

      if (pts.length === 0 && !hover) return;

      const projectedCorners = pts
        .map(([lat, lon]) => project(lat, lon))
        .filter((p): p is { x: number; y: number } => p !== null);

      if (projectedCorners.length !== pts.length) return;

      let loopPathD: string | null = null;
      if (projectedCorners.length >= 2) {
        loopPathD =
          projectedCorners
            .map((p, idx) => `${idx === 0 ? "M" : "L"}${p.x.toFixed(1)},${p.y.toFixed(1)}`)
            .join(" ") + (projectedCorners.length >= 3 ? " Z" : "");
      }

      // 1. ClipPath + interior tint
      if (pts.length >= 3 && loopPathD) {
        const defs = svgEl("defs", {});
        const clip = svgEl("clipPath", { id: "bore-loop-clip" });
        clip.appendChild(svgEl("path", { d: loopPathD }));
        defs.appendChild(clip);
        svg.appendChild(defs);

        svg.appendChild(
          svgEl("path", {
            d: loopPathD,
            class: isDetecting ? "loop-svg-fill loop-svg-fill-drawing" : "loop-svg-fill",
          })
        );
      }

      // 2. Clipped suitability heatmap
      const cells = clippedCellsRef.current;
      if (!isDetecting && cells.length > 0 && loopPathD) {
        const heatmapGroup = svgEl("g", { "clip-path": "url(#bore-loop-clip)", opacity: 0.44 });
        const buckets = new Map<number, string[]>();
        for (const cell of cells) {
          const nw = project(cell.maxLat, cell.minLon);
          const se = project(cell.minLat, cell.maxLon);
          if (!nw || !se) continue;
          const x0 = Math.min(nw.x, se.x);
          const x1 = Math.max(nw.x, se.x);
          const y0 = Math.min(nw.y, se.y);
          const y1 = Math.max(nw.y, se.y);
          if (x1 < -margin || x0 > w + margin || y1 < -margin || y0 > h + margin) continue;
          const subPath = `M${x0.toFixed(1)},${y0.toFixed(1)}H${x1.toFixed(1)}V${y1.toFixed(1)}H${x0.toFixed(1)}Z`;
          const arr = buckets.get(cell.bucket);
          if (arr) arr.push(subPath);
          else buckets.set(cell.bucket, [subPath]);
        }
        buckets.forEach((paths, scoreBucket) => {
          heatmapGroup.appendChild(
            svgEl("path", {
              d: paths.join(" "),
              fill: scoreToColor(scoreBucket),
            })
          );
        });
        svg.appendChild(heatmapGroup);
      }

      // 3. Exact 1 m / 5 m / 10 m surrounding area circle around each of the 3 bore points
      const activeAnalysis = boreAnalysisRef.current;
      const activePoly = scannedPolygonRef.current ? orderClosedLoop(scannedPolygonRef.current) : null;
      const selectedRadiusM = precisionMetersRef.current;
      const boreBadges: (() => void)[] = [];

      if (!isDetecting && activeAnalysis && activePoly && activePoly.length >= 3) {
        const containedZones = activeAnalysis.recommendations.filter((z) =>
          pointInPolygon(z.lat, z.lon, activePoly)
        );
        const clippedGroup = svgEl("g", loopPathD ? { "clip-path": "url(#bore-loop-clip)" } : {});
        svg.appendChild(clippedGroup);

        containedZones.forEach((z) => {
          const centerPt = project(z.lat, z.lon);
          if (!centerPt) return;
          const radiusM = selectedRadiusM;
          const rankClass = z.rank === 1 ? "rank-1" : z.rank === 2 ? "rank-2" : "rank-3";
          const ringGeo = circlePolygon(z.lat, z.lon, radiusM, 48);
          const ringPx = ringGeo
            .map(([rLat, rLon]) => project(rLat, rLon))
            .filter((p): p is { x: number; y: number } => p !== null);
          if (ringPx.length < 3) return;

          const ringD =
            ringPx.map((p, idx) => `${idx === 0 ? "M" : "L"}${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(" ") + " Z";
          const pxRadius =
            ringPx.reduce((sum, p) => sum + Math.hypot(p.x - centerPt.x, p.y - centerPt.y), 0) / ringPx.length;

          clippedGroup.appendChild(svgEl("path", { d: ringD, class: `bore-radius-fill ${rankClass}` }));
          clippedGroup.appendChild(svgEl("path", { d: ringD, class: `bore-radius-casing ${rankClass}` }));
          clippedGroup.appendChild(svgEl("path", { d: ringD, class: `bore-radius-line ${rankClass}` }));

          boreBadges.push(() => {
            if (pxRadius >= 24) {
              const edgePt = ringPx[12];
              svg.appendChild(
                svgEl("line", {
                  x1: centerPt.x.toFixed(1),
                  y1: centerPt.y.toFixed(1),
                  x2: edgePt.x.toFixed(1),
                  y2: edgePt.y.toFixed(1),
                  class: `bore-radius-spoke ${rankClass}`,
                })
              );
              appendSvgPill(
                svg,
                (centerPt.x + edgePt.x) / 2,
                centerPt.y - 12,
                `${radiusM} m`,
                `loop-svg-pill bore-radius-badge ${rankClass}`
              );
            } else {
              svg.appendChild(
                svgEl("circle", {
                  cx: centerPt.x.toFixed(1),
                  cy: centerPt.y.toFixed(1),
                  r: 23,
                  class: `bore-radius-halo ${rankClass}`,
                })
              );
              appendSvgPill(
                svg,
                centerPt.x,
                centerPt.y + 30,
                `${radiusM} m radius`,
                `loop-svg-pill bore-radius-badge ${rankClass}`
              );
            }
          });
        });
      }

      // 4. Persistent closed boundary perimeter ON TOP of heatmap & bore radius circles
      if (loopPathD) {
        svg.appendChild(
          svgEl("path", {
            d: loopPathD,
            class: isDetecting ? "loop-svg-casing" : "loop-svg-casing loop-svg-casing-scanned",
          })
        );
        svg.appendChild(
          svgEl("path", {
            d: loopPathD,
            class: isDetecting ? "loop-svg-line" : "loop-svg-line loop-svg-line-scanned",
          })
        );
      }

      // 5. Live non-crossing rubber-band preview while placing points
      if (isDetecting && hover) {
        const cursorPt = project(hover[0], hover[1]);
        if (cursorPt) {
          if (pts.length === 1) {
            const p0 = projectedCorners[0];
            const d = `M${p0.x.toFixed(1)},${p0.y.toFixed(1)} L${cursorPt.x.toFixed(1)},${cursorPt.y.toFixed(1)}`;
            svg.appendChild(svgEl("path", { d, class: "loop-svg-preview" }));
          } else if (pts.length >= 2) {
            const previewLoop = orderClosedLoop([...pts, hover]);
            const hi = previewLoop.indexOf(hover);
            if (hi >= 0) {
              const prevPt = previewLoop[(hi - 1 + previewLoop.length) % previewLoop.length];
              const nextPt = previewLoop[(hi + 1) % previewLoop.length];
              const pPrev = project(prevPt[0], prevPt[1]);
              const pNext = project(nextPt[0], nextPt[1]);
              if (pPrev) {
                svg.appendChild(
                  svgEl("path", {
                    d: `M${pPrev.x.toFixed(1)},${pPrev.y.toFixed(1)} L${cursorPt.x.toFixed(1)},${cursorPt.y.toFixed(1)}`,
                    class: "loop-svg-preview",
                  })
                );
              }
              if (pNext) {
                svg.appendChild(
                  svgEl("path", {
                    d: `M${cursorPt.x.toFixed(1)},${cursorPt.y.toFixed(1)} L${pNext.x.toFixed(1)},${pNext.y.toFixed(1)}`,
                    class: "loop-svg-preview loop-svg-preview-close",
                  })
                );
              }
            }
          }
          svg.appendChild(
            svgEl("circle", {
              cx: cursorPt.x,
              cy: cursorPt.y,
              r: 4,
              class: "loop-svg-cursor-dot",
            })
          );
          appendSvgPill(
            svg,
            cursorPt.x,
            cursorPt.y - 20,
            formatCoords(hover[0], hover[1]),
            "loop-svg-pill loop-svg-pill-cursor"
          );
        }
      }

      // 6. Edge distance labels along each drawn side
      if (pts.length >= 2) {
        const edgeCount = pts.length >= 3 ? pts.length : pts.length - 1;
        for (let i = 0; i < edgeCount; i++) {
          const a = pts[i];
          const b = pts[(i + 1) % pts.length];
          const pa = projectedCorners[i];
          const pb = projectedCorners[(i + 1) % pts.length];
          const pxLen = Math.hypot(pb.x - pa.x, pb.y - pa.y);
          if (pxLen >= 58) {
            const distM = haversineM(a[0], a[1], b[0], b[1]);
            appendSvgPill(
              svg,
              (pa.x + pb.x) / 2,
              (pa.y + pb.y) / 2,
              formatDistance(distM),
              "loop-svg-pill loop-svg-pill-dist"
            );
          }
        }
      }

      // 7. Numbered corner markers stay visible BOTH while drawing AND after scanning
      projectedCorners.forEach((pt, idx) => {
        const g = svgEl("g", { class: "loop-svg-vertex-group" });
        g.appendChild(
          svgEl("circle", {
            cx: pt.x,
            cy: pt.y,
            r: isDetecting ? 11 : 9.5,
            class: isDetecting ? "loop-svg-vertex-bg" : "loop-svg-vertex-bg loop-svg-vertex-scanned",
          })
        );
        const num = svgEl("text", {
          x: pt.x,
          y: pt.y + 3.6,
          "text-anchor": "middle",
          class: "loop-svg-vertex-num",
        });
        num.textContent = String(idx + 1);
        g.appendChild(num);
        svg.appendChild(g);
      });

      // 8. Bore point radius badges
      boreBadges.forEach((fn) => fn());

      // 9. Location + area pill pinned above the top edge of the closed loop
      if (pts.length >= 3) {
        const avgLat = pts.reduce((sum, p) => sum + p[0], 0) / pts.length;
        const avgLon = pts.reduce((sum, p) => sum + p[1], 0) / pts.length;
        const areaSqM = polygonAreaSqM(pts);
        const minY = Math.min(...projectedCorners.map((p) => p.y));
        const minX = Math.min(...projectedCorners.map((p) => p.x));
        const maxX = Math.max(...projectedCorners.map((p) => p.x));
        const badgeX = (minX + maxX) / 2;
        const badgeY = Math.max(118, minY - 22);
        appendSvgPill(
          svg,
          badgeX,
          badgeY,
          `${formatCoords(avgLat, avgLon)} · ${formatArea(areaSqM)}`,
          "loop-svg-pill loop-svg-pill-loc"
        );
      }
    };

    const scheduleDraw = () => {
      if (rafId !== null) return;
      rafId = requestAnimationFrame(() => {
        rafId = null;
        drawOverlay();
      });
    };
    scheduleDraw2DRef.current = scheduleDraw;

    loadGoogleMaps()
      .then(async (gmaps) => {
        if (cancelled || !container2DRef.current) return;
        const mapsLib = (await gmaps.importLibrary("maps")) as {
          Map?: GoogleMapsNamespace["Map"];
          OverlayView?: GoogleMapsNamespace["OverlayView"];
          Polygon?: GoogleMapsNamespace["Polygon"];
          Circle?: GoogleMapsNamespace["Circle"];
        };
        const coreLib = (await gmaps.importLibrary("core")) as {
          LatLng?: GoogleMapsNamespace["LatLng"];
          LatLngBounds?: GoogleMapsNamespace["LatLngBounds"];
        };
        if (cancelled || !container2DRef.current) return;

        const ns: GoogleMapsNamespace = {
          ...gmaps,
          Map: mapsLib.Map ?? gmaps.Map,
          OverlayView: mapsLib.OverlayView ?? gmaps.OverlayView,
          Polygon: mapsLib.Polygon ?? gmaps.Polygon,
          Circle: mapsLib.Circle ?? gmaps.Circle,
          LatLng: coreLib.LatLng ?? gmaps.LatLng,
          LatLngBounds: coreLib.LatLngBounds ?? gmaps.LatLngBounds,
        };
        gmapsRef.current = ns;

        const initialMapType =
          baseLayer === "streets" ? "roadmap" : showLabels ? "hybrid" : "satellite";

        // Start 2D at the exact spot the user was looking at in 3D (zoomed in smoothly if entering Detect Bore Zone)
        const cam = sharedCameraRef.current;
        const startZoom = detectModeRef.current && cam.zoom < 8 ? 11 : Math.max(3, cam.zoom);
        const startLat = detectModeRef.current && cam.zoom < 8 ? 17.42 : cam.lat;
        const startLng = detectModeRef.current && cam.zoom < 8 ? 78.48 : cam.lng;

        const map = new ns.Map(container2DRef.current, {
          center: { lat: startLat, lng: startLng },
          zoom: startZoom,
          minZoom: 2,
          maxZoom: 21,
          mapTypeId: initialMapType,
          tilt: 0,
          disableDefaultUI: true,
          gestureHandling: "greedy",
          clickableIcons: !detectModeRef.current,
          isFractionalZoomEnabled: true,
          backgroundColor: "#040a16",
        });
        map2DRef.current = map;

        const overlay = new ns.OverlayView();
        overlay.onAdd = () => {
          scheduleDraw();
        };
        overlay.draw = () => {
          drawOverlay();
        };
        overlay.onRemove = () => {};
        overlay.setMap(map);
        overlay2DRef.current = overlay;

        const syncFrom2D = () => {
          if (viewModeRef.current !== "2d") return;
          const c = map.getCenter();
          const z = map.getZoom();
          if (c && typeof z === "number" && Number.isFinite(z)) {
            sharedCameraRef.current = {
              lat: c.lat(),
              lng: c.lng(),
              zoom: z,
              range: zoomToRange3D(z, c.lat()),
            };
          }
          scheduleDraw();
        };

        listeners.push(
          map.addListener("bounds_changed", scheduleDraw),
          map.addListener("center_changed", syncFrom2D),
          map.addListener("zoom_changed", syncFrom2D),
          map.addListener("idle", syncFrom2D),
          map.addListener("mousemove", (ev: unknown) => {
            if (!detectModeRef.current) return;
            const mEv = ev as GMapMouseEvent;
            if (!mEv.latLng) return;
            hoverLatLonRef.current = [mEv.latLng.lat(), mEv.latLng.lng()];
            scheduleDraw();
          }),
          map.addListener("mouseout", () => {
            if (hoverLatLonRef.current) {
              hoverLatLonRef.current = null;
              scheduleDraw();
            }
          }),
          map.addListener("click", (ev: unknown) => {
            const mEv = ev as GMapMouseEvent;
            if (!detectModeRef.current) {
              setActiveVillage(null);
              return;
            }
            if (!mEv.latLng) return;
            soundFx.playPop();
            onMapTapRef.current(mEv.latLng.lat(), mEv.latLng.lng());
          })
        );

        const onWindowResize = () => scheduleDraw();
        window.addEventListener("resize", onWindowResize);
        listeners.push({ remove: () => window.removeEventListener("resize", onWindowResize) });

        setLoadError(null);
        setMap2DReady(true);
        scheduleDraw();
      })
      .catch((err) => {
        if (cancelled) return;
        setLoadError(err instanceof Error ? err.message : "Failed to initialize Google Maps 2D.");
      });

    return () => {
      cancelled = true;
      if (rafId !== null) cancelAnimationFrame(rafId);
      listeners.forEach((l) => l.remove());
      searchPolygons2DRef.current.forEach((p) => p.setMap(null));
      searchPolygons2DRef.current = [];
      userCircle2DRef.current?.setMap(null);
      userCircle2DRef.current = null;
      overlay2DRef.current?.setMap(null);
      overlay2DRef.current = null;
      map2DRef.current = null;
      setMap2DReady(false);
    };
  }, [hasEntered2D]);

  // B2. Sync 2D Map Type
  useEffect(() => {
    const map = map2DRef.current;
    if (!map) return;
    const nextType = baseLayer === "streets" ? "roadmap" : showLabels ? "hybrid" : "satellite";
    map.setMapTypeId(nextType);
  }, [baseLayer, showLabels, map2DReady]);

  // B3. Sync Detect Mode cursor, clickableIcons & initial zoom-in in 2D
  useEffect(() => {
    const map = map2DRef.current;
    if (!map) return;
    map.setOptions({
      draggableCursor: detectMode ? "crosshair" : undefined,
      clickableIcons: !detectMode,
    });
    if (detectMode) {
      setActiveVillage(null);
      const z = map.getZoom() ?? 7;
      if (z < 8) {
        map.panTo({ lat: 17.42, lng: 78.48 });
        map.setZoom(11);
      }
    } else {
      hoverLatLonRef.current = null;
    }
    scheduleDraw2DRef.current();
  }, [detectMode, map2DReady]);

  // B4. Sync 2D Station Markers
  useEffect(() => {
    const layer = pinsLayerRef.current;
    stationPins2DRef.current.forEach((p) => p.el.remove());
    stationPins2DRef.current = [];
    if (!layer || !map2DReady) return;

    stations.forEach((s) => {
      const alertSev = stationAlertSeverity?.[s.id];
      const depthSt = levelStatus(
        s.latestWaterLevelMeters,
        s.warningThresholdMeters,
        s.criticalThresholdMeters
      );
      const status =
        alertSev === "CRITICAL" || depthSt === "CRITICAL"
          ? "critical"
          : alertSev === "WARNING" || depthSt === "WARNING"
            ? "warning"
            : "normal";

      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = `gm-pin gm-station-pin st-${status}`;
      btn.title = `${s.stationCode} · ${s.name}`;
      btn.setAttribute("aria-label", `Station ${s.stationCode} ${s.name}`);
      btn.addEventListener("click", (ev) => {
        if (detectModeRef.current) return;
        ev.stopPropagation();
        setActiveVillage(null);
        soundFx.playChime();
        onStationClickRef.current(s.id);
      });
      layer.appendChild(btn);
      stationPins2DRef.current.push({ el: btn, lat: s.latitude, lon: s.longitude });
    });

    scheduleDraw2DRef.current();
  }, [stations, stationAlertSeverity, map2DReady]);

  // B5. Sync 2D Village Well Markers
  useEffect(() => {
    const layer = pinsLayerRef.current;
    villagePins2DRef.current.forEach((p) => p.el.remove());
    villagePins2DRef.current = [];
    if (!layer || !map2DReady || !showVillages) {
      if (!showVillages) setActiveVillage(null);
      scheduleDraw2DRef.current();
      return;
    }

    villages.forEach((v) => {
      const cls = depthClass(v.depthM);
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = `gm-pin gm-village-pin depth-${cls}`;
      btn.title = `${v.name} (${v.depthM} m)`;
      btn.setAttribute("aria-label", `Village well ${v.name}, ${v.mandal}`);
      btn.addEventListener("click", (ev) => {
        if (detectModeRef.current) return;
        ev.stopPropagation();
        soundFx.playPop();
        setActiveVillage(v);
      });
      layer.appendChild(btn);
      villagePins2DRef.current.push({ el: btn, lat: v.lat, lon: v.lon });
    });

    scheduleDraw2DRef.current();
  }, [villages, showVillages, map2DReady]);

  // B6. Sync 2D Administrative Boundary Polygons
  useEffect(() => {
    searchPolygons2DRef.current.forEach((p) => p.setMap(null));
    searchPolygons2DRef.current = [];
    const map = map2DRef.current;
    const gmaps = gmapsRef.current;
    if (!map || !gmaps || !searchBoundary || !map2DReady) return;

    const polys = geoJsonToGooglePaths(searchBoundary);
    for (const rings of polys) {
      const poly = new gmaps.Polygon({
        paths: rings,
        strokeColor: "#38e8ff",
        strokeOpacity: 0.9,
        strokeWeight: 2.4,
        fillColor: "#38e8ff",
        fillOpacity: 0.12,
        clickable: false,
        map,
      });
      searchPolygons2DRef.current.push(poly);
    }
  }, [searchBoundary, map2DReady]);

  // B7. Sync 2D User GPS Location
  useEffect(() => {
    const map = map2DRef.current;
    const gmaps = gmapsRef.current;
    const layer = pinsLayerRef.current;

    if (!userFix || !map || !gmaps || !layer || !map2DReady) {
      userCircle2DRef.current?.setMap(null);
      userCircle2DRef.current = null;
      userDotPin2DRef.current?.el.remove();
      userDotPin2DRef.current = null;
      return;
    }

    const center = { lat: userFix.lat, lng: userFix.lon };
    const radius = Math.max(userFix.accuracyM, 3);
    if (!userCircle2DRef.current) {
      userCircle2DRef.current = new gmaps.Circle({
        map,
        center,
        radius,
        strokeColor: "#60a5fa",
        strokeOpacity: 0.9,
        strokeWeight: 1.6,
        fillColor: "#60a5fa",
        fillOpacity: 0.16,
        clickable: false,
      });
    } else {
      userCircle2DRef.current.setCenter(center);
      userCircle2DRef.current.setRadius(radius);
    }

    if (!userDotPin2DRef.current) {
      const dot = document.createElement("div");
      dot.className = "gm-pin user-dot";
      dot.style.pointerEvents = "none";
      layer.appendChild(dot);
      userDotPin2DRef.current = { el: dot, lat: userFix.lat, lon: userFix.lon };
    } else {
      userDotPin2DRef.current.lat = userFix.lat;
      userDotPin2DRef.current.lon = userFix.lon;
    }

    scheduleDraw2DRef.current();
  }, [userFix, map2DReady]);

  // B8. Sync 2D Bore Target Pins (#1, #2, #3 strictly inside closed loop)
  useEffect(() => {
    const layer = pinsLayerRef.current;
    borePins2DRef.current.forEach((p) => p.el.remove());
    borePins2DRef.current = [];
    if (!layer || !map2DReady || !boreAnalysis || !scannedPolygon || scannedPolygon.length < 3) {
      scheduleDraw2DRef.current();
      return;
    }

    const cleanPolygon = orderClosedLoop(scannedPolygon);
    const containedZones = boreAnalysis.recommendations.filter((z) =>
      pointInPolygon(z.lat, z.lon, cleanPolygon)
    );

    containedZones.forEach((z) => {
      const pinEl = document.createElement("button");
      pinEl.type = "button";
      pinEl.className = z.rank === 1 ? "gm-pin bore-pin bore-pin-top" : "gm-pin bore-pin";
      pinEl.textContent = `#${z.rank}`;
      pinEl.title = `Bore Point #${z.rank}: ${z.suitabilityScore}/100 (${z.grade}) · ${precisionMeters} m surrounding radius`;
      pinEl.setAttribute(
        "aria-label",
        `Inspect candidate bore point ${z.rank}, ${z.grade}, score ${z.suitabilityScore} of 100`
      );
      pinEl.addEventListener("click", (ev) => {
        ev.stopPropagation();
        soundFx.playChime();
        onZonePinClickRef.current(z);
      });
      layer.appendChild(pinEl);
      borePins2DRef.current.push({ el: pinEl, lat: z.lat, lon: z.lon });
    });

    scheduleDraw2DRef.current();
  }, [boreAnalysis, scannedPolygon, precisionMeters, map2DReady]);

  // B9. Redraw 2D SVG overlay whenever relevant state changes
  useEffect(() => {
    scheduleDraw2DRef.current();
  }, [viewMode, selectionPoints, scannedPolygon, detectMode, boreAnalysis, precisionMeters, activeVillage, searchPin, map2DReady]);

  // ============================================================================
  // C. SEAMLESS 3D <-> 2D CAMERA HANDOFF (Zero extra map loads)
  // ============================================================================
  useEffect(() => {
    const prev = prevViewModeRef.current;
    prevViewModeRef.current = viewMode;
    if (prev === viewMode) return;

    const cam = sharedCameraRef.current;
    if (viewMode === "2d" && map2DRef.current) {
      const targetZoom = detectModeRef.current && cam.zoom < 8 ? 11 : Math.max(3, cam.zoom);
      const targetLat = detectModeRef.current && cam.zoom < 8 ? 17.42 : cam.lat;
      const targetLng = detectModeRef.current && cam.zoom < 8 ? 78.48 : cam.lng;
      map2DRef.current.setCenter({ lat: targetLat, lng: targetLng });
      map2DRef.current.setZoom(targetZoom);
      scheduleDraw2DRef.current();
    } else if (viewMode === "3d" && map3DRef.current) {
      const targetRange = zoomToRange3D(cam.zoom, cam.lat);
      const endCamera = {
        center: { lat: cam.lat, lng: cam.lng, altitude: 0 },
        range: targetRange,
        tilt: cam.zoom >= 12 ? 32 : 0,
        heading: 0,
      };
      if (map3DRef.current.flyCameraTo) {
        map3DRef.current.flyCameraTo({ endCamera, durationMillis: 650 });
      } else {
        map3DRef.current.center = endCamera.center;
        map3DRef.current.range = endCamera.range;
        map3DRef.current.tilt = endCamera.tilt;
      }
    }
  }, [viewMode, map2DReady, map3DReady]);

  // ============================================================================
  // D. PROGRAMMATIC FLY-TO & FIT-BOUNDS COMMANDS (Synced to Active Engine)
  // ============================================================================
  useEffect(() => {
    if (!cameraTarget) return;
    const isFresh = cameraTarget.nonce !== lastCameraNonceRef.current;
    const targetReady = viewMode === "3d" ? map3DReady : map2DReady;
    if (!targetReady) return;
    if (!isFresh && viewMode === prevViewModeRef.current) return;
    lastCameraNonceRef.current = cameraTarget.nonce;

    if (cameraTarget.kind === "fly") {
      const [lng, lat] = cameraTarget.center;
      const zoom = cameraTarget.zoom;
      const range = zoomToRange3D(zoom, lat);
      sharedCameraRef.current = { lat, lng, zoom: Math.max(2.5, zoom), range };

      if (viewMode === "3d" && map3DRef.current) {
        const endCamera = {
          center: { lat, lng, altitude: 0 },
          range,
          tilt: zoom <= 4 ? 0 : zoom >= 12 ? 38 : 18,
          heading: 0,
        };
        if (map3DRef.current.flyCameraTo) {
          map3DRef.current.flyCameraTo({ endCamera, durationMillis: 1200 });
        } else {
          map3DRef.current.center = endCamera.center;
          map3DRef.current.range = endCamera.range;
          map3DRef.current.tilt = endCamera.tilt;
        }
      } else if (map2DRef.current) {
        map2DRef.current.panTo({ lat, lng });
        map2DRef.current.setZoom(Math.max(2.5, Math.min(21, zoom)));
        scheduleDraw2DRef.current();
      }
    } else {
      const [[west, south], [east, north]] = cameraTarget.bounds;
      const cam3 = boundsToCamera3D(cameraTarget.bounds);
      sharedCameraRef.current = {
        lat: cam3.lat,
        lng: cam3.lng,
        range: cam3.range,
        zoom: rangeToZoom2D(cam3.range, cam3.lat),
      };

      if (viewMode === "3d" && map3DRef.current) {
        const endCamera = {
          center: { lat: cam3.lat, lng: cam3.lng, altitude: 0 },
          range: cam3.range,
          tilt: cam3.range < 120_000 ? 30 : 0,
          heading: 0,
        };
        if (map3DRef.current.flyCameraTo) {
          map3DRef.current.flyCameraTo({ endCamera, durationMillis: 1200 });
        } else {
          map3DRef.current.center = endCamera.center;
          map3DRef.current.range = endCamera.range;
          map3DRef.current.tilt = endCamera.tilt;
        }
      } else if (map2DRef.current) {
        map2DRef.current.fitBounds({ south, north, west, east }, 70);
        scheduleDraw2DRef.current();
      }
    }
  }, [cameraTarget, viewMode, map3DReady, map2DReady]);

  const missingKey = !hasGoogleMapsKey();
  const is2D = viewMode === "2d";
  const activeVillageClass = activeVillage ? depthClass(activeVillage.depthM) : "moderate";
  const activeVillageBand =
    activeVillageClass === "shallow" ? "Shallow" : activeVillageClass === "deep" ? "Deep" : "Moderate";

  return (
    <>
      {/* 3D Google Earth Globe Stage (mounted by default, hidden when 2D Bore Mode is active) */}
      <div
        id="globe-3d-map"
        ref={container3DRef}
        className={is2D ? "map-stage-hidden" : ""}
        aria-label="Interactive 3D Google Earth Globe"
        aria-hidden={is2D}
      />

      {/* 2D Google Hybrid Bore Stage (lazy-mounted on first 2D switch, then kept alive for 0 extra loads) */}
      <div
        id="globe-map"
        ref={container2DRef}
        className={!is2D ? "map-stage-hidden" : ""}
        aria-label="Interactive 2D Google Hybrid Map"
        aria-hidden={!is2D}
      />
      <svg
        ref={overlaySvgRef}
        className={`selection-loop-overlay${!is2D ? " map-stage-hidden" : ""}`}
        aria-hidden="true"
      />
      <div
        ref={pinsLayerRef}
        className={`map-pins-layer${detectMode ? " is-detecting" : ""}${!is2D ? " map-stage-hidden" : ""}`}
        aria-label="Map markers"
        aria-hidden={!is2D}
      />

      {/* 2D Pixel-Locked Dropped Search Pin */}
      {is2D && searchPin && (
        <div
          ref={searchPin2DElRef}
          className={`gm-search-pin-anchor${detectMode ? " is-detecting" : ""}`}
          aria-label={`Pinned location ${searchPin.title}`}
        >
          <div className="gm-search-pin-card">
            <div className="gm-search-pin-head">
              <strong>{searchPin.title}</strong>
              {onClearSearchPin && (
                <button
                  type="button"
                  className="gm-popup-close"
                  aria-label="Remove search pin"
                  onClick={(ev) => {
                    ev.stopPropagation();
                    soundFx.playPop();
                    onClearSearchPin();
                  }}
                >
                  ×
                </button>
              )}
            </div>
            {searchPin.subtitle && <div className="gm-search-pin-sub">{searchPin.subtitle}</div>}
            <div className="gm-search-pin-coords">{formatCoords(searchPin.lat, searchPin.lon)}</div>
          </div>
          <div className="gm-search-teardrop" aria-hidden="true">
            <svg viewBox="0 0 28 38" width="28" height="38">
              <path
                d="M14 1C6.82 1 1 6.82 1 14c0 9.4 11.45 21.3 12.28 22.14a1 1 0 0 0 1.44 0C15.55 35.3 27 23.4 27 14 27 6.82 21.18 1 14 1Z"
                fill="#ef4444"
                stroke="#ffffff"
                strokeWidth="2"
              />
              <circle cx="14" cy="14" r="4.8" fill="#ffffff" />
            </svg>
          </div>
        </div>
      )}

      {/* 3D Compact Floating Callout for Pinned Search Coordinates / Place */}
      {!is2D && searchPin && !activeVillage && (
        <div className="gm-3d-floating-card" role="status" aria-label={`Pinned location ${searchPin.title}`}>
          <div className="gm-search-pin-head">
            <span className="gm-3d-pin-dot" aria-hidden="true" />
            <strong>{searchPin.title}</strong>
            {onClearSearchPin && (
              <button
                type="button"
                className="gm-popup-close"
                aria-label="Remove search pin"
                onClick={() => {
                  soundFx.playPop();
                  onClearSearchPin();
                }}
              >
                ×
              </button>
            )}
          </div>
          {searchPin.subtitle && <div className="gm-search-pin-sub">{searchPin.subtitle}</div>}
          <div className="gm-search-pin-coords">{formatCoords(searchPin.lat, searchPin.lon)}</div>
        </div>
      )}

      {/* Village Well Popup (Pixel-locked in 2D; neatly docked bottom-left in 3D) */}
      {activeVillage && (
        <div
          ref={is2D ? villagePopup2DRef : undefined}
          className={is2D ? "gm-village-popup-wrap" : "gm-3d-floating-card gm-3d-village-card"}
          role="dialog"
          aria-label={`Village well ${activeVillage.name}`}
        >
          <div className="village-popup">
            <div className="village-popup-head">
              <strong>{activeVillage.name}</strong>
              <span className={`depth-chip depth-${activeVillageClass}`}>{activeVillageBand}</span>
              <button
                type="button"
                className="gm-popup-close"
                aria-label="Close village popup"
                onClick={() => setActiveVillage(null)}
              >
                ×
              </button>
            </div>
            <div className="village-place">
              {activeVillage.mandal}, {activeVillage.district}
            </div>
            <dl>
              <dt>Depth</dt>
              <dd>{activeVillage.depthM} m</dd>
              <dt>Pre-monsoon</dt>
              <dd>{activeVillage.preMonsoonDepthM} m</dd>
              <dt>Yield</dt>
              <dd>{activeVillage.yieldLps} LPS</dd>
              <dt>Formation</dt>
              <dd>{activeVillage.formation}</dd>
              <dt>Flow</dt>
              <dd>{activeVillage.flowDirection}</dd>
            </dl>
            <div className="popup-note">Unverified values from the APK. Indicative only.</div>
          </div>
        </div>
      )}

      {(missingKey || loadError || authError) && (
        <div className="gm-setup-banner" role="alert">
          <span className="code-badge">GOOGLE MAPS SETUP</span>
          <h3>
            {missingKey
              ? "Add your free Google Maps key"
              : authError
                ? "Google Maps key rejected or daily demo quota reached"
                : "Could not load Google Maps"}
          </h3>
          <p>
            {missingKey
              ? "Get a free no-card Maps Demo Key (100 requests/day) from Google, then paste it into frontend/.env.local and restart Vite:"
              : authError
                ? "Check your VITE_GOOGLE_MAPS_API_KEY restrictions in Google Cloud Console (allow http://localhost:5173/*) or wait for the daily Maps Demo Key reset."
                : loadError}
          </p>
          <code>VITE_GOOGLE_MAPS_API_KEY=your_key_here</code>
          <div className="gm-setup-actions">
            <a
              className="glass-btn action-sm primary-btn link-btn"
              href="https://developers.google.com/maps/demo-key"
              target="_blank"
              rel="noopener noreferrer"
            >
              Get Free Maps Demo Key (No Card)
            </a>
          </div>
        </div>
      )}
    </>
  );
}
