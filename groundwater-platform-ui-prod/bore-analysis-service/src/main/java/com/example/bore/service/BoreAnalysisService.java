package com.example.bore.service;

import com.example.bore.dto.BoreAnalysisDtos.BoreAnalysisRequest;
import com.example.bore.dto.BoreAnalysisDtos.BoreAnalysisResponse;
import com.example.bore.dto.BoreAnalysisDtos.CandidateZone;
import com.example.bore.dto.BoreAnalysisDtos.FactorScores;
import com.example.bore.dto.BoreAnalysisDtos.HeatmapCell;
import com.example.bore.logging.MdcSupport;
import com.fasterxml.jackson.databind.JsonNode;
import java.time.Duration;
import java.time.Instant;
import java.time.format.DateTimeParseException;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;
import java.util.Locale;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.Executor;
import java.util.concurrent.ExecutorService;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.cloud.client.loadbalancer.LoadBalanced;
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
    private static final double MAX_LOCAL_SLOPE_DEG = 45.0;

    private final RestClient client;
    private final Executor virtualExecutor;

    public BoreAnalysisService(
            @LoadBalanced RestClient.Builder loadBalancedRestClientBuilder,
            ExecutorService boreVirtualExecutor
    ) {
        // RestClient is thread-safe, so one instance is reused instead of being rebuilt per request.
        this.client = loadBalancedRestClientBuilder.build();
        this.virtualExecutor = MdcSupport.executor(boreVirtualExecutor);
    }

    public BoreAnalysisResponse analyzeArea(BoreAnalysisRequest req) {
        long startNanos = System.nanoTime();
        List<double[]> polygon = toPolygon(req.polygon());
        int gridN = polygon != null
                ? clampInt(req.gridResolution() == null ? 16 : req.gridResolution(), 10, 24)
                : clampInt(req.gridResolution() == null ? 10 : req.gridResolution(), 6, 16);
        int topCount = clampInt(req.topCount() == null ? 3 : req.topCount(), 1, 5);
        log.info("scan start: lat {}..{}, lon {}..{}, grid {}x{}, top {}",
                req.minLat(), req.maxLat(), req.minLon(), req.maxLon(), gridN, gridN, topCount);

        double centerLat = (req.minLat() + req.maxLat()) / 2.0;
        double centerLon = (req.minLon() + req.maxLon()) / 2.0;
        if (polygon != null) {
            log.info("boundary scan: {} corners, grid {}x{} over the enclosing box", polygon.size(), gridN, gridN);
        }

        // 1. Parallel microservice fan-out via virtual threads
        CompletableFuture<List<StationSample>> stationsFuture = CompletableFuture.supplyAsync(
                () -> fetchEnrichedStations(centerLat, centerLon), virtualExecutor);
        CompletableFuture<JsonNode> geoFuture = CompletableFuture.supplyAsync(
                () -> fetchGeoEnrichment(req.minLat(), req.maxLat(), req.minLon(), req.maxLon()), virtualExecutor);

        CompletableFuture.allOf(stationsFuture, geoFuture).join();

        // Stations without readings are dropped here. They are never filled with a made-up level.
        List<StationSample> stations = stationsFuture.join().stream()
                .filter(StationSample::hasData)
                .toList();
        JsonNode geo = geoFuture.join();
        log.debug("geo live flags: elevation={}, surfaceWater={}, climate={}",
                isLive(geo, "elevation"), isLive(geo, "surfaceWater"), isLive(geo, "climate"));

        List<ElevPoint> elevPoints = parseElevationPoints(geo);
        double minElev = elevPoints.stream().mapToDouble(ElevPoint::elev).min().orElse(0.0);
        double maxElev = elevPoints.stream().mapToDouble(ElevPoint::elev).max().orElse(0.0);
        boolean elevLive = isLive(geo, "elevation") && !elevPoints.isEmpty();

        List<WaterPoint> waterPoints = parseWaterPoints(geo);
        boolean waterLive = isLive(geo, "surfaceWater");

        Double annualRain = getDouble(geo, "climate", "annualRainfallMm");
        Double soilMoisture = getDouble(geo, "climate", "meanDeepSoilMoisture");
        boolean climateLive = isLive(geo, "climate") && annualRain != null;
        Double climateScore = climateLive ? scoreClimate(annualRain, soilMoisture) : null;

        // Track active sources transparently
        List<String> sourcesUsed = new ArrayList<>();
        boolean hasNearbyTelemetry = !stations.isEmpty()
                && stations.getFirst().distanceToCenterKm() <= NEARBY_TELEMETRY_KM;
        if (hasNearbyTelemetry) sourcesUsed.add("Telemetry Piezometer Network (IDW)");
        if (elevLive) sourcesUsed.add("OpenTopoData SRTM 30m Elevation");
        if (waterLive) sourcesUsed.add("OSM Overpass Surface Water (" + waterPoints.size() + " features)");
        if (climateLive) sourcesUsed.add("Open-Meteo 365-Day Rainfall & Soil Moisture");

        // Make missing inputs visible: a skipped factor silently changes every score.
        if (!hasNearbyTelemetry) {
            log.info("no telemetry station within {} km of the box centre; telemetry factor skipped ({} stations with data in total)",
                    NEARBY_TELEMETRY_KM, stations.size());
        } else {
            log.debug("nearest telemetry station {} is {} km from the centre",
                    stations.getFirst().code, round2(stations.getFirst().distanceToCenterKm()));
        }
        if (!elevLive) log.warn("terrain factor skipped: no live elevation data");
        if (!waterLive) log.warn("surface-water factor skipped: no live Overpass data");
        if (!climateLive) log.warn("rainfall/soil factor skipped: no live Open-Meteo data");

        // 2. Score spatial grid
        double latStep = (req.maxLat() - req.minLat()) / gridN;
        double lonStep = (req.maxLon() - req.minLon()) / gridN;
        List<ScoredCell> scoredCells = new ArrayList<>(gridN * gridN);
        List<HeatmapCell> heatmap = new ArrayList<>(gridN * gridN);

        for (int r = 0; r < gridN; r++) {
            double lat = req.minLat() + (r + 0.5) * latStep;
            for (int c = 0; c < gridN; c++) {
                double lon = req.minLon() + (c + 0.5) * lonStep;
                if (polygon != null && !insidePolygon(lat, lon, polygon)) {
                    continue; // outside the land boundary: not a candidate
                }
                ScoredCell cell = scoreCell(
                        lat, lon, latStep, lonStep,
                        stations, hasNearbyTelemetry,
                        elevPoints, elevLive, minElev, maxElev,
                        waterPoints, waterLive, climateScore
                );
                scoredCells.add(cell);
                double cellLat = polygon != null ? round6(lat) : round5(lat);
                double cellLon = polygon != null ? round6(lon) : round5(lon);
                heatmap.add(new HeatmapCell(cellLat, cellLon, round1(cell.totalScore)));
            }
        }

        if (polygon != null && scoredCells.isEmpty()) {
            int fineN = 32;
            latStep = (req.maxLat() - req.minLat()) / fineN;
            lonStep = (req.maxLon() - req.minLon()) / fineN;
            for (int r = 0; r < fineN; r++) {
                double lat = req.minLat() + (r + 0.5) * latStep;
                for (int c = 0; c < fineN; c++) {
                    double lon = req.minLon() + (c + 0.5) * lonStep;
                    if (!insidePolygon(lat, lon, polygon)) {
                        continue;
                    }
                    ScoredCell cell = scoreCell(
                            lat, lon, latStep, lonStep,
                            stations, hasNearbyTelemetry,
                            elevPoints, elevLive, minElev, maxElev,
                            waterPoints, waterLive, climateScore
                    );
                    scoredCells.add(cell);
                    heatmap.add(new HeatmapCell(round6(lat), round6(lon), round1(cell.totalScore)));
                }
            }
        }

        if (scoredCells.isEmpty()) {
            log.warn("no scan cells inside the boundary (box too small or boundary outside the box)");
        }
        // 3. Non-Maximum Suppression peak picking so top zones are well separated
        scoredCells.sort(Comparator.comparingDouble(ScoredCell::totalScore).reversed());
        double boxDiagKm = haversineKm(req.minLat(), req.minLon(), req.maxLat(), req.maxLon());
        double minSeparationKm = Math.max(0.25, boxDiagKm * 0.22);

        List<ScoredCell> chosen = new ArrayList<>();
        for (ScoredCell candidate : scoredCells) {
            boolean tooClose = chosen.stream()
                    .anyMatch(prev -> haversineKm(prev.lat, prev.lon, candidate.lat, candidate.lon) < minSeparationKm);
            if (!tooClose) {
                chosen.add(candidate);
                if (chosen.size() >= topCount) break;
            }
        }

        List<CandidateZone> recommendations = new ArrayList<>();
        int rank = 1;
        for (ScoredCell cell : chosen) {
            recommendations.add(buildCandidateZone(rank++, cell, sourcesUsed.size(), hasNearbyTelemetry));
        }

        long elapsedMs = (System.nanoTime() - startNanos) / 1_000_000L;
        for (CandidateZone z : recommendations) {
            log.info("zone #{}: {}, {} score {} ({}) confidence {}, radius {} m",
                    z.rank(), z.lat(), z.lon(), z.suitabilityScore(), z.grade(), z.confidence(), z.targetRadiusMeters());
        }
        log.info("scan done in {} ms: {} stations with data, {} sources, {} zones",
                elapsedMs, stations.size(), sourcesUsed.size(), recommendations.size());
        String advisory = "Software/GIS screening identifies high-potential candidate zones (100m-250m radius). "
                + "In hard-rock terrain, verify exact fracture depth with an on-site VES electrical resistivity survey before drilling.";

        return new BoreAnalysisResponse(
                req.minLat(), req.maxLat(), req.minLon(), req.maxLon(),
                round6(latStep), round6(lonStep),
                Instant.now(), elapsedMs, stations.size(),
                sourcesUsed, advisory, recommendations, heatmap
        );
    }

    /** Converts the request's [lat, lon] corners into arrays, or null when no boundary was sent. */
    private static List<double[]> toPolygon(List<List<Double>> corners) {
        if (corners == null || corners.isEmpty()) {
            return null;
        }
        List<double[]> pts = new ArrayList<>(corners.size());
        for (List<Double> c : corners) {
            pts.add(new double[] { c.get(0), c.get(1) });
        }
        return pts;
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
            List<ElevPoint> elevPoints, boolean elevLive, double minElev, double maxElev,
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

        // Factor 2: Terrain depression & local slope (30%)
        Double terrainScore = null;
        Double cellElev = null;
        if (elevLive) {
            cellElev = round1(interpolateElevation(lat, lon, elevPoints));
            double span = maxElev - minElev;
            double depressionPart = span > 2.0
                    ? clamp(((maxElev - cellElev) / span) * 75.0 + 22.0, 20.0, 97.0)
                    : 72.0;
            double slopeDeg = localSlopeDegrees(lat, lon, latStep, lonStep, elevPoints);
            double slopePart = clamp(96.0 - slopeDeg * 6.0, 20.0, 96.0);
            terrainScore = round1(depressionPart * 0.65 + slopePart * 0.35);

            weightedSum += terrainScore * 0.30;
            weightTotal += 0.30;
            reasons.add(String.format(Locale.US, "Terrain %.0fm elevation (%.1f deg local slope)",
                    cellElev, slopeDeg));
        }

        // Factor 3: Surface water recharge proximity (20%)
        Double surfaceScore = null;
        String nearestWater = null;
        Double nearestWaterKm = null;
        if (waterLive) {
            if (!waterPoints.isEmpty()) {
                WaterPoint closest = null;
                double minDist = Double.POSITIVE_INFINITY;
                for (WaterPoint wp : waterPoints) {
                    double d = haversineKm(lat, lon, wp.lat, wp.lon);
                    if (d < minDist) {
                        minDist = d;
                        closest = wp;
                    }
                }
                nearestWater = closest.name + " (" + closest.type + ")";
                nearestWaterKm = round2(minDist);
                surfaceScore = round1(scoreWaterDistance(minDist));
                reasons.add(String.format(Locale.US, "%.2f km from %s", minDist, closest.name));
            } else {
                surfaceScore = 40.0;
                reasons.add("No major OSM surface water mapped inside box");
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

    private CandidateZone buildCandidateZone(int rank, ScoredCell cell, int activeSources, boolean hasNearbyTelemetry) {
        double score = round1(cell.totalScore);
        String grade = score >= 78 ? "EXCELLENT" : score >= 62 ? "GOOD" : score >= 46 ? "MODERATE" : "LOW";
        String confidence = (activeSources >= 3 && hasNearbyTelemetry) ? "HIGH"
                : activeSources >= 2 ? "MEDIUM" : "LOW";
        int radius = "HIGH".equals(confidence) ? 120 : "MEDIUM".equals(confidence) ? 180 : 250;

        return new CandidateZone(
                rank, round5(cell.lat), round5(cell.lon), radius, score, grade, confidence,
                cell.estDepth, cell.cellElev, cell.nearestWater, cell.nearestWaterKm,
                cell.nearestStationCode, cell.nearestStationKm, cell.factors, cell.reasons
        );
    }

    private List<StationSample> fetchEnrichedStations(double centerLat, double centerLon) {
        try {
            JsonNode arr = client.get()
                    .uri("http://telemetry-service/api/stations")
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

            // Pick the nearest stations and fetch their histories in parallel.
            List<StationRaw> nearest = all.stream()
                    .sorted(Comparator.comparingDouble(StationRaw::distKm))
                    .limit(MAX_TELEMETRY_STATIONS)
                    .toList();

            log.debug("telemetry: {} stations listed, nearest {} selected: {}",
                    all.size(), nearest.size(), nearest.stream().map(s -> s.code).toList());
            List<CompletableFuture<StationSample>> futures = nearest.stream()
                    .map(st -> st.hasLatest()
                            ? CompletableFuture.supplyAsync(() -> fetchStationHistory(st), virtualExecutor)
                            // No latest reading means no history either, so skip the extra call.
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
                    .uri("http://telemetry-service/api/stations/{id}", st.id)
                    .retrieve()
                    .body(JsonNode.class);
            List<Reading> history = parseHistory(detail == null ? null : detail.get("readings"));
            if (history.isEmpty()) {
                log.info("station {}: telemetry returned no readings", st.code);
                return noData(st);
            }

            Reading latest = history.getLast();

            // Stability = how far the level dropped over a fixed time window. The window is measured in
            // time, not in array positions, so a data gap (e.g. ST-19 has a 6-day gap) cannot stretch it.
            Instant cutoff = latest.at().minus(STABILITY_WINDOW);
            Reading older = history.getFirst(); // fallback when the history is shorter than the window
            for (Reading r : history) {
                if (r.at().isAfter(cutoff)) break;
                older = r;
            }
            double dropMeters = latest.levelMeters() - older.levelMeters(); // positive = water table dropped deeper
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
        // Sort by time so the result never depends on the order the telemetry service returned rows in.
        out.sort(Comparator.comparing(Reading::at));
        return out;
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

    private double interpolateElevation(double lat, double lon, List<ElevPoint> points) {
        double num = 0, den = 0;
        for (ElevPoint p : points) {
            double d = Math.max(0.01, haversineKm(lat, lon, p.lat, p.lon));
            double w = 1.0 / (d * d);
            num += w * p.elev;
            den += w;
        }
        return den == 0 ? 0.0 : num / den;
    }

    /**
     * Slope of the interpolated elevation surface at one grid cell, from central differences
     * across one cell width. Replaces the box-wide average slope, which was identical for every
     * cell and therefore could never change the ranking.
     */
    private double localSlopeDegrees(double lat, double lon, double latStep, double lonStep, List<ElevPoint> points) {
        double dyMeters = Math.max(1.0, latStep * METERS_PER_DEGREE);
        double dxMeters = Math.max(1.0, lonStep * METERS_PER_DEGREE * Math.cos(Math.toRadians(lat)));

        double east = interpolateElevation(lat, lon + lonStep / 2.0, points);
        double west = interpolateElevation(lat, lon - lonStep / 2.0, points);
        double north = interpolateElevation(lat + latStep / 2.0, lon, points);
        double south = interpolateElevation(lat - latStep / 2.0, lon, points);

        double dzdx = (east - west) / dxMeters;
        double dzdy = (north - south) / dyMeters;
        double slope = Math.toDegrees(Math.atan(Math.hypot(dzdx, dzdy)));
        return clamp(slope, 0.0, MAX_LOCAL_SLOPE_DEG);
    }

    private double scoreWaterDistance(double km) {
        // Inside the water body itself, drilling is penalised. The ramp is continuous, so cells just
        // outside 150 m no longer jump 28 points above cells just inside it.
        if (km < 0.15) return 68.0 + (km / 0.15) * 28.0;
        if (km <= 1.5) return 96.0 - (km - 0.15) * 6.0;
        if (km <= 6.0) return 87.9 - (km - 1.5) * 11.5;
        return 32.0;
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
    private double round5(double v) { return Math.round(v * 100000.0) / 100000.0; }
    private double round6(double v) { return Math.round(v * 1000000.0) / 1000000.0; }

    private record StationRaw(long id, String code, double lat, double lon,
                              double warningMeters, boolean hasLatest, double distKm) {}
    private record StationSample(String code, double lat, double lon, double waterDepthMeters,
                                 double warningMeters, double stabilityScore, double distanceToCenterKm,
                                 boolean hasData) {}
    private record Reading(Instant at, double levelMeters) {}
    private record ElevPoint(double lat, double lon, double elev) {}
    private record WaterPoint(String name, String type, double lat, double lon) {}
    private record ScoredCell(
            double lat, double lon, double totalScore,
            Double estDepth, Double cellElev,
            String nearestWater, Double nearestWaterKm,
            String nearestStationCode, Double nearestStationKm,
            FactorScores factors, List<String> reasons
    ) {}
}
