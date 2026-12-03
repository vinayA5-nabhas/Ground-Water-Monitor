import { useEffect, useRef } from "react";
import * as maplibregl from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import { circlePolygon, depthClass, escapeHtml, levelStatus, pointInPolygon } from "../domain";
import type { GpsFix } from "../location";
import { soundFx } from "../soundFx";
import type {
  BoreAnalysisResponse,
  BoundsBox,
  CameraTarget,
  CandidateZone,
  GeoJsonBoundary,
  Station,
  VillageWell,
} from "../types";

const ESRI_SATELLITE =
  "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}";
const ESRI_BOUNDARIES_PLACES =
  "https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}";
const ESRI_TRANSPORTATION =
  "https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Transportation/MapServer/tile/{z}/{y}/{x}";
const OSM_STREETS = "https://tile.openstreetmap.org/{z}/{x}/{y}.png";

type GeoDataArg = Parameters<maplibregl.GeoJSONSource["setData"]>[0];

/** Popup body for a village well. The values come from unverified data, so the popup says so. */
function villagePopupHtml(p: Record<string, unknown>): string {
  const s = (v: unknown) => escapeHtml(String(v ?? "—"));
  const cls = String(p.depthClass ?? "moderate");
  const bandLabel = cls === "shallow" ? "Shallow" : cls === "deep" ? "Deep" : "Moderate";
  return (
    `<div class="village-popup">` +
    `<div class="village-popup-head"><strong>${s(p.name)}</strong>` +
    `<span class="depth-chip depth-${escapeHtml(cls)}">${bandLabel}</span></div>` +
    `<div class="village-place">${s(p.mandal)}, ${s(p.district)}</div>` +
    `<dl><dt>Depth</dt><dd>${s(p.depthM)} m</dd>` +
    `<dt>Pre-monsoon</dt><dd>${s(p.preMonsoonDepthM)} m</dd>` +
    `<dt>Yield</dt><dd>${s(p.yieldLps)} LPS</dd>` +
    `<dt>Formation</dt><dd>${s(p.formation)}</dd>` +
    `<dt>Flow</dt><dd>${s(p.flowDirection)}</dd></dl>` +
    `<div class="popup-note">Unverified values from the APK. Indicative only.</div></div>`
  );
}

function cellPolygonFeature(minLon: number, maxLon: number, minLat: number, maxLat: number, score: number): object {
  return {
    type: "Feature",
    properties: { score },
    geometry: {
      type: "Polygon",
      coordinates: [
        [
          [minLon, minLat],
          [maxLon, minLat],
          [maxLon, maxLat],
          [minLon, maxLat],
          [minLon, minLat],
        ],
      ],
    },
  };
}

/** Keeps rendered heatmap cells strictly inside the drawn land boundary without affecting box scans. */
function buildClippedHeatmapFeatures(analysis: BoreAnalysisResponse, polygon: [number, number][]): object[] {
  const halfLat = analysis.cellLatStep / 2;
  const halfLon = analysis.cellLonStep / 2;
  const sub = 4;
  const features: object[] = [];

  for (const cell of analysis.heatmapCells) {
    const minLat = cell.lat - halfLat;
    const maxLat = cell.lat + halfLat;
    const minLon = cell.lon - halfLon;
    const maxLon = cell.lon + halfLon;

    const allInside =
      pointInPolygon(minLat, minLon, polygon) &&
      pointInPolygon(minLat, maxLon, polygon) &&
      pointInPolygon(maxLat, maxLon, polygon) &&
      pointInPolygon(maxLat, minLon, polygon);

    if (allInside) {
      features.push(cellPolygonFeature(minLon, maxLon, minLat, maxLat, cell.score));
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
          features.push(cellPolygonFeature(sMinLon, sMaxLon, sMinLat, sMaxLat, cell.score));
        }
      }
    }
  }
  return features;
}

interface GlobeCanvasProps {
  stations: Station[];
  stationAlertSeverity?: Record<number, "CRITICAL" | "WARNING">;
  baseLayer: "satellite" | "streets";
  showLabels: boolean;
  detectMode: boolean;
  searchBoundary: GeoJsonBoundary | null;
  boreAnalysis: BoreAnalysisResponse | null;
  cameraTarget: CameraTarget | null;
  onStationClick: (stationId: number) => void;
  onAreaSelected: (box: BoundsBox) => void;
  onZonePinClick: (zone: CandidateZone) => void;
  boundaryMode: boolean;
  boundaryPoints: [number, number][];
  scannedBoundary?: [number, number][] | null;
  onBoundaryTap: (lat: number, lon: number) => void;
  userFix: GpsFix | null;
  villages: VillageWell[];
  showVillages: boolean;
}

export function GlobeCanvas({
  stations,
  stationAlertSeverity,
  baseLayer,
  showLabels,
  detectMode,
  searchBoundary,
  boreAnalysis,
  cameraTarget,
  onStationClick,
  onAreaSelected,
  onZonePinClick,
  boundaryMode,
  boundaryPoints,
  scannedBoundary = null,
  onBoundaryTap,
  userFix,
  villages,
  showVillages,
}: GlobeCanvasProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const styleReadyRef = useRef(false);
  const markersRef = useRef<maplibregl.Marker[]>([]);
  const boundaryMarkersRef = useRef<maplibregl.Marker[]>([]);
  const stopSpinRef = useRef<() => void>(() => {});

  // Keep latest callbacks/flags accessible inside DOM event listeners
  const detectModeRef = useRef(detectMode);
  detectModeRef.current = detectMode;
  const onStationClickRef = useRef(onStationClick);
  onStationClickRef.current = onStationClick;
  const onAreaSelectedRef = useRef(onAreaSelected);
  onAreaSelectedRef.current = onAreaSelected;
  const onZonePinClickRef = useRef(onZonePinClick);
  onZonePinClickRef.current = onZonePinClick;
  const boundaryModeRef = useRef(boundaryMode);
  boundaryModeRef.current = boundaryMode;
  const onBoundaryTapRef = useRef(onBoundaryTap);
  onBoundaryTapRef.current = onBoundaryTap;
  const userMarkerRef = useRef<maplibregl.Marker | null>(null);

  // The selection rectangle is positioned imperatively. Driving it through React state would
  // re-render the whole globe component on every pointer move.
  const dragBoxRef = useRef<HTMLDivElement>(null);

  // 1. Initialize 3D Globe, Layers, Spin Physics & Drag-Box Listener once
  useEffect(() => {
    if (!containerRef.current) return;

    const map = new maplibregl.Map({
      container: containerRef.current,
      center: [78.6, 17.6],
      zoom: 1.8,
      minZoom: 0.8,
      maxZoom: 18,
      dragRotate: false,
      canvasContextAttributes: { antialias: true, alpha: true },
      style: {
        version: 8,
        sources: {
          satellite: {
            type: "raster",
            tiles: [ESRI_SATELLITE],
            tileSize: 256,
            maxzoom: 18,
            attribution: "Esri World Imagery",
          },
          streets: {
            type: "raster",
            tiles: [OSM_STREETS],
            tileSize: 256,
            maxzoom: 19,
            attribution: "© OpenStreetMap contributors",
          },
          transportation: {
            type: "raster",
            tiles: [ESRI_TRANSPORTATION],
            tileSize: 256,
            maxzoom: 18,
          },
          boundariesPlaces: {
            type: "raster",
            tiles: [ESRI_BOUNDARIES_PLACES],
            tileSize: 256,
            maxzoom: 18,
            attribution: "Esri Boundaries & Places",
          },
        },
        layers: [
          { id: "satellite-layer", type: "raster", source: "satellite" },
          { id: "streets-layer", type: "raster", source: "streets", layout: { visibility: "none" } },
          {
            id: "transportation-layer",
            type: "raster",
            source: "transportation",
            minzoom: 8,
            paint: { "raster-opacity": 0.78 },
          },
          {
            id: "boundaries-places-layer",
            type: "raster",
            source: "boundariesPlaces",
            paint: { "raster-opacity": 0.96 },
          },
        ],
      },
    });

    mapRef.current = map;

    const restoreDefaultCursor = () => {
      map.getCanvas().style.cursor = detectModeRef.current || boundaryModeRef.current ? "crosshair" : "";
    };

    map.on("style.load", () => {
      map.setProjection({ type: "globe" });
      map.setSky({
        "atmosphere-blend": ["interpolate", ["linear"], ["zoom"], 0, 1, 5, 1, 7, 0],
      });

      const emptyFc = { type: "FeatureCollection", features: [] } as unknown as GeoDataArg;

      // Searched administrative boundary polygon
      map.addSource("search-boundary", { type: "geojson", data: emptyFc });
      map.addLayer({
        id: "search-boundary-fill",
        type: "fill",
        source: "search-boundary",
        paint: { "fill-color": "#38e8ff", "fill-opacity": 0.12 },
      });
      map.addLayer({
        id: "search-boundary-line",
        type: "line",
        source: "search-boundary",
        paint: { "line-color": "#38e8ff", "line-width": 2.4, "line-opacity": 0.9 },
      });

      // Bore suitability heatmap + selected bounding box
      map.addSource("bore-heatmap", { type: "geojson", data: emptyFc });
      map.addLayer({
        id: "bore-heatmap-fill",
        type: "fill",
        source: "bore-heatmap",
        paint: {
          "fill-color": [
            "interpolate",
            ["linear"],
            ["get", "score"],
            30,
            "#ff4d6d",
            46,
            "#ffb703",
            62,
            "#a3e635",
            78,
            "#10b981",
            92,
            "#00f5d4",
          ],
          "fill-opacity": 0.44,
        },
      });
      map.addSource("bore-bounds", { type: "geojson", data: emptyFc });
      map.addLayer({
        id: "bore-bounds-line",
        type: "line",
        source: "bore-bounds",
        paint: { "line-color": "#00f5d4", "line-width": 2, "line-dasharray": [3, 2] },
      });

      // Telemetry station markers + anomaly status halos on top
      map.addSource("stations", { type: "geojson", data: emptyFc });
      map.addLayer({
        id: "stations-anomaly-ring",
        type: "circle",
        source: "stations",
        paint: {
          "circle-radius": [
            "interpolate",
            ["linear"],
            ["zoom"],
            1,
            ["match", ["get", "status"], "CRITICAL", 12, "WARNING", 10, 0],
            8,
            ["match", ["get", "status"], "CRITICAL", 18, "WARNING", 15, 0],
          ],
          "circle-color": "rgba(0, 0, 0, 0)",
          "circle-stroke-width": ["match", ["get", "status"], "CRITICAL", 2.4, "WARNING", 1.8, 0],
          "circle-stroke-color": [
            "match",
            ["get", "status"],
            "CRITICAL",
            "#fb7185",
            "WARNING",
            "#fbbf24",
            "rgba(0,0,0,0)",
          ],
          "circle-stroke-opacity": 0.9,
        },
      });
      map.addLayer({
        id: "stations-glow",
        type: "circle",
        source: "stations",
        paint: {
          "circle-radius": ["interpolate", ["linear"], ["zoom"], 1, 8, 8, 15],
          "circle-color": [
            "match",
            ["get", "status"],
            "CRITICAL",
            "#fb7185",
            "WARNING",
            "#fbbf24",
            "#38e8ff",
          ],
          "circle-opacity": 0.34,
          "circle-blur": 0.85,
        },
      });
      map.addLayer({
        id: "stations-core",
        type: "circle",
        source: "stations",
        paint: {
          "circle-radius": ["interpolate", ["linear"], ["zoom"], 1, 3.8, 8, 6.8],
          "circle-color": [
            "match",
            ["get", "status"],
            "CRITICAL",
            "#fb7185",
            "WARNING",
            "#fbbf24",
            "#8af5ff",
          ],
          "circle-stroke-width": 1.6,
          "circle-stroke-color": "#ffffff",
        },
      });

      map.on("mouseenter", "stations-core", () => {
        if (!detectModeRef.current && !boundaryModeRef.current) {
          map.getCanvas().style.cursor = "pointer";
        }
      });
      map.on("mouseleave", "stations-core", restoreDefaultCursor);
      map.on("click", "stations-core", (e: maplibregl.MapLayerMouseEvent) => {
        if (detectModeRef.current || boundaryModeRef.current) return;
        const feat = e.features?.[0];
        if (!feat) return;
        soundFx.playChime();
        onStationClickRef.current(Number(feat.properties.id));
      });

      // Village wells, coloured by depth band
      map.addSource("villages", { type: "geojson", data: emptyFc });
      map.addLayer({
        id: "village-points",
        type: "circle",
        source: "villages",
        paint: {
          "circle-radius": ["interpolate", ["linear"], ["zoom"], 5, 4, 11, 6],
          "circle-stroke-width": 1.5,
          "circle-stroke-color": "#08101c",
          "circle-color": [
            "match",
            ["get", "depthClass"],
            "shallow",
            "#34d399",
            "moderate",
            "#fbbf24",
            "deep",
            "#fb7185",
            "#94a3b8",
          ],
        },
      });

      // The user's location: accuracy circle here, the blue dot is a DOM marker
      map.addSource("user-accuracy", { type: "geojson", data: emptyFc });
      map.addLayer({
        id: "user-accuracy-fill",
        type: "fill",
        source: "user-accuracy",
        paint: { "fill-color": "#60a5fa", "fill-opacity": 0.16 },
      });
      map.addLayer({
        id: "user-accuracy-line",
        type: "line",
        source: "user-accuracy",
        paint: { "line-color": "#60a5fa", "line-width": 1.6 },
      });

      // Land boundary being drawn, or the boundary of the last boundary scan.
      // Dedicated unfiltered sources ensure corners, lines, and area render reliably at all zooms.
      map.addSource("boundary-fill-src", { type: "geojson", data: emptyFc, tolerance: 0 });
      map.addSource("boundary-line-src", { type: "geojson", data: emptyFc, tolerance: 0 });
      map.addSource("boundary-closing-src", { type: "geojson", data: emptyFc, tolerance: 0 });
      map.addSource("boundary-points-src", { type: "geojson", data: emptyFc, tolerance: 0 });

      map.addLayer({
        id: "boundary-fill",
        type: "fill",
        source: "boundary-fill-src",
        paint: { "fill-color": "#38e8ff", "fill-opacity": 0.16 },
      });
      map.addLayer({
        id: "boundary-line-casing",
        type: "line",
        source: "boundary-line-src",
        layout: { "line-join": "round", "line-cap": "round" },
        paint: { "line-color": "#08101c", "line-width": 5, "line-opacity": 0.8 },
      });
      map.addLayer({
        id: "boundary-line",
        type: "line",
        source: "boundary-line-src",
        layout: { "line-join": "round", "line-cap": "round" },
        paint: { "line-color": "#38e8ff", "line-width": 2.8, "line-opacity": 1 },
      });
      map.addLayer({
        id: "boundary-closing-line",
        type: "line",
        source: "boundary-closing-src",
        layout: { "line-join": "round", "line-cap": "round" },
        paint: { "line-color": "#38e8ff", "line-width": 2.2, "line-dasharray": [2, 2], "line-opacity": 0.85 },
      });
      map.addLayer({
        id: "boundary-vertices-halo",
        type: "circle",
        source: "boundary-points-src",
        paint: { "circle-radius": 8, "circle-color": "#08101c", "circle-opacity": 0.75 },
      });
      map.addLayer({
        id: "boundary-vertices",
        type: "circle",
        source: "boundary-points-src",
        paint: {
          "circle-radius": 5.5,
          "circle-color": "#ffffff",
          "circle-stroke-color": "#38e8ff",
          "circle-stroke-width": 2.4,
        },
      });

      map.on("click", "village-points", (e: maplibregl.MapLayerMouseEvent) => {
        if (detectModeRef.current || boundaryModeRef.current) return;
        const feat = e.features?.[0];
        if (!feat) return;
        new maplibregl.Popup({ offset: 12, closeButton: true, maxWidth: "276px" })
          .setLngLat(e.lngLat)
          .setHTML(villagePopupHtml(feat.properties as Record<string, unknown>))
          .addTo(map);
      });
      map.on("mouseenter", "village-points", () => {
        if (!detectModeRef.current && !boundaryModeRef.current) {
          map.getCanvas().style.cursor = "pointer";
        }
      });
      map.on("mouseleave", "village-points", restoreDefaultCursor);
      map.on("click", (e: maplibregl.MapMouseEvent) => {
        if (!boundaryModeRef.current) return;
        const { lat, lng } = e.lngLat.wrap();
        onBoundaryTapRef.current(lat, lng);
      });

      styleReadyRef.current = true;
    });

    // --- Momentum Spin + Area Drag-Box Selection ---
    let isSpinningDrag = false;
    let isBoxDrag = false;
    let boxStart: { x: number; y: number } | null = null;
    let lastX = 0;
    let lastY = 0;
    let lastTime = 0;
    let vx = 0;
    let vy = 0;
    let spinLngVel = 0;
    let spinLatVel = 0;
    let spinRaf: number | null = null;

    function stopSpin() {
      if (spinRaf !== null) {
        cancelAnimationFrame(spinRaf);
        spinRaf = null;
      }
      spinLngVel = 0;
      spinLatVel = 0;
    }
    stopSpinRef.current = stopSpin;

    function startSpinLoop() {
      const friction = 0.972;
      const step = () => {
        if (Math.abs(spinLngVel) < 0.015 && Math.abs(spinLatVel) < 0.015) {
          stopSpin();
          return;
        }
        const c = map.getCenter();
        let nextLng = c.lng + spinLngVel;
        if (nextLng > 180) nextLng -= 360;
        if (nextLng < -180) nextLng += 360;
        const nextLat = Math.max(-80, Math.min(80, c.lat + spinLatVel));
        map.jumpTo({ center: [nextLng, nextLat] });
        spinLngVel *= friction;
        spinLatVel *= friction;
        spinRaf = requestAnimationFrame(step);
      };
      spinRaf = requestAnimationFrame(step);
    }

    const canvasEl = map.getCanvasContainer();

    const showDrag = (x0: number, y0: number, x1: number, y1: number) => {
      const el = dragBoxRef.current;
      if (!el) return;
      el.hidden = false;
      el.style.left = `${Math.min(x0, x1)}px`;
      el.style.top = `${Math.min(y0, y1)}px`;
      el.style.width = `${Math.abs(x1 - x0)}px`;
      el.style.height = `${Math.abs(y1 - y0)}px`;
    };
    const hideDrag = () => {
      if (dragBoxRef.current) dragBoxRef.current.hidden = true;
    };

    const onPointerDown = (e: PointerEvent) => {
      if (e.button !== 0) return;
      if (detectModeRef.current) {
        isBoxDrag = true;
        boxStart = { x: e.clientX, y: e.clientY };
        showDrag(e.clientX, e.clientY, e.clientX, e.clientY);
        return;
      }
      stopSpin();
      isSpinningDrag = true;
      lastX = e.clientX;
      lastY = e.clientY;
      lastTime = performance.now();
      vx = 0;
      vy = 0;
    };

    const onPointerMove = (e: PointerEvent) => {
      if (isBoxDrag && boxStart) {
        showDrag(boxStart.x, boxStart.y, e.clientX, e.clientY);
        return;
      }
      if (!isSpinningDrag) return;
      const now = performance.now();
      const dt = Math.max(4, now - lastTime);
      vx = vx * 0.45 + ((e.clientX - lastX) / dt) * 0.55;
      vy = vy * 0.45 + ((e.clientY - lastY) / dt) * 0.55;
      lastX = e.clientX;
      lastY = e.clientY;
      lastTime = now;
    };

    const onPointerUp = (e: PointerEvent) => {
      if (isBoxDrag && boxStart) {
        isBoxDrag = false;
        hideDrag();
        const w = Math.abs(e.clientX - boxStart.x);
        const h = Math.abs(e.clientY - boxStart.y);
        if (w >= 18 && h >= 18) {
          const rect = canvasEl.getBoundingClientRect();
          const p1 = map.unproject([
            Math.min(boxStart.x, e.clientX) - rect.left,
            Math.min(boxStart.y, e.clientY) - rect.top,
          ]);
          const p2 = map.unproject([
            Math.max(boxStart.x, e.clientX) - rect.left,
            Math.max(boxStart.y, e.clientY) - rect.top,
          ]);
          onAreaSelectedRef.current({
            minLat: Math.min(p1.lat, p2.lat),
            maxLat: Math.max(p1.lat, p2.lat),
            minLon: Math.min(p1.lng, p2.lng),
            maxLon: Math.max(p1.lng, p2.lng),
          });
        }
        boxStart = null;
        return;
      }

      if (!isSpinningDrag) return;
      isSpinningDrag = false;
      const speed = Math.hypot(vx, vy);
      const zoom = map.getZoom();
      if (speed > 0.18 && zoom < 6.2) {
        map.stop();
        const zoomScale = 1 / Math.pow(2, Math.max(0, zoom - 1));
        const mult = 7.5 * zoomScale;
        spinLngVel = Math.max(-14, Math.min(14, -vx * mult));
        spinLatVel = Math.max(-6, Math.min(6, vy * mult * 0.55));
        soundFx.playSpin(Math.min(1, speed / 2.2));
        startSpinLoop();
      }
    };

    // A cancelled gesture (for example, the browser took over a touch) must not leave a stuck box.
    const onPointerCancel = () => {
      isBoxDrag = false;
      boxStart = null;
      isSpinningDrag = false;
      hideDrag();
    };

    canvasEl.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("pointermove", onPointerMove);
    window.addEventListener("pointerup", onPointerUp);
    window.addEventListener("pointercancel", onPointerCancel);
    map.on("wheel", stopSpin);

    return () => {
      stopSpin();
      canvasEl.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", onPointerUp);
      window.removeEventListener("pointercancel", onPointerCancel);
      markersRef.current.forEach((m) => m.remove());
      markersRef.current = [];
      boundaryMarkersRef.current.forEach((m) => m.remove());
      boundaryMarkersRef.current = [];
      userMarkerRef.current?.remove();
      userMarkerRef.current = null;
      styleReadyRef.current = false;
      map.remove();
      mapRef.current = null;
    };
  }, []);

  // 2. Sync Base Layer & Boundaries/Places/Roads Visibility
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const apply = () => {
      const refVis = baseLayer === "satellite" && showLabels ? "visible" : "none";
      map.setLayoutProperty("satellite-layer", "visibility", baseLayer === "satellite" ? "visible" : "none");
      map.setLayoutProperty("streets-layer", "visibility", baseLayer === "streets" ? "visible" : "none");
      map.setLayoutProperty("boundaries-places-layer", "visibility", refVis);
      map.setLayoutProperty("transportation-layer", "visibility", refVis);
    };
    if (styleReadyRef.current) apply();
    else map.once("style.load", apply);
    return () => {
      map.off("style.load", apply);
    };
  }, [baseLayer, showLabels]);

  // 3. Sync Detect Mode & Boundary Mode cursor and pan lock
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    if (detectMode) {
      stopSpinRef.current();
      map.dragPan.disable();
      map.getCanvas().style.cursor = "crosshair";
      if (map.getZoom() < 7.5) {
        map.flyTo({ center: [78.48, 17.42], zoom: 10.5, speed: 1.5, essential: true });
      }
    } else {
      map.dragPan.enable();
      map.getCanvas().style.cursor = boundaryMode ? "crosshair" : "";
    }
  }, [detectMode, boundaryMode]);

  // 4. Sync Station Markers GeoJSON (including live anomaly status halos)
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const apply = () => {
      const src = map.getSource("stations") as maplibregl.GeoJSONSource | undefined;
      if (!src) return;
      src.setData({
        type: "FeatureCollection",
        features: stations.map((s) => {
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
          return {
            type: "Feature",
            geometry: { type: "Point", coordinates: [s.longitude, s.latitude] },
            properties: { id: s.id, stationCode: s.stationCode, name: s.name, basin: s.basin, status },
          };
        }),
      } as unknown as GeoDataArg);
    };
    if (styleReadyRef.current) apply();
    else map.once("style.load", apply);
    return () => {
      map.off("style.load", apply);
    };
  }, [stations, stationAlertSeverity]);

  // 5. Sync Searched Administrative Boundary Polygon
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const apply = () => {
      const src = map.getSource("search-boundary") as maplibregl.GeoJSONSource | undefined;
      if (!src) return;
      src.setData(
        (searchBoundary
          ? {
              type: "FeatureCollection",
              features: [{ type: "Feature", properties: {}, geometry: searchBoundary }],
            }
          : { type: "FeatureCollection", features: [] }) as unknown as GeoDataArg
      );
    };
    if (styleReadyRef.current) apply();
    else map.once("style.load", apply);
    return () => {
      map.off("style.load", apply);
    };
  }, [searchBoundary]);

  // 5b. Boundary being drawn, or the boundary of the last boundary scan
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const apply = () => {
      const fillSrc = map.getSource("boundary-fill-src") as maplibregl.GeoJSONSource | undefined;
      const lineSrc = map.getSource("boundary-line-src") as maplibregl.GeoJSONSource | undefined;
      const closingSrc = map.getSource("boundary-closing-src") as maplibregl.GeoJSONSource | undefined;
      const ptsSrc = map.getSource("boundary-points-src") as maplibregl.GeoJSONSource | undefined;
      if (!fillSrc || !lineSrc || !closingSrc || !ptsSrc) return;

      const empty = { type: "FeatureCollection", features: [] } as unknown as GeoDataArg;
      const ring = boundaryPoints.map(([lat, lon]) => [lon, lat]);

      ptsSrc.setData({
        type: "FeatureCollection",
        features: ring.map((coords, idx) => ({
          type: "Feature",
          properties: { index: idx + 1 },
          geometry: { type: "Point", coordinates: coords },
        })),
      } as unknown as GeoDataArg);

      if (ring.length >= 3) {
        const closed = [...ring, ring[0]];
        fillSrc.setData({
          type: "FeatureCollection",
          features: [{ type: "Feature", properties: {}, geometry: { type: "Polygon", coordinates: [closed] } }],
        } as unknown as GeoDataArg);

        if (boundaryMode) {
          // Solid line through tapped corners in order + dashed closing segment back to corner 1
          lineSrc.setData({
            type: "FeatureCollection",
            features: [{ type: "Feature", properties: {}, geometry: { type: "LineString", coordinates: ring } }],
          } as unknown as GeoDataArg);
          closingSrc.setData({
            type: "FeatureCollection",
            features: [
              {
                type: "Feature",
                properties: {},
                geometry: { type: "LineString", coordinates: [ring[ring.length - 1], ring[0]] },
              },
            ],
          } as unknown as GeoDataArg);
        } else {
          // Completed boundary: solid closed outline
          lineSrc.setData({
            type: "FeatureCollection",
            features: [{ type: "Feature", properties: {}, geometry: { type: "LineString", coordinates: closed } }],
          } as unknown as GeoDataArg);
          closingSrc.setData(empty);
        }
      } else if (ring.length === 2) {
        fillSrc.setData(empty);
        closingSrc.setData(empty);
        lineSrc.setData({
          type: "FeatureCollection",
          features: [{ type: "Feature", properties: {}, geometry: { type: "LineString", coordinates: ring } }],
        } as unknown as GeoDataArg);
      } else {
        fillSrc.setData(empty);
        lineSrc.setData(empty);
        closingSrc.setData(empty);
      }

      // Show numbered corner badges while drawing so every tapped corner is unmistakable
      boundaryMarkersRef.current.forEach((m) => m.remove());
      boundaryMarkersRef.current = [];
      if (boundaryMode) {
        boundaryPoints.forEach(([lat, lon], idx) => {
          const el = document.createElement("div");
          el.textContent = String(idx + 1);
          Object.assign(el.style, {
            width: "22px",
            height: "22px",
            borderRadius: "50%",
            background: "#08101c",
            border: "2px solid #38e8ff",
            color: "#ffffff",
            fontSize: "11px",
            fontWeight: "700",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            boxShadow: "0 0 8px rgba(56, 232, 255, 0.75)",
            pointerEvents: "none",
          });
          const marker = new maplibregl.Marker({ element: el }).setLngLat([lon, lat]).addTo(map);
          boundaryMarkersRef.current.push(marker);
        });
      }
    };
    if (styleReadyRef.current) apply();
    else map.once("style.load", apply);
    return () => {
      map.off("style.load", apply);
    };
  }, [boundaryPoints, boundaryMode]);

  // 5d. Village well markers and their visibility
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const apply = () => {
      const src = map.getSource("villages") as maplibregl.GeoJSONSource | undefined;
      if (src) {
        src.setData({
          type: "FeatureCollection",
          features: villages.map((v) => ({
            type: "Feature",
            properties: {
              id: v.id,
              name: v.name,
              mandal: v.mandal,
              district: v.district,
              depthM: v.depthM,
              preMonsoonDepthM: v.preMonsoonDepthM,
              yieldLps: v.yieldLps,
              formation: v.formation,
              flowDirection: v.flowDirection,
              depthClass: depthClass(v.depthM),
            },
            geometry: { type: "Point", coordinates: [v.lon, v.lat] },
          })),
        } as unknown as GeoDataArg);
      }
      map.setLayoutProperty("village-points", "visibility", showVillages ? "visible" : "none");
    };
    if (styleReadyRef.current) apply();
    else map.once("style.load", apply);
    return () => {
      map.off("style.load", apply);
    };
  }, [villages, showVillages]);

  // 5e. The user's location: accuracy circle at its true radius, and the dot
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const apply = () => {
      const src = map.getSource("user-accuracy") as maplibregl.GeoJSONSource | undefined;
      if (!userFix) {
        userMarkerRef.current?.remove();
        userMarkerRef.current = null;
        src?.setData({ type: "FeatureCollection", features: [] } as unknown as GeoDataArg);
        return;
      }
      // Drawn at the real accuracy radius, not capped, so a poor fix looks poor on the map.
      const ring = circlePolygon(userFix.lat, userFix.lon, Math.max(userFix.accuracyM, 3), 64).map(
        ([lat, lon]) => [lon, lat]
      );
      src?.setData({
        type: "FeatureCollection",
        features: [
          {
            type: "Feature",
            properties: {},
            geometry: { type: "Polygon", coordinates: [[...ring, ring[0]]] },
          },
        ],
      } as unknown as GeoDataArg);
      if (!userMarkerRef.current) {
        const el = document.createElement("div");
        el.className = "user-dot";
        userMarkerRef.current = new maplibregl.Marker({ element: el })
          .setLngLat([userFix.lon, userFix.lat])
          .addTo(map);
      } else {
        userMarkerRef.current.setLngLat([userFix.lon, userFix.lat]);
      }
    };
    if (styleReadyRef.current) apply();
    else map.once("style.load", apply);
    return () => {
      map.off("style.load", apply);
    };
  }, [userFix]);

  // 6. Sync Bore Heatmap + #1–#3 Target Markers
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    const apply = () => {
      markersRef.current.forEach((m) => m.remove());
      markersRef.current = [];

      const hmSrc = map.getSource("bore-heatmap") as maplibregl.GeoJSONSource | undefined;
      const bdSrc = map.getSource("bore-bounds") as maplibregl.GeoJSONSource | undefined;

      const empty = { type: "FeatureCollection", features: [] } as unknown as GeoDataArg;

      if (!boreAnalysis) {
        hmSrc?.setData(empty);
        bdSrc?.setData(empty);
        return;
      }

      const hasScannedPolygon = Boolean(scannedBoundary && scannedBoundary.length >= 3);

      if (hasScannedPolygon) {
        // The drawn land polygon itself marks the scanned area—do not draw the outer rectangle.
        bdSrc?.setData(empty);
      } else {
        bdSrc?.setData({
          type: "FeatureCollection",
          features: [
            {
              type: "Feature",
              properties: {},
              geometry: {
                type: "Polygon",
                coordinates: [
                  [
                    [boreAnalysis.minLon, boreAnalysis.minLat],
                    [boreAnalysis.maxLon, boreAnalysis.minLat],
                    [boreAnalysis.maxLon, boreAnalysis.maxLat],
                    [boreAnalysis.minLon, boreAnalysis.maxLat],
                    [boreAnalysis.minLon, boreAnalysis.minLat],
                  ],
                ],
              },
            },
          ],
        } as unknown as GeoDataArg);
      }

      if (hasScannedPolygon && scannedBoundary) {
        hmSrc?.setData({
          type: "FeatureCollection",
          features: buildClippedHeatmapFeatures(boreAnalysis, scannedBoundary),
        } as unknown as GeoDataArg);
      } else {
        const halfLat = boreAnalysis.cellLatStep / 2;
        const halfLon = boreAnalysis.cellLonStep / 2;
        hmSrc?.setData({
          type: "FeatureCollection",
          features: boreAnalysis.heatmapCells.map((cell) =>
            cellPolygonFeature(
              cell.lon - halfLon,
              cell.lon + halfLon,
              cell.lat - halfLat,
              cell.lat + halfLat,
              cell.score
            )
          ),
        } as unknown as GeoDataArg);
      }

      boreAnalysis.recommendations.forEach((z) => {
        const pinEl = document.createElement("button");
        pinEl.type = "button";
        pinEl.className = z.rank === 1 ? "bore-pin bore-pin-top" : "bore-pin";
        pinEl.textContent = `#${z.rank}`;
        pinEl.title = `Zone #${z.rank}: ${z.suitabilityScore}/100 (${z.grade})`;
        pinEl.setAttribute("aria-label", `Inspect candidate zone ${z.rank}, ${z.grade}, score ${z.suitabilityScore} of 100`);
        pinEl.addEventListener("click", (ev) => {
          ev.stopPropagation();
          soundFx.playChime();
          onZonePinClickRef.current(z);
        });
        const marker = new maplibregl.Marker({ element: pinEl })
          .setLngLat([z.lon, z.lat])
          .addTo(map);
        markersRef.current.push(marker);
      });
    };

    if (styleReadyRef.current) apply();
    else map.once("style.load", apply);
    return () => {
      map.off("style.load", apply);
    };
  }, [boreAnalysis, scannedBoundary]);

  // 7. Handle Programmatic Fly-To & Fit-Bounds Camera Commands
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !cameraTarget) return;
    stopSpinRef.current();
    if (cameraTarget.kind === "fly") {
      map.flyTo({
        center: cameraTarget.center,
        zoom: cameraTarget.zoom,
        speed: 1.4,
        essential: true,
      });
    } else {
      map.fitBounds(cameraTarget.bounds, { padding: 70, maxZoom: 14, duration: 1400 });
    }
  }, [cameraTarget]);

  return (
    <>
      <div id="globe-map" ref={containerRef} aria-label="Interactive 3D Earth Globe" />
      <div ref={dragBoxRef} className="drag-box" hidden />
    </>
  );
}
