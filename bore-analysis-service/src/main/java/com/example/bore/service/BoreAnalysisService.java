package com.example.bore.service;

import com.example.bore.dto.BoreAnalysisDtos.BoreAnalysisRequest;
import com.example.bore.dto.BoreAnalysisDtos.BoreAnalysisResponse;
import com.example.bore.dto.BoreAnalysisDtos.CandidateZone;
import com.example.bore.dto.BoreAnalysisDtos.FactorScores;
import com.example.bore.dto.BoreAnalysisDtos.HeatmapCell;
import com.example.bore.geo.dto.GeoEnrichmentResponse;
import com.example.bore.geo.service.GeoEnrichmentService;
import com.example.bore.logging.MdcSupport;
import com.fasterxml.jackson.databind.JsonNode;
import java.time.Duration;
import java.time.Instant;
import java.time.format.DateTimeParseException;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Comparator;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import java.util.function.Predicate;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.Executor;
import java.util.concurrent.ExecutorService;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Qualifier;
import org.springframework.stereotype.Service;
import org.springframework.web.client.RestClient;

@Service
public class BoreAnalysisService {

    private static final Logger log = LoggerFactory.getLogger(BoreAnalysisService.class);
    private static final double EARTH_RADIUS_KM = 6371.0;
    private static final double METERS_PER_DEGREE = 111_320.0;

    /** Telemetry stability compares the latest reading with the last one at or before this age. */
    private static final Duration STABILITY_WINDOW = Duration.ofDays(3);
    /** A telemetry station further than this from the box centre does not count as "nearby". */
    private static final double NEARBY_TELEMETRY_KM = 80.0;
    private static final int MAX_TELEMETRY_STATIONS = 6;
    /** Minimum catchment span (~1.8 km) sent to geo-enrichment-service for small plots so TWI & nearby lakes resolve accurately. */
    private static final double MIN_CATCHMENT_SPAN_DEG = 0.016;

    /** Exact 1-meter pinpointing step always used to locate the true highest-scoring bore points. */
    private static final double FINE_SEARCH_STEP_METERS = 1.0;
    /** Maximum direct 1m-grid cells before switching to multi-stage coarse-to-1m refinement. */
    private static final int MAX_DIRECT_PRECISION_CELLS = 1600;
    /** Number of top coarse hotspots refined down to exact 1m spacing on larger polygons. */
    private static final int MAX_REFINEMENT_HOTSPOTS = 6;
    /** Half-width in 1m steps for final local refinement around each hotspot (15x15 = 225 pts). */
    private static final int REFINEMENT_HALF_STEPS = 7;

    private final RestClient client;
    private final GeoEnrichmentService geoEnrichmentService;
    private final Executor virtualExecutor;
    private final boolean useLegacyAbsoluteUrls;

    @Autowired
    public BoreAnalysisService(
            @Qualifier("telemetryRestClient") RestClient telemetryRestClient,
            GeoEnrichmentService geoEnrichmentService,
            @Qualifier("boreVirtualExecutor") ExecutorService boreVirtualExecutor
    ) {
        this.client = telemetryRestClient;
        this.geoEnrichmentService = geoEnrichmentService;
        this.virtualExecutor = MdcSupport.executor(boreVirtualExecutor);
        this.useLegacyAbsoluteUrls = false;
    }

    /**
     * Backward-compatible constructor for existing HTTP-mocking unit tests.
     * In production/Northflank runtime, Spring wires the @Autowired 3-argument constructor above.
     */
    public BoreAnalysisService(
            RestClient.Builder restClientBuilder,
            ExecutorService boreVirtualExecutor
    ) {
        this.client = restClientBuilder.build();
        this.geoEnrichmentService = null;
        this.virtualExecutor = MdcSupport.executor(boreVirtualExecutor);
        this.useLegacyAbsoluteUrls = true;
    }

    public BoreAnalysisResponse analyzeArea(BoreAnalysisRequest req) {
        long startNanos = System.nanoTime();
        List<double[]> polygon = toPolygon(req.polygon());
        Integer precisionMeters = normalizePrecision(req.precisionMeters());
        int gridN = polygon != null
                ? clampInt(req.gridResolution() == null ? 16 : req.gridResolution(), 10, 24)
                : clampInt(req.gridResolution() == null ? 10 : req.gridResolution(), 6, 16);
        int topCount = clampInt(req.topCount() == null ? 3 : req.topCount(), 1, 5);

        log.info("scan start: lat {}..{}, lon {}..{}, corners={}, precision={}m, top={}",
                req.minLat(), req.maxLat(), req.minLon(), req.maxLon(),
                polygon == null ? 0 : polygon.size(),
                precisionMeters == null ? "auto" : precisionMeters,
                topCount);

        double centerLat = (req.minLat() + req.maxLat()) / 2.0;
        double centerLon = (req.minLon() + req.maxLon()) / 2.0;
        double cosLat = Math.max(0.05, Math.cos(Math.toRadians(centerLat)));

        // Expand small farm plots (< 1.8 km) to a buffered watershed catchment for DEM TWI & surface water context
        double halfLatSpan = Math.max((req.maxLat() - req.minLat()) / 2.0, MIN_CATCHMENT_SPAN_DEG / 2.0);
        double halfLonSpan = Math.max((req.maxLon() - req.minLon()) / 2.0, MIN_CATCHMENT_SPAN_DEG / (2.0 * cosLat));
        boolean expandedCatchment = (req.maxLat() - req.minLat()) < MIN_CATCHMENT_SPAN_DEG
                || (req.maxLon() - req.minLon()) < MIN_CATCHMENT_SPAN_DEG;
        double geoMinLat = expandedCatchment ? clamp(centerLat - halfLatSpan, -89.9, 89.9) : req.minLat();
        double geoMaxLat = expandedCatchment ? clamp(centerLat + halfLatSpan, -89.9, 89.9) : req.maxLat();
        double geoMinLon = expandedCatchment ? clamp(centerLon - halfLonSpan, -179.9, 179.9) : req.minLon();
        double geoMaxLon = expandedCatchment ? clamp(centerLon + halfLonSpan, -179.9, 179.9) : req.maxLon();

        // 1. Parallel fan-out via virtual threads: telemetry HTTP + in-process geo enrichment
        CompletableFuture<List<StationSample>> stationsFuture = CompletableFuture.supplyAsync(
                () -> fetchEnrichedStations(centerLat, centerLon), virtualExecutor);
        CompletableFuture<GeoSnapshot> geoFuture = CompletableFuture.supplyAsync(
                () -> loadGeoSnapshot(geoMinLat, geoMaxLat, geoMinLon, geoMaxLon), virtualExecutor);

        CompletableFuture.allOf(stationsFuture, geoFuture).join();

        List<StationSample> stations = stationsFuture.join().stream()
                .filter(StationSample::hasData)
                .toList();
        GeoSnapshot geo = geoFuture.join();
        log.debug("geo live flags: elevation={}, surfaceWater={}, climate={}",
                geo.elevLive(), geo.waterLive(), geo.climateLive());

        List<ElevPoint> elevPoints = geo.elevPoints();
        boolean elevLive = geo.elevLive() && !elevPoints.isEmpty();
        CatchmentHydrology hydrology = elevLive
                ? CatchmentHydrology.build(
                        geoMinLat, geoMaxLat, geoMinLon, geoMaxLon,
                        elevPoints.stream()
                                .map(p -> new CatchmentHydrology.DemPoint(p.lat(), p.lon(), p.elev()))
                                .toList())
                : null;

        List<WaterPoint> waterPoints = geo.waterPoints();
        boolean waterLive = geo.waterLive();

        Double annualRain = geo.annualRainfallMm();
        Double soilMoisture = geo.soilMoisture();
        boolean climateLive = geo.climateLive() && annualRain != null;
        Double climateScore = climateLive ? scoreClimate(annualRain, soilMoisture) : null;

        List<String> sourcesUsed = new ArrayList<>();
        boolean hasNearbyTelemetry = !stations.isEmpty()
                && stations.getFirst().distanceToCenterKm() <= NEARBY_TELEMETRY_KM;
        if (hasNearbyTelemetry) sourcesUsed.add("Telemetry Piezometer Network (IDW)");
        if (elevLive) sourcesUsed.add("SRTM 30m DEM · Catchment TWI & D8 Flow");
        if (waterLive) sourcesUsed.add("OSM Overpass Surface Water (" + waterPoints.size() + " features)");
        if (climateLive) sourcesUsed.add("Open-Meteo 365-Day Rainfall & Soil Moisture");
        if (precisionMeters != null) {
            sourcesUsed.add("Interpolated Grid Refinement (1m step)");
        }

        if (!hasNearbyTelemetry) {
            log.info("no telemetry station within {} km of the box centre; telemetry factor skipped ({} stations with data in total)",
                    NEARBY_TELEMETRY_KM, stations.size());
        }
        if (!elevLive) log.warn("terrain factor skipped: no live elevation data");
        if (!waterLive) log.warn("surface-water factor skipped: no live Overpass data");
        if (!climateLive) log.warn("rainfall/soil factor skipped: no live Open-Meteo data");

        // 2. Spatial scoring strictly inside the closed loop.
        // Always refine to exact 1m spacing regardless of the 1m / 5m / 10m display radius so the
        // returned bore points are ALWAYS the true highest-scoring locations inside the drawn area.
        double latStep;
        double lonStep;
        List<ScoredCell> candidatePool = new ArrayList<>();
        List<HeatmapCell> heatmap = new ArrayList<>();

        if (precisionMeters != null) {
            double fineLatStep = FINE_SEARCH_STEP_METERS / METERS_PER_DEGREE;
            double fineLonStep = FINE_SEARCH_STEP_METERS / (METERS_PER_DEGREE * cosLat);
            double boxHeightM = (req.maxLat() - req.minLat()) * METERS_PER_DEGREE;
            double boxWidthM = (req.maxLon() - req.minLon()) * METERS_PER_DEGREE * cosLat;
            long estRows = Math.max(1L, (long) Math.ceil(boxHeightM / FINE_SEARCH_STEP_METERS));
            long estCols = Math.max(1L, (long) Math.ceil(boxWidthM / FINE_SEARCH_STEP_METERS));
            boolean directMode = (estRows <= MAX_DIRECT_PRECISION_CELLS)
                    && (estCols <= MAX_DIRECT_PRECISION_CELLS)
                    && (estRows * estCols <= MAX_DIRECT_PRECISION_CELLS);

            if (directMode) {
                // Small plot (<= ~40m x 40m): evaluate EVERY 1m point inside the closed loop
                int rows = (int) estRows;
                int cols = (int) estCols;
                latStep = fineLatStep;
                lonStep = fineLonStep;
                double startLat = req.minLat() + Math.max(0.0, (req.maxLat() - req.minLat()) - rows * fineLatStep) / 2.0;
                double startLon = req.minLon() + Math.max(0.0, (req.maxLon() - req.minLon()) - cols * fineLonStep) / 2.0;

                for (int r = 0; r < rows; r++) {
                    double lat = startLat + (r + 0.5) * fineLatStep;
                    for (int c = 0; c < cols; c++) {
                        double lon = startLon + (c + 0.5) * fineLonStep;
                        if (!isStrictlyInside(lat, lon, polygon)) continue;
                        ScoredCell cell = scoreCell(
                                lat, lon, fineLatStep, fineLonStep,
                                stations, hasNearbyTelemetry,
                                hydrology,
                                waterPoints, waterLive, climateScore
                        );
                        candidatePool.add(cell);
                        heatmap.add(new HeatmapCell(round6(lat), round6(lon), round1(cell.totalScore)));
                    }
                }
                log.info("direct 1m peak search evaluated {} interior cells ({}x{} box, target radius {}m)",
                        candidatePool.size(), rows, cols, precisionMeters);
            } else {
                // Stage 1: Dense overview sweep strictly inside the closed loop (also builds heatmap)
                int coarseN = Math.max(gridN, 20);
                latStep = (req.maxLat() - req.minLat()) / coarseN;
                lonStep = (req.maxLon() - req.minLon()) / coarseN;
                List<ScoredCell> coarseCells = scanGrid(
                        req, coarseN, latStep, lonStep, polygon,
                        stations, hasNearbyTelemetry,
                        hydrology,
                        waterPoints, waterLive, climateScore,
                        heatmap
                );
                if (polygon != null && coarseCells.isEmpty()) {
                    int fineN = 36;
                    latStep = (req.maxLat() - req.minLat()) / fineN;
                    lonStep = (req.maxLon() - req.minLon()) / fineN;
                    coarseCells = scanGrid(
                            req, fineN, latStep, lonStep, polygon,
                            stations, hasNearbyTelemetry,
                            hydrology,
                            waterPoints, waterLive, climateScore,
                            heatmap
                    );
                }

                // Stage 2: Radius-independent coarse hotspot selection -> intermediate zoom -> exact 1m peak pinpointing
                coarseCells.sort(Comparator.comparingDouble(ScoredCell::totalScore).reversed());
                double coarseDiagKm = haversineKm(req.minLat(), req.minLon(), req.maxLat(), req.maxLon());
                double hotspotSpreadKm = Math.max(0.015, Math.min(0.25, coarseDiagKm * 0.14));
                List<ScoredCell> hotspots = new ArrayList<>();
                for (ScoredCell c : coarseCells) {
                    boolean tooClose = hotspots.stream()
                            .anyMatch(h -> haversineKm(h.lat, h.lon, c.lat, c.lon) < hotspotSpreadKm);
                    if (!tooClose) {
                        hotspots.add(c);
                        if (hotspots.size() >= MAX_REFINEMENT_HOTSPOTS) break;
                    }
                }
                for (ScoredCell c : coarseCells) {
                    if (hotspots.size() >= Math.max(topCount, 3)) break;
                    if (!hotspots.contains(c)) hotspots.add(c);
                }

                double coarseStepM = Math.max(latStep * METERS_PER_DEGREE, lonStep * METERS_PER_DEGREE * cosLat);
                Set<String> seenKeys = new HashSet<>();

                for (ScoredCell h : hotspots) {
                    ScoredCell localBest = h;
                    if (isStrictlyInside(h.lat, h.lon, polygon) && seenKeys.add(coordKey(h.lat, h.lon))) {
                        candidatePool.add(h);
                    }

                    // Level 1: If coarse cell is wider than 10m, narrow down across the coarse cell first
                    if (coarseStepM > 10.0) {
                        double midStepM = Math.max(5.0, coarseStepM / 4.0);
                        double midLatStep = midStepM / METERS_PER_DEGREE;
                        double midLonStep = midStepM / (METERS_PER_DEGREE * cosLat);
                        for (int dr = -3; dr <= 3; dr++) {
                            double lat = h.lat + dr * midLatStep;
                            if (lat < req.minLat() || lat > req.maxLat()) continue;
                            for (int dc = -3; dc <= 3; dc++) {
                                double lon = h.lon + dc * midLonStep;
                                if (lon < req.minLon() || lon > req.maxLon()) continue;
                                if (!isStrictlyInside(lat, lon, polygon)) continue;
                                ScoredCell cell = scoreCell(
                                        lat, lon, midLatStep, midLonStep,
                                        stations, hasNearbyTelemetry,
                                        hydrology,
                                        waterPoints, waterLive, climateScore
                                );
                                if (seenKeys.add(coordKey(lat, lon))) {
                                    candidatePool.add(cell);
                                }
                                if (cell.totalScore > localBest.totalScore) {
                                    localBest = cell;
                                }
                            }
                        }
                    }

                    // Level 2: Exact 1m refinement around the true local peak
                    for (int dr = -REFINEMENT_HALF_STEPS; dr <= REFINEMENT_HALF_STEPS; dr++) {
                        double lat = localBest.lat + dr * fineLatStep;
                        if (lat < req.minLat() || lat > req.maxLat()) continue;
                        for (int dc = -REFINEMENT_HALF_STEPS; dc <= REFINEMENT_HALF_STEPS; dc++) {
                            double lon = localBest.lon + dc * fineLonStep;
                            if (lon < req.minLon() || lon > req.maxLon()) continue;
                            if (!isStrictlyInside(lat, lon, polygon)) continue;
                            if (!seenKeys.add(coordKey(lat, lon))) continue;
                            candidatePool.add(scoreCell(
                                    lat, lon, fineLatStep, fineLonStep,
                                    stations, hasNearbyTelemetry,
                                    hydrology,
                                    waterPoints, waterLive, climateScore
                            ));
                        }
                    }
                }
                log.info("multi-stage 1m peak search: {} coarse cells, {} hotspots -> {} interior candidates (target radius {}m)",
                        coarseCells.size(), hotspots.size(), candidatePool.size(), precisionMeters);
            }
        } else {
            // Legacy grid path when precisionMeters is omitted
            latStep = (req.maxLat() - req.minLat()) / gridN;
            lonStep = (req.maxLon() - req.minLon()) / gridN;
            candidatePool = scanGrid(
                    req, gridN, latStep, lonStep, polygon,
                    stations, hasNearbyTelemetry,
                    hydrology,
                    waterPoints, waterLive, climateScore,
                    heatmap
            );
            if (polygon != null && candidatePool.isEmpty()) {
                int fineN = 32;
                latStep = (req.maxLat() - req.minLat()) / fineN;
                lonStep = (req.maxLon() - req.minLon()) / fineN;
                candidatePool = scanGrid(
                        req, fineN, latStep, lonStep, polygon,
                        stations, hasNearbyTelemetry,
                        hydrology,
                        waterPoints, waterLive, climateScore,
                        heatmap
                );
            }
        }

        // 2b. Guaranteed interior scanline fallback for tiny, narrow, or concave polygons
        if (polygon != null && candidatePool.isEmpty()) {
            List<double[]> interiorPts = sampleInteriorScanlines(req, polygon);
            double fallbackLatStep = precisionMeters != null ? FINE_SEARCH_STEP_METERS / METERS_PER_DEGREE : latStep;
            double fallbackLonStep = precisionMeters != null ? FINE_SEARCH_STEP_METERS / (METERS_PER_DEGREE * cosLat) : lonStep;
            for (double[] pt : interiorPts) {
                if (!isStrictlyInside(pt[0], pt[1], polygon)) continue;
                ScoredCell cell = scoreCell(
                        pt[0], pt[1], fallbackLatStep, fallbackLonStep,
                        stations, hasNearbyTelemetry,
                        hydrology,
                        waterPoints, waterLive, climateScore
                );
                candidatePool.add(cell);
                heatmap.add(new HeatmapCell(round6(pt[0]), round6(pt[1]), round1(cell.totalScore)));
            }
            if (!candidatePool.isEmpty()) {
                log.info("scanline interior fallback rescued {} guaranteed interior points", candidatePool.size());
            }
        }

        if (candidatePool.isEmpty()) {
            log.warn("no scan cells strictly inside the closed loop (polygon area too small or degenerate)");
        }

        // 3. Pure-score Non-Maximum Suppression strictly inside the closed loop.
        // Always picks the TRUE top-scoring points (never shifts or discards the #1 optimum when
        // switching the 1m / 5m / 10m target radius used to mark the surrounding search area).
        candidatePool.sort(Comparator.comparingDouble(ScoredCell::totalScore).reversed());
        double boxDiagKm = haversineKm(req.minLat(), req.minLon(), req.maxLat(), req.maxLon());
        double primarySepKm = precisionMeters != null
                ? Math.max(0.015, Math.min(0.25, boxDiagKm * 0.22))
                : Math.max(0.25, boxDiagKm * 0.22);

        List<ScoredCell> chosen = new ArrayList<>();
        pickPeaks(candidatePool, chosen, topCount, primarySepKm,
                c -> isStrictlyInside(c.lat, c.lon, polygon));
        if (precisionMeters != null && chosen.size() < topCount) {
            pickPeaks(candidatePool, chosen, topCount, Math.min(0.008, primarySepKm * 0.5),
                    c -> isStrictlyInside(c.lat, c.lon, polygon));
        }
        if (precisionMeters != null && chosen.size() < topCount) {
            pickPeaks(candidatePool, chosen, topCount, 0.003,
                    c -> isStrictlyInside(c.lat, c.lon, polygon));
        }

        List<CandidateZone> recommendations = new ArrayList<>();
        int rank = 1;
        for (ScoredCell cell : chosen) {
            recommendations.add(buildCandidateZone(rank++, cell, sourcesUsed.size(), hasNearbyTelemetry, precisionMeters));
        }

        long elapsedMs = (System.nanoTime() - startNanos) / 1_000_000L;
        for (CandidateZone z : recommendations) {
            log.info("zone #{}: {}, {} score {} ({}) confidence {}, radius {} m",
                    z.rank(), z.lat(), z.lon(), z.suitabilityScore(), z.grade(), z.confidence(), z.targetRadiusMeters());
        }
        log.info("scan done in {} ms: {} stations with data, {} sources, {} zones",
                elapsedMs, stations.size(), sourcesUsed.size(), recommendations.size());

        String advisory = precisionMeters != null
                ? "Ranked using Catchment TWI, D8 drainage convergence, surface water recharge, and piezometer IDW. "
                + "The " + precisionMeters + "m circle marks your on-site survey zone—confirm exact hard-rock fracture depth with a Schlumberger VES resistivity survey (button on each card) before drilling."
                : "Software/GIS screening identifies high-potential candidate zones (100m-250m radius). "
                + "In hard-rock terrain, verify exact fracture depth with an on-site VES electrical resistivity survey before drilling.";

        return new BoreAnalysisResponse(
                req.minLat(), req.maxLat(), req.minLon(), req.maxLon(),
                round6(latStep), round6(lonStep),
                precisionMeters,
                Instant.now(), elapsedMs, stations.size(),
                sourcesUsed, advisory, recommendations, heatmap
        );
    }

    private List<ScoredCell> scanGrid(
            BoreAnalysisRequest req,
            int gridN,
            double latStep,
            double lonStep,
            List<double[]> polygon,
            List<StationSample> stations,
            boolean hasNearbyTelemetry,
            CatchmentHydrology hydrology,
            List<WaterPoint> waterPoints,
            boolean waterLive,
            Double climateScore,
            List<HeatmapCell> heatmapOut
    ) {
        List<ScoredCell> out = new ArrayList<>(gridN * gridN);
        for (int r = 0; r < gridN; r++) {
            double lat = req.minLat() + (r + 0.5) * latStep;
            for (int c = 0; c < gridN; c++) {
                double lon = req.minLon() + (c + 0.5) * lonStep;
                if (!isStrictlyInside(lat, lon, polygon)) {
                    continue;
                }
                ScoredCell cell = scoreCell(
                        lat, lon, latStep, lonStep,
                        stations, hasNearbyTelemetry,
                        hydrology,
                        waterPoints, waterLive, climateScore
                );
                out.add(cell);
                heatmapOut.add(new HeatmapCell(round6(lat), round6(lon), round1(cell.totalScore)));
            }
        }
        return out;
    }

    /**
     * Finds guaranteed strictly-interior points for narrow, tiny, or concave polygons by intersecting
     * horizontal scanlines with polygon edges and taking the midpoint of each interior span.
     */
    private static List<double[]> sampleInteriorScanlines(BoreAnalysisRequest req, List<double[]> poly) {
        List<double[]> pts = new ArrayList<>();
        int scanlines = 16;
        double spanLat = req.maxLat() - req.minLat();
        int n = poly.size();

        for (int s = 1; s < scanlines; s++) {
            double lat = req.minLat() + (spanLat * s) / scanlines;
            List<Double> intersections = new ArrayList<>();
            for (int i = 0, j = n - 1; i < n; j = i++) {
                double yi = poly.get(i)[0];
                double xi = poly.get(i)[1];
                double yj = poly.get(j)[0];
                double xj = poly.get(j)[1];
                if ((yi > lat) != (yj > lat)) {
                    double x = xi + ((lat - yi) * (xj - xi)) / (yj - yi);
                    intersections.add(x);
                }
            }
            Collections.sort(intersections);
            for (int k = 0; k + 1 < intersections.size(); k += 2) {
                double midLon = (intersections.get(k) + intersections.get(k + 1)) / 2.0;
                if (isStrictlyInside(lat, midLon, poly)) {
                    pts.add(new double[] { lat, midLon });
                }
            }
        }
        return pts;
    }

    private static Integer normalizePrecision(Integer value) {
        if (value == null) return null;
        if (value == 1 || value == 5 || value == 10) return value;
        return 10;
    }

    private void pickPeaks(
            List<ScoredCell> candidates,
            List<ScoredCell> chosen,
            int topCount,
            double minSeparationKm,
            Predicate<ScoredCell> filter
    ) {
        for (ScoredCell candidate : candidates) {
            if (chosen.size() >= topCount) break;
            if (chosen.contains(candidate) || !filter.test(candidate)) continue;
            boolean tooClose = chosen.stream()
                    .anyMatch(prev -> haversineKm(prev.lat, prev.lon, candidate.lat, candidate.lon) < minSeparationKm);
            if (!tooClose) {
                chosen.add(candidate);
            }
        }
    }

    /** Checks both raw and 6-decimal rounded coordinates so rounding can never place a pin outside the loop. */
    private static boolean isStrictlyInside(double lat, double lon, List<double[]> polygon) {
        if (polygon == null) return true;
        return insidePolygon(lat, lon, polygon) && insidePolygon(round6(lat), round6(lon), polygon);
    }

    private static String coordKey(double lat, double lon) {
        return Math.round(lat * 1_000_000.0) + ":" + Math.round(lon * 1_000_000.0);
    }

    /**
     * Converts the request's [lat, lon] corners into a non-self-intersecting closed loop via 2-opt
     * edge uncrossing so out-of-order clicks (e.g. Z-order corners) form a clean straight boundary.
     */
    private static List<double[]> toPolygon(List<List<Double>> corners) {
        if (corners == null || corners.isEmpty()) {
            return null;
        }
        List<double[]> pts = new ArrayList<>(corners.size());
        for (List<Double> c : corners) {
            pts.add(new double[] { c.get(0), c.get(1) });
        }
        return uncrossPolygon(pts);
    }

    static List<double[]> uncrossPolygon(List<double[]> pts) {
        int n = pts.size();
        if (n < 4) return pts;

        double lat0 = 0.0, lon0 = 0.0;
        for (double[] p : pts) {
            lat0 += p[0];
            lon0 += p[1];
        }
        lat0 /= n;
        lon0 /= n;
        double cosLat = Math.max(0.05, Math.cos(Math.toRadians(lat0)));

        double[] xs = new double[n];
        double[] ys = new double[n];
        int[] order = new int[n];
        for (int i = 0; i < n; i++) {
            xs[i] = (pts.get(i)[1] - lon0) * cosLat;
            ys[i] = pts.get(i)[0] - lat0;
            order[i] = i;
        }

        int maxIters = Math.min(400, n * n * 2);
        for (int iter = 0; iter < maxIters; iter++) {
            boolean improved = false;
            for (int i = 0; i < n; i++) {
                int ai = order[i];
                int bi = order[(i + 1) % n];
                for (int j = i + 2; j < n; j++) {
                    if (i == 0 && j == n - 1) continue;
                    int ci = order[j];
                    int di = order[(j + 1) % n];
                    int hit = segmentsIntersect(xs[ai], ys[ai], xs[bi], ys[bi], xs[ci], ys[ci], xs[di], ys[di]);
                    if (hit == 0) continue;
                    double oldLen = Math.hypot(xs[ai] - xs[bi], ys[ai] - ys[bi])
                            + Math.hypot(xs[ci] - xs[di], ys[ci] - ys[di]);
                    double newLen = Math.hypot(xs[ai] - xs[ci], ys[ai] - ys[ci])
                            + Math.hypot(xs[bi] - xs[di], ys[bi] - ys[di]);
                    if (hit == 2 || newLen < oldLen - 1e-12) {
                        int lo = i + 1, hi = j;
                        while (lo < hi) {
                            int tmp = order[lo];
                            order[lo] = order[hi];
                            order[hi] = tmp;
                            lo++;
                            hi--;
                        }
                        improved = true;
                        break;
                    }
                }
                if (improved) break;
            }
            if (!improved) break;
        }

        List<double[]> ordered = new ArrayList<>(n);
        for (int idx : order) {
            ordered.add(pts.get(idx));
        }
        return ordered;
    }

    /** Returns 2 for a proper crossing, 1 for a collinear/touching overlap, or 0 for disjoint segments. */
    private static int segmentsIntersect(
            double x1, double y1, double x2, double y2,
            double x3, double y3, double x4, double y4
    ) {
        double eps = 1e-12;
        double d1 = (x4 - x3) * (y1 - y3) - (y4 - y3) * (x1 - x3);
        double d2 = (x4 - x3) * (y2 - y3) - (y4 - y3) * (x2 - x3);
        double d3 = (x2 - x1) * (y3 - y1) - (y2 - y1) * (x3 - x1);
        double d4 = (x2 - x1) * (y4 - y1) - (y2 - y1) * (x4 - x1);
        boolean proper = ((d1 > eps && d2 < -eps) || (d1 < -eps && d2 > eps))
                && ((d3 > eps && d4 < -eps) || (d3 < -eps && d4 > eps));
        if (proper) return 2;
        if ((Math.abs(d1) <= eps && onSegment(x3, y3, x1, y1, x4, y4, eps))
                || (Math.abs(d2) <= eps && onSegment(x3, y3, x2, y2, x4, y4, eps))
                || (Math.abs(d3) <= eps && onSegment(x1, y1, x3, y3, x2, y2, eps))
                || (Math.abs(d4) <= eps && onSegment(x1, y1, x4, y4, x2, y2, eps))) {
            return 1;
        }
        return 0;
    }

    private static boolean onSegment(double px, double py, double qx, double qy, double rx, double ry, double eps) {
        return qx >= Math.min(px, rx) - eps && qx <= Math.max(px, rx) + eps
                && qy >= Math.min(py, ry) - eps && qy <= Math.max(py, ry) + eps;
    }

    /** Even-odd ray casting: true when (lat, lon) lies inside the polygon. */
    static boolean insidePolygon(double lat, double lon, List<double[]> poly) {
        boolean inside = false;
        int n = poly.size();
        for (int i = 0, j = n - 1; i < n; j = i++) {
            double yi = poly.get(i)[0];
            double xi = poly.get(i)[1];
            double yj = poly.get(j)[0];
            double xj = poly.get(j)[1];
            if ((yi > lat) != (yj > lat) && lon < (xj - xi) * (lat - yi) / (yj - yi) + xi) {
                inside = !inside;
            }
        }
        return inside;
    }

    private ScoredCell scoreCell(
            double lat, double lon, double latStep, double lonStep,
            List<StationSample> stations, boolean useTelemetry,
            CatchmentHydrology hydrology,
            List<WaterPoint> waterPoints, boolean waterLive, Double climateScore
    ) {
        double weightedSum = 0.0;
        double weightTotal = 0.0;
        List<String> reasons = new ArrayList<>();

        // Factor 1: Telemetry IDW + headroom + stability (35%)
        Double telemetryScore = null;
        Double estDepth = null;
        String nearestCode = null;
        Double nearestStationKm = null;

        if (!stations.isEmpty()) {
            StationSample nearest = stations.stream()
                    .min(Comparator.comparingDouble(s -> haversineKm(lat, lon, s.lat, s.lon)))
                    .orElse(stations.getFirst());
            nearestCode = nearest.code;
            nearestStationKm = round2(haversineKm(lat, lon, nearest.lat, nearest.lon));

            if (useTelemetry) {
                double wDepthNum = 0, wWarnNum = 0, wStabNum = 0, wDen = 0;
                for (StationSample s : stations) {
                    double d = Math.max(0.25, haversineKm(lat, lon, s.lat, s.lon));
                    double w = 1.0 / (d * d);
                    wDepthNum += w * s.waterDepthMeters;
                    wWarnNum += w * s.warningMeters;
                    wStabNum += w * s.stabilityScore;
                    wDen += w;
                }
                estDepth = round2(wDepthNum / wDen);
                double interpWarn = wWarnNum / wDen;
                double depthPart = clamp(100.0 - (estDepth * 2.2), 15.0, 98.0);
                double headroomPart = interpWarn > 0
                        ? clamp(((interpWarn - estDepth) / interpWarn) * 100.0 + 45.0, 10.0, 98.0)
                        : 65.0;
                double stabilityPart = wStabNum / wDen;
                telemetryScore = round1(depthPart * 0.45 + headroomPart * 0.30 + stabilityPart * 0.25);

                weightedSum += telemetryScore * 0.35;
                weightTotal += 0.35;
                reasons.add(String.format(Locale.US, "Est. depth %.1fm near %s (%.1f km)",
                        estDepth, nearestCode, nearestStationKm));
            }
        }

        // Factor 2: Catchment TWI, D8 drainage convergence, TPI valley position & lithology (30%)
        Double terrainScore = null;
        Double cellElev = null;
        if (hydrology != null) {
            CatchmentHydrology.HydrologySample h = hydrology.sample(lat, lon);
            cellElev = h.elevationMeters();
            terrainScore = h.terrainScore();

            weightedSum += terrainScore * 0.30;
            weightTotal += 0.30;
            reasons.add(String.format(Locale.US, "Catchment TWI %.1f · %s (TPI %+.1fm, %.0fm to drainage axis)",
                    h.twi(), h.landformLabel(), h.tpiMeters(), h.distToDrainageAxisM()));
            reasons.add(String.format(Locale.US, "%s · %.0fm elev (%.1f deg slope, typical target %s)",
                    h.profile().provinceName(), h.elevationMeters(), h.slopeDeg(), h.profile().typicalTargetDepth()));
        }

        // Factor 3: Surface water recharge proximity, feature quality & local recharge density (20%)
        Double surfaceScore = null;
        String nearestWater = null;
        Double nearestWaterKm = null;
        if (waterLive) {
            if (!waterPoints.isEmpty()) {
                WaterPoint closest = null;
                double minDist = Double.POSITIVE_INFINITY;
                double bestWeightedScore = 0.0;
                int nearbyBodies = 0;
                for (WaterPoint wp : waterPoints) {
                    double d = haversineKm(lat, lon, wp.lat, wp.lon);
                    if (d < minDist) {
                        minDist = d;
                        closest = wp;
                    }
                    if (d <= 3.0) nearbyBodies++;
                    double weighted = scoreWaterFeature(d, wp.type);
                    if (weighted > bestWeightedScore) {
                        bestWeightedScore = weighted;
                    }
                }
                nearestWater = closest.name + " (" + closest.type + ")";
                nearestWaterKm = round2(minDist);
                double densityBonus = Math.min(8.0, Math.max(0, nearbyBodies - 1) * 2.5);
                surfaceScore = round1(clamp(bestWeightedScore + densityBonus, 20.0, 97.0));
                if (nearbyBodies > 1) {
                    reasons.add(String.format(Locale.US, "%.2f km from %s (%d recharge bodies within 3 km)",
                            minDist, closest.name, nearbyBodies));
                } else {
                    reasons.add(String.format(Locale.US, "%.2f km from %s (%s)", minDist, closest.name, closest.type));
                }
            } else {
                surfaceScore = 40.0;
                reasons.add("No major OSM surface water mapped inside catchment");
            }
            weightedSum += surfaceScore * 0.20;
            weightTotal += 0.20;
        }

        // Factor 4: Climate rainfall & deep soil moisture (15%)
        if (climateScore != null) {
            weightedSum += climateScore * 0.15;
            weightTotal += 0.15;
            reasons.add(String.format(Locale.US, "365-day recharge score %.0f/100", climateScore));
        }

        double total = weightTotal > 0 ? (weightedSum / weightTotal) : 50.0;
        return new ScoredCell(
                lat, lon, total, estDepth, cellElev,
                nearestWater, nearestWaterKm, nearestCode, nearestStationKm,
                new FactorScores(telemetryScore, terrainScore, surfaceScore, climateScore),
                reasons
        );
    }

    private CandidateZone buildCandidateZone(
            int rank,
            ScoredCell cell,
            int activeSources,
            boolean hasNearbyTelemetry,
            Integer precisionMeters
    ) {
        double score = round1(cell.totalScore);
        String grade = score >= 78 ? "EXCELLENT" : score >= 62 ? "GOOD" : score >= 46 ? "MODERATE" : "LOW";
        String confidence = (activeSources >= 3 && hasNearbyTelemetry) ? "HIGH"
                : activeSources >= 2 ? "MEDIUM" : "LOW";
        int radius = precisionMeters != null
                ? precisionMeters
                : ("HIGH".equals(confidence) ? 120 : "MEDIUM".equals(confidence) ? 180 : 250);

        return new CandidateZone(
                rank, round6(cell.lat), round6(cell.lon), radius, score, grade, confidence,
                cell.estDepth, cell.cellElev, cell.nearestWater, cell.nearestWaterKm,
                cell.nearestStationCode, cell.nearestStationKm, cell.factors, cell.reasons
        );
    }

    private List<StationSample> fetchEnrichedStations(double centerLat, double centerLon) {
        try {
            JsonNode arr = client.get()
                    .uri(useLegacyAbsoluteUrls ? "http://telemetry-service/api/stations" : "/api/stations")
                    .retrieve()
                    .body(JsonNode.class);
            if (arr == null || !arr.isArray()) return List.of();

            List<StationRaw> all = new ArrayList<>();
            for (JsonNode n : arr) {
                if (n.hasNonNull("latitude") && n.hasNonNull("longitude")) {
                    double lat = n.get("latitude").asDouble();
                    double lon = n.get("longitude").asDouble();
                    all.add(new StationRaw(
                            n.path("id").asLong(),
                            n.path("stationCode").asText("ST"),
                            lat, lon,
                            n.path("warningThresholdMeters").asDouble(20.0),
                            n.hasNonNull("latestWaterLevelMeters"),
                            haversineKm(centerLat, centerLon, lat, lon)
                    ));
                }
            }

            List<StationRaw> nearest = all.stream()
                    .sorted(Comparator.comparingDouble(StationRaw::distKm))
                    .limit(MAX_TELEMETRY_STATIONS)
                    .toList();

            log.debug("telemetry: {} stations listed, nearest {} selected: {}",
                    all.size(), nearest.size(), nearest.stream().map(s -> s.code).toList());
            List<CompletableFuture<StationSample>> futures = nearest.stream()
                    .map(st -> st.hasLatest()
                            ? CompletableFuture.supplyAsync(() -> fetchStationHistory(st), virtualExecutor)
                            : CompletableFuture.completedFuture(noData(st)))
                    .toList();
            return futures.stream().map(CompletableFuture::join).toList();
        } catch (Exception ex) {
            log.warn("telemetry-service unavailable during bore analysis: {}", ex.getMessage());
            return List.of();
        }
    }

    private StationSample fetchStationHistory(StationRaw st) {
        try {
            JsonNode detail = client.get()
                    .uri(useLegacyAbsoluteUrls ? "http://telemetry-service/api/stations/{id}" : "/api/stations/{id}", st.id)
                    .retrieve()
                    .body(JsonNode.class);
            List<Reading> history = parseHistory(detail == null ? null : detail.get("readings"));
            if (history.isEmpty()) {
                log.info("station {}: telemetry returned no readings", st.code);
                return noData(st);
            }

            Reading latest = history.getLast();
            Instant cutoff = latest.at().minus(STABILITY_WINDOW);
            Reading older = history.getFirst();
            for (Reading r : history) {
                if (r.at().isAfter(cutoff)) break;
                older = r;
            }
            double dropMeters = latest.levelMeters() - older.levelMeters();
            double stability = clamp(82.0 - Math.max(0.0, dropMeters) * 12.0, 20.0, 95.0);

            log.debug("station {}: {} readings, latest {} m at {}, drop {} m over {} days, stability {}",
                    st.code, history.size(), latest.levelMeters(), latest.at(), round2(dropMeters),
                    STABILITY_WINDOW.toDays(), round2(stability));
            return new StationSample(st.code, st.lat, st.lon, latest.levelMeters(),
                    st.warningMeters, stability, st.distKm, true);
        } catch (Exception ex) {
            log.warn("could not fetch history for station {}: {}", st.code, ex.toString());
            return noData(st);
        }
    }

    private StationSample noData(StationRaw st) {
        return new StationSample(st.code, st.lat, st.lon, 0.0, st.warningMeters, 0.0, st.distKm, false);
    }

    private List<Reading> parseHistory(JsonNode readings) {
        List<Reading> out = new ArrayList<>();
        if (readings == null || !readings.isArray()) return out;
        for (JsonNode r : readings) {
            JsonNode level = r.get("waterLevelMeters");
            String recordedAt = r.path("recordedAt").asText(null);
            if (level == null || !level.isNumber() || recordedAt == null) continue;
            try {
                out.add(new Reading(Instant.parse(recordedAt), level.asDouble()));
            } catch (DateTimeParseException ex) {
                log.debug("Skipping reading with unparseable timestamp '{}'", recordedAt);
            }
        }
        out.sort(Comparator.comparing(Reading::at));
        return out;
    }

    private GeoSnapshot loadGeoSnapshot(double minLat, double maxLat, double minLon, double maxLon) {
        if (geoEnrichmentService != null) {
            try {
                // Round to 3 decimals (~110m) to match GeoEnrichmentController and maximize Caffeine cache hits
                GeoEnrichmentResponse resp = geoEnrichmentService.enrichArea(
                        round3(minLat), round3(maxLat), round3(minLon), round3(maxLon));
                if (resp == null) return GeoSnapshot.empty();

                List<ElevPoint> elevPts = new ArrayList<>();
                boolean elevLive = resp.elevation() != null && resp.elevation().live();
                if (elevLive && resp.elevation().gridPoints() != null) {
                    for (GeoEnrichmentResponse.ElevationPoint p : resp.elevation().gridPoints()) {
                        elevPts.add(new ElevPoint(p.lat(), p.lon(), p.elevationMeters()));
                    }
                }

                List<WaterPoint> waterPts = new ArrayList<>();
                boolean waterLive = resp.surfaceWater() != null && resp.surfaceWater().live();
                if (waterLive && resp.surfaceWater().features() != null) {
                    for (GeoEnrichmentResponse.WaterFeature f : resp.surfaceWater().features()) {
                        waterPts.add(new WaterPoint(f.name(), f.type(), f.lat(), f.lon()));
                    }
                }

                boolean climateLive = resp.climate() != null && resp.climate().live();
                Double rain = climateLive ? resp.climate().annualRainfallMm() : null;
                Double soil = climateLive ? resp.climate().meanDeepSoilMoisture() : null;

                return new GeoSnapshot(elevPts, elevLive, waterPts, waterLive, rain, soil, climateLive);
            } catch (Exception ex) {
                log.warn("in-process geo enrichment failed during bore analysis: {}", ex.getMessage());
                return GeoSnapshot.empty();
            }
        }

        JsonNode geo = fetchGeoEnrichment(minLat, maxLat, minLon, maxLon);
        if (geo == null) return GeoSnapshot.empty();
        return new GeoSnapshot(
                parseElevationPoints(geo),
                isLive(geo, "elevation"),
                parseWaterPoints(geo),
                isLive(geo, "surfaceWater"),
                getDouble(geo, "climate", "annualRainfallMm"),
                getDouble(geo, "climate", "meanDeepSoilMoisture"),
                isLive(geo, "climate")
        );
    }

    private JsonNode fetchGeoEnrichment(double minLat, double maxLat, double minLon, double maxLon) {
        try {
            return client.get()
                    .uri("http://geo-enrichment-service/api/geo/enrich?minLat={minLat}&maxLat={maxLat}&minLon={minLon}&maxLon={maxLon}",
                            minLat, maxLat, minLon, maxLon)
                    .retrieve()
                    .body(JsonNode.class);
        } catch (Exception ex) {
            log.warn("geo-enrichment-service unavailable during bore analysis: {}", ex.getMessage());
            return null;
        }
    }

    private double scoreWaterFeature(double km, String type) {
        // Avoid sitting directly inside open water (< 20 m setback)
        double base;
        if (km < 0.02) {
            base = 42.0;
        } else if (km < 0.15) {
            base = 72.0 + ((km - 0.02) / 0.13) * 24.0;
        } else if (km <= 1.5) {
            base = 96.0 - (km - 0.15) * 6.0;
        } else if (km <= 6.0) {
            base = 87.9 - (km - 1.5) * 11.5;
        } else {
            base = 32.0;
        }
        String t = type == null ? "" : type.toLowerCase(Locale.ROOT);
        double typeMult = (t.contains("reservoir") || t.contains("lake") || t.contains("river") || t.contains("tank") || t.contains("pond"))
                ? 1.03
                : (t.contains("ditch") || t.contains("drain"))
                    ? 0.86
                    : 0.96;
        return clamp(base * typeMult, 20.0, 96.0);
    }

    private double scoreClimate(double annualRainMm, Double soilMoisture) {
        double rainPart = clamp((annualRainMm - 250.0) / 10.5 + 25.0, 20.0, 96.0);
        if (soilMoisture == null) return round1(rainPart);
        double soilPart = clamp((soilMoisture / 0.40) * 90.0 + 10.0, 20.0, 96.0);
        return round1(rainPart * 0.6 + soilPart * 0.4);
    }

    private List<ElevPoint> parseElevationPoints(JsonNode geo) {
        List<ElevPoint> list = new ArrayList<>();
        if (geo == null) return list;
        JsonNode pts = geo.path("elevation").path("gridPoints");
        if (pts.isArray()) {
            for (JsonNode p : pts) {
                double elev = p.path("elevationMeters").asDouble(Double.NaN);
                if (Double.isNaN(elev)) continue;
                list.add(new ElevPoint(p.path("lat").asDouble(), p.path("lon").asDouble(), elev));
            }
        }
        return list;
    }

    private List<WaterPoint> parseWaterPoints(JsonNode geo) {
        List<WaterPoint> list = new ArrayList<>();
        if (geo == null) return list;
        JsonNode feats = geo.path("surfaceWater").path("features");
        if (feats.isArray()) {
            for (JsonNode f : feats) {
                list.add(new WaterPoint(
                        f.path("name").asText("Water Body"),
                        f.path("type").asText("water"),
                        f.path("lat").asDouble(),
                        f.path("lon").asDouble()
                ));
            }
        }
        return list;
    }

    private boolean isLive(JsonNode geo, String section) {
        return geo != null && geo.path(section).path("live").asBoolean(false);
    }

    private Double getDouble(JsonNode geo, String section, String field) {
        if (geo == null) return null;
        JsonNode node = geo.path(section).path(field);
        return node.isNumber() ? node.asDouble() : null;
    }

    private double haversineKm(double lat1, double lon1, double lat2, double lon2) {
        double dLat = Math.toRadians(lat2 - lat1);
        double dLon = Math.toRadians(lon2 - lon1);
        double a = Math.sin(dLat / 2) * Math.sin(dLat / 2)
                + Math.cos(Math.toRadians(lat1)) * Math.cos(Math.toRadians(lat2))
                * Math.sin(dLon / 2) * Math.sin(dLon / 2);
        return EARTH_RADIUS_KM * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
    }

    private int clampInt(int v, int min, int max) { return Math.max(min, Math.min(max, v)); }
    private double clamp(double v, double min, double max) { return Math.max(min, Math.min(max, v)); }
    private double round1(double v) { return Math.round(v * 10.0) / 10.0; }
    private double round2(double v) { return Math.round(v * 100.0) / 100.0; }
    private double round3(double v) { return Math.round(v * 1000.0) / 1000.0; }
    private static double round6(double v) { return Math.round(v * 1_000_000.0) / 1_000_000.0; }

    private record StationRaw(long id, String code, double lat, double lon,
                              double warningMeters, boolean hasLatest, double distKm) {}
    private record StationSample(String code, double lat, double lon, double waterDepthMeters,
                                 double warningMeters, double stabilityScore, double distanceToCenterKm,
                                 boolean hasData) {}
    private record Reading(Instant at, double levelMeters) {}
    private record ElevPoint(double lat, double lon, double elev) {}
    private record WaterPoint(String name, String type, double lat, double lon) {}
    private record GeoSnapshot(
            List<ElevPoint> elevPoints, boolean elevLive,
            List<WaterPoint> waterPoints, boolean waterLive,
            Double annualRainfallMm, Double soilMoisture, boolean climateLive
    ) {
        static GeoSnapshot empty() {
            return new GeoSnapshot(List.of(), false, List.of(), false, null, null, false);
        }
    }
    private record ScoredCell(
            double lat, double lon, double totalScore,
            Double estDepth, Double cellElev,
            String nearestWater, Double nearestWaterKm,
            String nearestStationCode, Double nearestStationKm,
            FactorScores factors, List<String> reasons
    ) {}
}
