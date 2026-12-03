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
import { BoundaryBanner } from "./components/BoundaryBanner";
import { GlobeCanvas } from "./components/GlobeCanvas";
import { OpsPanel } from "./components/OpsPanel";
import type { OpsTab } from "./components/OpsPanel";
import { SideDrawer } from "./components/SideDrawer";
import { StationCard } from "./components/StationCard";
import { TopHud } from "./components/TopHud";
import { ZoneDialog } from "./components/ZoneDialog";
import { connectTelemetryStream } from "./stompClient";
import type { WsConnectionState } from "./stompClient";
import {
  boxAroundPoint,
  MAX_SCAN_SPAN_DEG,
  nearestPoint,
  polygonAreaSqM,
  polygonBounds,
} from "./domain";
import type { LatLon } from "./domain";
import { acquireBestFix } from "./location";
import type { GpsFix } from "./location";
import { createLogger } from "./logger";
import { soundFx } from "./soundFx";
import type {
  AnomalyAlert,
  BasinSummary,
  BoreAnalysisResponse,
  BoundsBox,
  CameraTarget,
  CandidateZone,
  GeoJsonBoundary,
  NominatimPlace,
  SimulatorStatus,
  Station,
  StationDetail,
  VillageWell,
} from "./types";

const log = createLogger("app");

/** Largest corner count accepted for a land boundary (matches the backend limit). */
const MAX_CORNERS = 200;

const UI_STATE_KEY = "aquaglobe.ui.v1";

interface PersistedUiState {
  basin?: string;
  stationId?: number | null;
  baseLayer?: "satellite" | "streets";
  showLabels?: boolean;
  showVillages?: boolean;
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
  };
}

export default function App() {
  const initialUi = useMemo(() => loadInitialUiState(), []);
  const [basins, setBasins] = useState<BasinSummary[]>([]);
  const [stations, setStations] = useState<Station[]>([]);
  const [activeBasin, setActiveBasin] = useState(initialUi.basin ?? "ALL");
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [soundOn, setSoundOn] = useState(() => soundFx.isEnabled());
  const [baseLayer, setBaseLayer] = useState<"satellite" | "streets">(initialUi.baseLayer ?? "satellite");
  const [showLabels, setShowLabels] = useState(initialUi.showLabels ?? true);

  const [selectedDetail, setSelectedDetail] = useState<StationDetail | null>(null);
  const [searchBoundary, setSearchBoundary] = useState<GeoJsonBoundary | null>(null);
  const [cameraTarget, setCameraTarget] = useState<CameraTarget | null>(null);

  const [detectMode, setDetectMode] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [scanError, setScanError] = useState<string | null>(null);
  const [boreAnalysis, setBoreAnalysis] = useState<BoreAnalysisResponse | null>(null);
  const [borePanelOpen, setBorePanelOpen] = useState(false);
  const [selectedZone, setSelectedZone] = useState<CandidateZone | null>(null);

  const [boundaryMode, setBoundaryMode] = useState(false);
  const [boundaryPoints, setBoundaryPoints] = useState<LatLon[]>([]);
  const [boundaryScanned, setBoundaryScanned] = useState(false);
  const [scannedBoundary, setScannedBoundary] = useState<LatLon[] | null>(null);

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

  // Persist active filters & selected station across full browser reloads (localStorage + URL query params)
  useEffect(() => {
    const selectedId = selectedDetail?.station.id ?? null;
    try {
      const payload: PersistedUiState = {
        basin: activeBasin,
        stationId: selectedId,
        baseLayer,
        showLabels,
        showVillages,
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
  }, [activeBasin, selectedDetail, baseLayer, showLabels, showVillages]);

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

  // Escape dismisses active drawing/box modes, drawers, or side panels when no modal is open.
  useEffect(() => {
    function handleKeyDown(e: KeyboardEvent) {
      if (e.key !== "Escape" || selectedZone) return;
      const activeTag = document.activeElement?.tagName;
      if (activeTag === "INPUT" || activeTag === "TEXTAREA") return;
      if (boundaryMode) {
        setBoundaryMode(false);
        setBoundaryPoints([]);
        return;
      }
      if (detectMode) {
        setDetectMode(false);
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
  }, [selectedZone, boundaryMode, detectMode, drawerOpen, selectedDetail, borePanelOpen, opsOpen]);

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

  // Area shown while drawing, and area of the boundary that was actually scanned
  const liveAreaSqM = boundaryMode && boundaryPoints.length >= 3 ? polygonAreaSqM(boundaryPoints) : null;
  const scannedAreaSqM = boundaryScanned && boundaryPoints.length >= 3 ? polygonAreaSqM(boundaryPoints) : null;

  const flyTo = useCallback((center: [number, number], zoom: number) => {
    setCameraTarget({ kind: "fly", center, zoom, nonce: Date.now() });
  }, []);

  const openStationById = useCallback(
    async (id: number, shouldFly = true) => {
      const requestId = ++stationRequestRef.current;
      try {
        const detail = await fetchStationDetail(id);
        if (requestId !== stationRequestRef.current) return; // a newer selection superseded this one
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

      if (place.boundingbox?.length === 4) {
        const [south, north, west, east] = place.boundingbox.map(Number);
        setCameraTarget({
          kind: "bounds",
          bounds: [
            [west, south],
            [east, north],
          ],
          nonce: Date.now(),
        });
      } else {
        flyTo([Number(place.lon), Number(place.lat)], 11);
      }
    },
    [flyTo]
  );

  const cancelScan = useCallback(() => {
    scanControllerRef.current?.abort();
    scanControllerRef.current = null;
    setScanning(false);
  }, []);

  /** Runs a scan over a box, or over a land boundary inside that box when `polygon` is given. */
  const runScan = useCallback(async (box: BoundsBox, polygon?: LatLon[]) => {
    // A new scan cancels any scan still in flight, so its late reply cannot overwrite this one.
    scanControllerRef.current?.abort();
    const controller = new AbortController();
    scanControllerRef.current = controller;

    setDetectMode(false);
    setBoundaryMode(false);
    setSelectedDetail(null);
    setBoreAnalysis(null);
    setSelectedZone(null);
    setScanError(null);
    setBoundaryScanned(Boolean(polygon));
    setScannedBoundary(polygon ? [...polygon] : null);
    if (!polygon) {
      setBoundaryPoints([]);
    }
    setOpsOpen(false);
    setBorePanelOpen(true);
    soundFx.playPop();

    const spanLat = box.maxLat - box.minLat;
    const spanLon = box.maxLon - box.minLon;
    log.info(polygon ? "boundary scan requested" : "box scan requested", {
      ...box,
      corners: polygon?.length ?? 0,
      spanLat: Number(spanLat.toFixed(4)),
      spanLon: Number(spanLon.toFixed(4)),
    });

    if (spanLat > MAX_SCAN_SPAN_DEG || spanLon > MAX_SCAN_SPAN_DEG) {
      // The server would refuse this area too; reject it here and save the round trip.
      setScanning(false);
      setScanError(
        `That area is too large (${spanLat.toFixed(2)}° × ${spanLon.toFixed(2)}°). ` +
          "Zoom in and draw a smaller area."
      );
      return;
    }

    setScanning(true);
    try {
      const result = await detectBorePoints(box, controller.signal, polygon);
      if (controller.signal.aborted) return;
      setBoreAnalysis(result);
      log.info("scan result", {
        zones: result.recommendations.length,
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
  }, []);

  const handleAreaSelected = useCallback((box: BoundsBox) => runScan(box), [runScan]);

  const handleToggleBoundary = useCallback(() => {
    if (boundaryMode) {
      setBoundaryMode(false);
      return;
    }
    setDetectMode(false);
    setSelectedDetail(null);
    setBorePanelOpen(false);
    setBoundaryPoints([]);
    setBoundaryScanned(false);
    setBoundaryMode(true);
    log.info("boundary drawing started");
  }, [boundaryMode]);

  const handleCancelBoundary = useCallback(() => {
    setBoundaryMode(false);
    setBoundaryPoints([]);
    log.info("boundary drawing cancelled");
  }, []);

  const handleBoundaryTap = useCallback((lat: number, lon: number) => {
    const corner: LatLon = [lat, lon];
    setBoundaryPoints((prev) => (prev.length >= MAX_CORNERS ? prev : [...prev, corner]));
    log.debug(`corner placed at ${lat.toFixed(5)}, ${lon.toFixed(5)}`);
  }, []);

  const handleUndoBoundary = useCallback(() => {
    setBoundaryPoints((prev) => prev.slice(0, -1));
  }, []);

  const handleAnalyseBoundary = useCallback(() => {
    if (boundaryPoints.length < 3) {
      setSelectedDetail(null);
      setBorePanelOpen(true);
      setScanError("Place at least three corners to close the boundary.");
      return;
    }
    runScan(polygonBounds(boundaryPoints), boundaryPoints);
  }, [boundaryPoints, runScan]);

  const handleLocate = useCallback(() => {
    locateCancelRef.current?.();
    const token = ++locateTokenRef.current;
    setLocating(true);
    setLocateError(null);
    setSelectedDetail(null);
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
    log.info("scan around my location", { accuracyM: Math.round(fix.accuracyM) });
    runScan(boxAroundPoint(fix.lat, fix.lon, 250));
  }, [fix, runScan]);

  const handleClearScan = useCallback(() => {
    cancelScan();
    setBoreAnalysis(null);
    setScanError(null);
    setBoundaryMode(false);
    setBoundaryPoints([]);
    setBoundaryScanned(false);
    setScannedBoundary(null);
    setBorePanelOpen(false);
    setSelectedZone(null);
    log.info("scan cleared");
  }, [cancelScan]);

  const handleFlyToZone = useCallback(
    (zone: CandidateZone) => {
      flyTo([zone.lon, zone.lat], 13.5);
    },
    [flyTo]
  );

  const openZone = useCallback((zone: CandidateZone) => {
    log.debug(`zone #${zone.rank} clicked`);
    setSelectedZone(zone);
  }, []);

  const hasFloatingPanel = Boolean(selectedDetail || borePanelOpen || opsOpen);

  return (
    <>
      <GlobeCanvas
        stations={visibleStations}
        stationAlertSeverity={stationAlertSeverity}
        baseLayer={baseLayer}
        showLabels={showLabels}
        detectMode={detectMode}
        searchBoundary={searchBoundary}
        boreAnalysis={boreAnalysis}
        cameraTarget={cameraTarget}
        onStationClick={(id) => openStationById(id, true)}
        onAreaSelected={handleAreaSelected}
        onZonePinClick={openZone}
        boundaryMode={boundaryMode}
        boundaryPoints={boundaryPoints}
        scannedBoundary={scannedBoundary}
        onBoundaryTap={handleBoundaryTap}
        userFix={fix}
        villages={villages}
        showVillages={showVillages}
      />

      <TopHud
        stations={stations}
        soundOn={soundOn}
        drawerOpen={drawerOpen}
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
          setSearchBoundary(null);
          flyTo([78.6, 17.6], 1.8);
        }}
        onToggleBaseLayer={() => setBaseLayer((prev) => (prev === "satellite" ? "streets" : "satellite"))}
        onToggleLabels={() => setShowLabels((prev) => !prev)}
        onSelectStation={(st) => {
          setSearchBoundary(null);
          openStationById(st.id, true);
        }}
        onSelectPlace={handleSelectPlace}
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

      {boundaryMode && (
        <BoundaryBanner
          corners={boundaryPoints.length}
          areaSqM={liveAreaSqM}
          scanning={scanning}
          onUndo={handleUndoBoundary}
          onAnalyse={handleAnalyseBoundary}
          onCancel={handleCancelBoundary}
        />
      )}

      <BorePanel
        detectMode={detectMode}
        boundaryMode={boundaryMode}
        scanning={scanning}
        locating={locating}
        error={scanError}
        analysis={boreAnalysis}
        panelOpen={borePanelOpen}
        boundaryAreaSqM={scannedAreaSqM}
        fix={fix}
        locateError={locateError}
        fixVillage={fixVillage}
        showVillages={showVillages}
        onToggleDetectMode={() => {
          setBoundaryMode(false);
          setDetectMode((prev) => !prev);
        }}
        onToggleBoundary={handleToggleBoundary}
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
        onOpenZone={openZone}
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

      <div
        className={`glass-hint${boundaryMode || detectMode ? " hint-active" : ""}${hasFloatingPanel ? " hint-compact-mobile" : ""}`}
        aria-live="polite"
      >
        {boundaryMode
          ? "Tap each corner of your land · Drag to pan · Esc to cancel"
          : detectMode
            ? "Click and drag to select an area · Zoom in for best resolution · Esc to cancel"
            : "Flick globe to spin · Scroll to zoom · Click any station or village well"}
      </div>
    </>
  );
}
