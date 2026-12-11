import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  detectBorePoints,
  fetchAlerts,
  fetchBasins,
  fetchSimulatorStatus,
  fetchStationDetail,
  fetchStations,
  fetchVillageWells,
} from "./api";
import { BorePanel } from "./components/BorePanel";
import type { NearbyVillage } from "./components/BorePanel";
import { GlobeCanvas } from "./components/GlobeCanvas";
import { OpsPanel } from "./components/OpsPanel";
import type { OpsTab } from "./components/OpsPanel";
import { SideDrawer } from "./components/SideDrawer";
import { StationCard } from "./components/StationCard";
import { TopHud } from "./components/TopHud";
import { ValidationModal } from "./components/ValidationModal";
import { VesSurveyModal } from "./components/VesSurveyModal";
import { ZoneDialog } from "./components/ZoneDialog";
import { connectTelemetryStream } from "./stompClient";
import type { WsConnectionState } from "./stompClient";
import {
  boxAroundPoint,
  boxToPolygon,
  formatCoords,
  MAX_SCAN_SPAN_DEG,
  nearestPoint,
  orderClosedLoop,
  polygonAreaSqM,
  polygonBounds,
} from "./domain";
import type { LatLon } from "./domain";
import { reverseGeocodeGoogle } from "./googleMapsLoader";
import { acquireBestFix } from "./location";
import type { GpsFix } from "./location";
import { createLogger } from "./logger";
import { soundFx } from "./soundFx";
import { deleteVesSurvey, loadSavedVesSurveys, saveVesSurvey, vesPinKey } from "./vesAnalysis";
import type { SavedVesSurvey } from "./vesAnalysis";
import type {
  AnomalyAlert,
  BasinSummary,
  BoreAnalysisResponse,
  BoundsBox,
  CameraTarget,
  CandidateZone,
  GeoJsonBoundary,
  LocationPrecisionMeters,
  MapViewMode,
  NominatimPlace,
  SearchPin,
  SimulatorStatus,
  Station,
  StationDetail,
  VillageWell,
} from "./types";

const log = createLogger("app");

/** Largest corner count accepted for a closed selection loop (matches the backend limit). */
const MAX_CORNERS = 200;

const UI_STATE_KEY = "aquaglobe.ui.v1";

interface PersistedUiState {
  basin?: string;
  stationId?: number | null;
  baseLayer?: "satellite" | "streets";
  showLabels?: boolean;
  showVillages?: boolean;
  precisionMeters?: LocationPrecisionMeters;
}

function parsePrecision(val: unknown): LocationPrecisionMeters {
  if (val === 1 || val === 5 || val === 10) return val;
  return 10;
}

function loadInitialUiState(): PersistedUiState {
  let saved: PersistedUiState = {};
  try {
    const raw = window.localStorage.getItem(UI_STATE_KEY);
    if (raw) saved = JSON.parse(raw) as PersistedUiState;
  } catch {
    /* localStorage unavailable */
  }
  const params = new URLSearchParams(window.location.search);
  const urlBasin = params.get("basin");
  const urlStation = params.get("station");
  const parsedStation = urlStation !== null ? Number(urlStation) : null;
  return {
    basin: urlBasin && urlBasin.trim() ? urlBasin.trim() : saved.basin ?? "ALL",
    stationId: parsedStation && Number.isFinite(parsedStation) ? parsedStation : saved.stationId ?? null,
    baseLayer: saved.baseLayer === "streets" ? "streets" : "satellite",
    showLabels: typeof saved.showLabels === "boolean" ? saved.showLabels : true,
    showVillages: typeof saved.showVillages === "boolean" ? saved.showVillages : true,
    precisionMeters: parsePrecision(saved.precisionMeters),
  };
}

export default function App() {
  const initialUi = useMemo(() => loadInitialUiState(), []);
  const [basins, setBasins] = useState<BasinSummary[]>([]);
  const [stations, setStations] = useState<Station[]>([]);
  const [activeBasin, setActiveBasin] = useState(initialUi.basin ?? "ALL");
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [soundOn, setSoundOn] = useState(() => soundFx.isEnabled());
  const [viewMode, setViewMode] = useState<MapViewMode>("3d");
  const [baseLayer, setBaseLayer] = useState<"satellite" | "streets">(initialUi.baseLayer ?? "satellite");
  const [showLabels, setShowLabels] = useState(initialUi.showLabels ?? true);

  const [selectedDetail, setSelectedDetail] = useState<StationDetail | null>(null);
  const [searchBoundary, setSearchBoundary] = useState<GeoJsonBoundary | null>(null);
  const [searchPin, setSearchPin] = useState<SearchPin | null>(null);
  const [cameraTarget, setCameraTarget] = useState<CameraTarget | null>(null);

  // Unified closed-loop Detect Bore Zone state + 1 m / 5 m / 10 m precision
  const [detectMode, setDetectMode] = useState(false);
  const [selectionPoints, setSelectionPoints] = useState<LatLon[]>([]);
  const [scannedPolygon, setScannedPolygon] = useState<LatLon[] | null>(null);
  const [precisionMeters, setPrecisionMeters] = useState<LocationPrecisionMeters>(
    initialUi.precisionMeters ?? 10
  );
  const [scanning, setScanning] = useState(false);
  const [scanError, setScanError] = useState<string | null>(null);
  const [boreAnalysis, setBoreAnalysis] = useState<BoreAnalysisResponse | null>(null);
  const [borePanelOpen, setBorePanelOpen] = useState(false);
  const [selectedZone, setSelectedZone] = useState<CandidateZone | null>(null);
  const [vesSurveys, setVesSurveys] = useState<Record<string, SavedVesSurvey>>(() => loadSavedVesSurveys());
  const [vesModalZone, setVesModalZone] = useState<CandidateZone | null>(null);
  const [validationOpen, setValidationOpen] = useState(false);

  const [villages, setVillages] = useState<VillageWell[]>([]);
  const [showVillages, setShowVillages] = useState(initialUi.showVillages ?? true);

  const [alerts, setAlerts] = useState<AnomalyAlert[]>([]);
  const [simulator, setSimulator] = useState<SimulatorStatus | null>(null);
  const [wsState, setWsState] = useState<WsConnectionState>("connecting");
  const [opsOpen, setOpsOpen] = useState(false);
  const [opsTab, setOpsTab] = useState<OpsTab>("alerts");
  const restoredStationRef = useRef(false);

  const [fix, setFix] = useState<GpsFix | null>(null);
  const [locating, setLocating] = useState(false);
  const [locateError, setLocateError] = useState<string | null>(null);

  // Latest-request bookkeeping: a slow response must never replace a newer one.
  const stationRequestRef = useRef(0);
  const scanControllerRef = useRef<AbortController | null>(null);
  const locateCancelRef = useRef<(() => void) | null>(null);
  const locateTokenRef = useRef(0);
  const reverseGeoTokenRef = useRef(0);

  const reloadTelemetry = useCallback(() => {
    Promise.all([fetchBasins(), fetchStations()])
      .then(([b, s]) => {
        setBasins(b);
        setStations(s);
      })
      .catch((err) => log.error("failed to load telemetry", err));
    fetchAlerts()
      .then(setAlerts)
      .catch((err) => log.warn("failed to load alerts", err));
    fetchSimulatorStatus()
      .then(setSimulator)
      .catch((err) => log.warn("failed to load simulator status", err));
  }, []);

  useEffect(() => {
    reloadTelemetry();
  }, [reloadTelemetry]);

  // Persist active filters, precision, and selected station across reloads
  useEffect(() => {
    const selectedId = selectedDetail?.station.id ?? null;
    try {
      const payload: PersistedUiState = {
        basin: activeBasin,
        stationId: selectedId,
        baseLayer,
        showLabels,
        showVillages,
        precisionMeters,
      };
      window.localStorage.setItem(UI_STATE_KEY, JSON.stringify(payload));
    } catch {
      /* ignore storage errors */
    }
    const url = new URL(window.location.href);
    if (activeBasin && activeBasin !== "ALL") url.searchParams.set("basin", activeBasin);
    else url.searchParams.delete("basin");
    if (selectedId != null) url.searchParams.set("station", String(selectedId));
    else url.searchParams.delete("station");
    window.history.replaceState(null, "", url.toString());
  }, [activeBasin, selectedDetail, baseLayer, showLabels, showVillages, precisionMeters]);

  // Live STOMP WebSocket stream: pushes new readings & alert lifecycle events directly into React state
  useEffect(() => {
    return connectTelemetryStream({
      onStateChange: setWsState,
      onReading: (ev) => {
        setStations((prev) =>
          prev.map((st) =>
            st.id === ev.stationId
              ? { ...st, latestWaterLevelMeters: ev.waterLevelMeters }
              : st
          )
        );
        setSelectedDetail((prev) => {
          if (!prev || prev.station.id !== ev.stationId) return prev;
          const exists = prev.readings.some((r) => r.id === ev.id || r.recordedAt === ev.recordedAt);
          if (exists) return prev;
          return {
            station: { ...prev.station, latestWaterLevelMeters: ev.waterLevelMeters },
            readings: [
              ...prev.readings,
              {
                id: ev.id,
                waterLevelMeters: ev.waterLevelMeters,
                source: ev.source,
                recordedAt: ev.recordedAt,
              },
            ],
          };
        });
      },
      onAlert: (incoming) => {
        setAlerts((prev) => {
          const idx = prev.findIndex((a) => a.id === incoming.id);
          if (idx >= 0) {
            const copy = [...prev];
            copy[idx] = incoming;
            return copy;
          }
          return [incoming, ...prev];
        });
      },
    });
  }, []);

  useEffect(() => {
    fetchVillageWells()
      .then(setVillages)
      .catch((err) => log.error("failed to load village wells", err));
  }, []);

  // Escape dismisses active loop selection, drawers, or side panels when no modal is open.
  useEffect(() => {
    function handleKeyDown(e: KeyboardEvent) {
      if (e.key !== "Escape" || selectedZone || vesModalZone || validationOpen) return;
      const activeTag = document.activeElement?.tagName;
      if (activeTag === "INPUT" || activeTag === "TEXTAREA") return;
      if (detectMode) {
        setDetectMode(false);
        setSelectionPoints([]);
        return;
      }
      if (drawerOpen) {
        setDrawerOpen(false);
        soundFx.playDrawer(false);
        return;
      }
      if (selectedDetail) {
        setSelectedDetail(null);
        return;
      }
      if (borePanelOpen) {
        setBorePanelOpen(false);
        return;
      }
      if (opsOpen) {
        setOpsOpen(false);
      }
    }
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [selectedZone, vesModalZone, validationOpen, detectMode, drawerOpen, selectedDetail, borePanelOpen, opsOpen]);

  const visibleStations = useMemo(
    () => (activeBasin === "ALL" ? stations : stations.filter((s) => s.basin === activeBasin)),
    [stations, activeBasin]
  );

  const stationAlertSeverity = useMemo(() => {
    const map: Record<number, "CRITICAL" | "WARNING"> = {};
    for (const a of alerts) {
      if (a.status === "RESOLVED") continue;
      if (a.severity === "CRITICAL") {
        map[a.stationId] = "CRITICAL";
      } else if (!map[a.stationId]) {
        map[a.stationId] = "WARNING";
      }
    }
    return map;
  }, [alerts]);

  const openAlertCount = useMemo(
    () => alerts.filter((a) => a.status === "OPEN").length,
    [alerts]
  );

  const fixVillage: NearbyVillage | null = useMemo(() => {
    if (!fix) return null;
    const hit = nearestPoint(fix.lat, fix.lon, villages);
    if (!hit) return null;
    return {
      name: hit.item.name,
      distanceM: hit.distanceM,
      depthM: hit.item.depthM,
      yieldLps: hit.item.yieldLps,
    };
  }, [fix, villages]);

  const orderedSelection = useMemo(() => orderClosedLoop(selectionPoints), [selectionPoints]);
  const liveAreaSqM = detectMode && orderedSelection.length >= 3 ? polygonAreaSqM(orderedSelection) : null;
  const scannedAreaSqM = scannedPolygon && scannedPolygon.length >= 3 ? polygonAreaSqM(scannedPolygon) : null;
  const liveCenter: LatLon | null = useMemo(() => {
    if (!detectMode || orderedSelection.length === 0) return null;
    const avgLat = orderedSelection.reduce((s, p) => s + p[0], 0) / orderedSelection.length;
    const avgLon = orderedSelection.reduce((s, p) => s + p[1], 0) / orderedSelection.length;
    return [avgLat, avgLon];
  }, [detectMode, orderedSelection]);
  const scannedCenter: LatLon | null = useMemo(() => {
    if (!scannedPolygon || scannedPolygon.length < 3) return null;
    const avgLat = scannedPolygon.reduce((s, p) => s + p[0], 0) / scannedPolygon.length;
    const avgLon = scannedPolygon.reduce((s, p) => s + p[1], 0) / scannedPolygon.length;
    return [avgLat, avgLon];
  }, [scannedPolygon]);

  const flyTo = useCallback((center: [number, number], zoom: number) => {
    setCameraTarget({ kind: "fly", center, zoom, nonce: Date.now() });
  }, []);

  const openStationById = useCallback(
    async (id: number, shouldFly = true) => {
      const requestId = ++stationRequestRef.current;
      try {
        const detail = await fetchStationDetail(id);
        if (requestId !== stationRequestRef.current) return;
        setSelectedDetail(detail);
        setBorePanelOpen(false);
        setOpsOpen(false);
        if (shouldFly) {
          flyTo([detail.station.longitude, detail.station.latitude], 9.5);
        }
      } catch (err) {
        log.error("failed to fetch station details", err);
      }
    },
    [flyTo]
  );

  useEffect(() => {
    if (restoredStationRef.current || stations.length === 0) return;
    restoredStationRef.current = true;
    const savedId = initialUi.stationId;
    if (savedId != null && stations.some((s) => s.id === savedId)) {
      void openStationById(savedId, true);
    }
  }, [stations, initialUi.stationId, openStationById]);

  const handleSelectPlace = useCallback(
    (place: NominatimPlace) => {
      const geo = place.geojson;
      if (geo && (geo.type === "Polygon" || geo.type === "MultiPolygon")) {
        setSearchBoundary(geo as GeoJsonBoundary);
      } else {
        setSearchBoundary(null);
      }

      const lat = Number(place.lat);
      const lon = Number(place.lon);
      if (Number.isFinite(lat) && Number.isFinite(lon)) {
        const parts = place.display_name.split(",").map((p) => p.trim());
        setSearchPin({
          lat,
          lon,
          title: parts[0] || place.display_name,
          subtitle: parts.slice(1).join(", ") || formatCoords(lat, lon),
          isCoordinate: place.type === "coordinates",
        });
      }

      if (place.boundingbox?.length === 4) {
        const [south, north, west, east] = place.boundingbox.map(Number);
        const span = Math.max(Math.abs(north - south), Math.abs(east - west));
        // For tiny POIs/addresses, fly to a crisp street-level zoom just like Google Maps
        if (span < 0.0025 && Number.isFinite(lat) && Number.isFinite(lon)) {
          flyTo([lon, lat], 17);
        } else {
          setCameraTarget({
            kind: "bounds",
            bounds: [
              [west, south],
              [east, north],
            ],
            nonce: Date.now(),
          });
        }
      } else if (Number.isFinite(lat) && Number.isFinite(lon)) {
        flyTo([lon, lat], place.type === "coordinates" ? 17.5 : 14);
      }
    },
    [flyTo]
  );

  const handleSelectCoordinates = useCallback(
    (lat: number, lon: number, rawLabel?: string) => {
      const token = ++reverseGeoTokenRef.current;
      const coordText = rawLabel ?? formatCoords(lat, lon);
      setSearchBoundary(null);
      setSearchPin({
        lat,
        lon,
        title: coordText,
        subtitle: "Pinned coordinates",
        isCoordinate: true,
      });
      flyTo([lon, lat], 17.5);

      // Enrich the pinned coordinate card with the nearest address/village in the background
      void reverseGeocodeGoogle(lat, lon).then((addr) => {
        if (token !== reverseGeoTokenRef.current || !addr) return;
        setSearchPin((prev) =>
          prev && prev.lat === lat && prev.lon === lon ? { ...prev, subtitle: addr } : prev
        );
      });
    },
    [flyTo]
  );

  const handleClearSearch = useCallback(() => {
    reverseGeoTokenRef.current++;
    setSearchPin(null);
    setSearchBoundary(null);
  }, []);

  const cancelScan = useCallback(() => {
    scanControllerRef.current?.abort();
    scanControllerRef.current = null;
    setScanning(false);
  }, []);

  /** Runs a scan strictly inside the closed polygon loop at the selected precision (1 m / 5 m / 10 m). */
  const runScan = useCallback(
    async (box: BoundsBox, polygon: LatLon[], precision: LocationPrecisionMeters) => {
      scanControllerRef.current?.abort();
      const controller = new AbortController();
      scanControllerRef.current = controller;

      const loopCopy = orderClosedLoop(polygon);
      setViewMode("2d");
      setDetectMode(false);
      setSelectionPoints(loopCopy);
      setScannedPolygon(loopCopy);
      setSelectedDetail(null);
      setBoreAnalysis(null);
      setSelectedZone(null);
      setScanError(null);
      setOpsOpen(false);
      setBorePanelOpen(true);
      soundFx.playPop();

      const spanLat = box.maxLat - box.minLat;
      const spanLon = box.maxLon - box.minLon;
      log.info("closed-loop bore scan requested", {
        ...box,
        corners: loopCopy.length,
        precisionMeters: precision,
        spanLat: Number(spanLat.toFixed(5)),
        spanLon: Number(spanLon.toFixed(5)),
      });

      if (spanLat > MAX_SCAN_SPAN_DEG || spanLon > MAX_SCAN_SPAN_DEG) {
        setScanning(false);
        setScanError(
          `That area is too large (${spanLat.toFixed(2)}° × ${spanLon.toFixed(2)}°). ` +
            "Zoom in and outline a smaller closed area."
        );
        return;
      }

      setScanning(true);
      try {
        const result = await detectBorePoints(box, loopCopy, precision, controller.signal);
        if (controller.signal.aborted) return;
        setBoreAnalysis(result);
        log.info("scan result", {
          zones: result.recommendations.length,
          precisionMeters: result.precisionMeters ?? precision,
          elapsedMs: result.elapsedMs,
          stationsWithData: result.stationsEvaluated,
          sources: result.dataSourcesUsed,
        });
        soundFx.playChime();
      } catch (err) {
        if (controller.signal.aborted) return;
        log.error("scan failed", err);
        setScanError(err instanceof Error ? err.message : "Scan failed");
      } finally {
        if (scanControllerRef.current === controller) {
          scanControllerRef.current = null;
          setScanning(false);
        }
      }
    },
    []
  );

  const handleToggleDetectMode = useCallback(() => {
    if (detectMode) {
      setDetectMode(false);
      setSelectionPoints([]);
      log.info("bore zone loop selection cancelled");
      return;
    }
    setSelectedDetail(null);
    setOpsOpen(false);
    setBorePanelOpen(false);
    setScanError(null);
    setBoreAnalysis(null);
    setSelectedZone(null);
    setScannedPolygon(null);
    setSelectionPoints([]);
    setViewMode("2d");
    setDetectMode(true);
    log.info("bore zone loop selection started");
  }, [detectMode]);

  const handleCancelDetectMode = useCallback(() => {
    setDetectMode(false);
    setSelectionPoints([]);
    log.info("bore zone loop selection cancelled");
  }, []);

  const handleMapTap = useCallback((lat: number, lon: number) => {
    const corner: LatLon = [lat, lon];
    setSelectionPoints((prev) => (prev.length >= MAX_CORNERS ? prev : [...prev, corner]));
    log.debug(`loop point placed at ${lat.toFixed(6)}, ${lon.toFixed(6)}`);
  }, []);

  const handleUndoPoint = useCallback(() => {
    setSelectionPoints((prev) => prev.slice(0, -1));
  }, []);

  const handleScanSelection = useCallback(() => {
    if (selectionPoints.length < 3) {
      setSelectedDetail(null);
      setBorePanelOpen(true);
      setScanError("Select at least 3 points on the map to form a closed area.");
      return;
    }
    runScan(polygonBounds(orderedSelection), orderedSelection, precisionMeters);
  }, [selectionPoints.length, orderedSelection, precisionMeters, runScan]);

  const handlePrecisionChange = useCallback((next: LocationPrecisionMeters) => {
    setPrecisionMeters(next);
    // Keep the exact best bore points fixed and immediately update their 1 m / 5 m / 10 m target radius
    setBoreAnalysis((prev) =>
      prev
        ? {
            ...prev,
            precisionMeters: next,
            recommendations: prev.recommendations.map((z) => ({
              ...z,
              targetRadiusMeters: next,
            })),
          }
        : prev
    );
    setSelectedZone((prev) => (prev ? { ...prev, targetRadiusMeters: next } : prev));
  }, []);

  const handleLocate = useCallback(() => {
    locateCancelRef.current?.();
    const token = ++locateTokenRef.current;
    setLocating(true);
    setLocateError(null);
    setSelectedDetail(null);
    setOpsOpen(false);
    setBorePanelOpen(true);
    log.info("locate requested");

    const request = acquireBestFix({
      targetAccuracyM: 15,
      maxWaitMs: 20000,
      onProgress: (f) => {
        if (token === locateTokenRef.current) setFix(f);
      },
    });
    locateCancelRef.current = request.cancel;

    request.result
      .then((f) => {
        if (token !== locateTokenRef.current) return;
        setFix(f);
        flyTo([f.lon, f.lat], 15.5);
        log.info("location found", { accuracyM: Math.round(f.accuracyM) });
      })
      .catch((err: Error) => {
        if (token !== locateTokenRef.current || err.message === "Cancelled") return;
        log.warn("locate failed", err.message);
        setLocateError(err.message);
      })
      .finally(() => {
        if (token === locateTokenRef.current) setLocating(false);
      });
  }, [flyTo]);

  const handleScanHere = useCallback(() => {
    if (!fix) return;
    log.info("scan around my location", { accuracyM: Math.round(fix.accuracyM), precisionMeters });
    const box = boxAroundPoint(fix.lat, fix.lon, 250);
    runScan(box, boxToPolygon(box), precisionMeters);
  }, [fix, precisionMeters, runScan]);

  const handleClearScan = useCallback(() => {
    cancelScan();
    setBoreAnalysis(null);
    setScanError(null);
    setDetectMode(false);
    setSelectionPoints([]);
    setScannedPolygon(null);
    setBorePanelOpen(false);
    setSelectedZone(null);
    log.info("scan cleared");
  }, [cancelScan]);

  const handleFlyToZone = useCallback(
    (zone: CandidateZone) => {
      const targetZoom = precisionMeters === 1 ? 20.5 : precisionMeters === 5 ? 19.2 : 18.4;
      setViewMode("2d");
      flyTo([zone.lon, zone.lat], targetZoom);
    },
    [flyTo, precisionMeters]
  );

  const handleToggleViewMode = useCallback(() => {
    if (detectMode) return;
    setViewMode((prev) => (prev === "3d" ? "2d" : "3d"));
  }, [detectMode]);

  const openZone = useCallback((zone: CandidateZone) => {
    log.debug(`zone #${zone.rank} clicked`);
    setSelectedZone(zone);
  }, []);

  const hasFloatingPanel = Boolean(selectedDetail || borePanelOpen || opsOpen);

  return (
    <>
      <GlobeCanvas
        viewMode={viewMode}
        onFallbackTo2D={() => setViewMode("2d")}
        stations={visibleStations}
        stationAlertSeverity={stationAlertSeverity}
        baseLayer={baseLayer}
        showLabels={showLabels}
        detectMode={detectMode}
        selectionPoints={orderedSelection}
        scannedPolygon={scannedPolygon}
        searchBoundary={searchBoundary}
        searchPin={searchPin}
        onClearSearchPin={handleClearSearch}
        boreAnalysis={boreAnalysis}
        precisionMeters={precisionMeters}
        cameraTarget={cameraTarget}
        onStationClick={(id) => openStationById(id, true)}
        onMapTap={handleMapTap}
        onZonePinClick={openZone}
        userFix={fix}
        villages={villages}
        showVillages={showVillages}
      />

      <TopHud
        stations={stations}
        soundOn={soundOn}
        drawerOpen={drawerOpen}
        viewMode={viewMode}
        detectMode={detectMode}
        baseLayer={baseLayer}
        showLabels={showLabels}
        onToggleMenu={() => {
          const next = !drawerOpen;
          setDrawerOpen(next);
          soundFx.playDrawer(next);
        }}
        onToggleSound={() => setSoundOn(soundFx.toggle())}
        onFocusTelangana={() => flyTo([78.8, 17.6], 6.7)}
        onResetGlobe={() => {
          setDetectMode(false);
          setSelectionPoints([]);
          setSearchBoundary(null);
          setSearchPin(null);
          setViewMode("3d");
          flyTo([78.8, 17.6], 2.0);
        }}
        onToggleViewMode={handleToggleViewMode}
        onToggleBaseLayer={() => setBaseLayer((prev) => (prev === "satellite" ? "streets" : "satellite"))}
        onToggleLabels={() => setShowLabels((prev) => !prev)}
        hasActiveSearchPin={Boolean(searchPin || searchBoundary)}
        onSelectStation={(st) => {
          setSearchBoundary(null);
          setSearchPin(null);
          openStationById(st.id, true);
        }}
        onSelectPlace={handleSelectPlace}
        onSelectCoordinates={handleSelectCoordinates}
        onClearSearch={handleClearSearch}
      />

      <SideDrawer
        open={drawerOpen}
        basins={basins}
        visibleStations={visibleStations}
        totalStations={stations.length}
        activeBasin={activeBasin}
        onClose={() => {
          setDrawerOpen(false);
          soundFx.playDrawer(false);
        }}
        onSelectBasin={setActiveBasin}
        onSelectStation={(st) => {
          setSearchBoundary(null);
          openStationById(st.id, true);
        }}
      />

      {selectedDetail && (
        <StationCard
          detail={selectedDetail}
          onClose={() => setSelectedDetail(null)}
          onRefresh={(id) => openStationById(id, false)}
        />
      )}

      <BorePanel
        detectMode={detectMode}
        selectionCorners={selectionPoints.length}
        liveAreaSqM={liveAreaSqM}
        liveCenter={liveCenter}
        precisionMeters={precisionMeters}
        scanning={scanning}
        locating={locating}
        error={scanError}
        analysis={boreAnalysis}
        panelOpen={borePanelOpen}
        scannedAreaSqM={scannedAreaSqM}
        scannedCenter={scannedCenter}
        fix={fix}
        locateError={locateError}
        fixVillage={fixVillage}
        showVillages={showVillages}
        onToggleDetectMode={handleToggleDetectMode}
        onUndoPoint={handleUndoPoint}
        onScanSelection={handleScanSelection}
        onCancelDetectMode={handleCancelDetectMode}
        onChangePrecision={handlePrecisionChange}
        onLocate={handleLocate}
        onScanHere={handleScanHere}
        onToggleVillages={() => setShowVillages((prev) => !prev)}
        onClearScan={handleClearScan}
        onCancelScan={cancelScan}
        onOpenPanel={() => {
          setSelectedDetail(null);
          setOpsOpen(false);
          setBorePanelOpen(true);
        }}
        onClosePanel={() => setBorePanelOpen(false)}
        vesSurveys={vesSurveys}
        onOpenZone={openZone}
        onFocusZone={handleFlyToZone}
        onOpenVes={(z) => setVesModalZone(z)}
        onOpenValidation={() => setValidationOpen(true)}
        opsOpen={opsOpen}
        openAlertCount={openAlertCount}
        wsConnected={wsState === "connected"}
        onToggleOps={() => {
          setOpsOpen((prev) => {
            const next = !prev;
            if (next) {
              setSelectedDetail(null);
              setBorePanelOpen(false);
            }
            return next;
          });
        }}
      />

      <OpsPanel
        open={opsOpen}
        activeTab={opsTab}
        wsState={wsState}
        alerts={alerts}
        simulator={simulator}
        onChangeTab={setOpsTab}
        onClose={() => setOpsOpen(false)}
        onAlertsUpdated={setAlerts}
        onAlertSingleUpdated={(updated) =>
          setAlerts((prev) => prev.map((a) => (a.id === updated.id ? updated : a)))
        }
        onSimulatorUpdated={setSimulator}
        onImportComplete={reloadTelemetry}
        onSelectStationId={(id) => {
          void openStationById(id, true);
        }}
      />

      <ZoneDialog
        zone={selectedZone}
        analysis={boreAnalysis}
        villages={villages}
        onClose={() => setSelectedZone(null)}
        onShowOnGlobe={(zone) => {
          setSelectedZone(null);
          handleFlyToZone(zone);
        }}
      />

      <VesSurveyModal
        zone={vesModalZone}
        existingSurvey={vesModalZone ? (vesSurveys[vesPinKey(vesModalZone.lat, vesModalZone.lon)] ?? null) : null}
        onSave={(survey) => setVesSurveys(saveVesSurvey(survey))}
        onDelete={(key) => setVesSurveys(deleteVesSurvey(key))}
        onClose={() => setVesModalZone(null)}
      />

      <ValidationModal
        open={validationOpen}
        stations={stations}
        villages={villages}
        onClose={() => setValidationOpen(false)}
      />

      <div
        className={`glass-hint${detectMode ? " hint-active" : ""}${hasFloatingPanel ? " hint-compact-mobile" : ""}`}
        aria-live="polite"
      >
        {detectMode
          ? "Click points on the map to form a closed loop · Drag to pan · Esc to cancel"
          : viewMode === "3d"
            ? "Drag to spin 3D globe · Ctrl+Drag to tilt · Scroll to zoom · Click any station or village well"
            : "2D Precision Mode · Drag to pan · Scroll to zoom · Switch to 3D Globe anytime"}
      </div>
    </>
  );
}
