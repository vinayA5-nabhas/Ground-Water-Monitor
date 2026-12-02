import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { detectBorePoints, fetchBasins, fetchStationDetail, fetchStations, fetchVillageWells } from "./api";
import { BorePanel } from "./components/BorePanel";
import type { NearbyVillage } from "./components/BorePanel";
import { BoundaryBanner } from "./components/BoundaryBanner";
import { GlobeCanvas } from "./components/GlobeCanvas";
import { SideDrawer } from "./components/SideDrawer";
import { StationCard } from "./components/StationCard";
import { TopHud } from "./components/TopHud";
import { ZoneDialog } from "./components/ZoneDialog";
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
  BasinSummary,
  BoreAnalysisResponse,
  BoundsBox,
  CameraTarget,
  CandidateZone,
  GeoJsonBoundary,
  NominatimPlace,
  Station,
  StationDetail,
  VillageWell,
} from "./types";

const log = createLogger("app");

/** Largest corner count accepted for a land boundary (matches the backend limit). */
const MAX_CORNERS = 200;

export default function App() {
  const [basins, setBasins] = useState<BasinSummary[]>([]);
  const [stations, setStations] = useState<Station[]>([]);
  const [activeBasin, setActiveBasin] = useState("ALL");
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [soundOn, setSoundOn] = useState(() => soundFx.isEnabled());
  const [baseLayer, setBaseLayer] = useState<"satellite" | "streets">("satellite");
  const [showLabels, setShowLabels] = useState(true);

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
  const [showVillages, setShowVillages] = useState(true);

  const [fix, setFix] = useState<GpsFix | null>(null);
  const [locating, setLocating] = useState(false);
  const [locateError, setLocateError] = useState<string | null>(null);

  // Latest-request bookkeeping: a slow response must never replace a newer one.
  const stationRequestRef = useRef(0);
  const scanControllerRef = useRef<AbortController | null>(null);
  const locateCancelRef = useRef<(() => void) | null>(null);
  const locateTokenRef = useRef(0);

  useEffect(() => {
    Promise.all([fetchBasins(), fetchStations()])
      .then(([b, s]) => {
        setBasins(b);
        setStations(s);
      })
      .catch((err) => log.error("failed to load telemetry", err));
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
      }
    }
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [selectedZone, boundaryMode, detectMode, drawerOpen, selectedDetail, borePanelOpen]);

  const visibleStations = useMemo(
    () => (activeBasin === "ALL" ? stations : stations.filter((s) => s.basin === activeBasin)),
    [stations, activeBasin]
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
        if (shouldFly) {
          flyTo([detail.station.longitude, detail.station.latitude], 9.5);
        }
      } catch (err) {
        log.error("failed to fetch station details", err);
      }
    },
    [flyTo]
  );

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

  const hasFloatingPanel = Boolean(selectedDetail || borePanelOpen);

  return (
    <>
      <GlobeCanvas
        stations={visibleStations}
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
          setBorePanelOpen(true);
        }}
        onClosePanel={() => setBorePanelOpen(false)}
        onOpenZone={openZone}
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
