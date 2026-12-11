package com.example.bore.geo.service;

import com.example.bore.geo.dto.GeoEnrichmentResponse.ClimateSummary;
import com.example.bore.geo.dto.GeoEnrichmentResponse.ElevationPoint;
import com.example.bore.geo.dto.GeoEnrichmentResponse.ElevationSummary;
import com.example.bore.geo.dto.GeoEnrichmentResponse.SurfaceWaterSummary;
import com.example.bore.geo.dto.GeoEnrichmentResponse.WaterFeature;
import java.util.Map;
import org.slf4j.MDC;
import org.springframework.beans.factory.annotation.Qualifier;
import com.fasterxml.jackson.databind.JsonNode;
import java.net.URI;
import java.util.Arrays;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.function.Supplier;
import java.util.stream.Collectors;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.cloud.client.circuitbreaker.CircuitBreakerFactory;
import org.springframework.http.MediaType;
import org.springframework.stereotype.Component;
import org.springframework.util.LinkedMultiValueMap;
import org.springframework.util.MultiValueMap;
import org.springframework.web.client.RestClient;
import org.springframework.web.util.UriComponentsBuilder;

@Component
public class ExternalGeoClient {

    private static final Logger log = LoggerFactory.getLogger(ExternalGeoClient.class);
    // 10x10 = 100 points, the maximum OpenTopoData accepts per request. The previous 5x5 grid spanned
    // ~40 km per step on a full-size box, far too coarse for 100-250 m candidate zones.
    private static final int GRID_SIZE = 10;

    private final RestClient restClient;
    private final CircuitBreakerFactory<?, ?> circuitBreakerFactory;

    public ExternalGeoClient(@Qualifier("geoRestClient") RestClient geoRestClient, CircuitBreakerFactory<?, ?> circuitBreakerFactory) {
        this.restClient = geoRestClient;
        this.circuitBreakerFactory = circuitBreakerFactory;
    }

    public ElevationSummary fetchElevationGrid(double minLat, double maxLat, double minLon, double maxLon) {
        return circuitBreakerFactory.create("openTopoData").run(
                withMdc(() -> timed("OpenTopoData", () -> callOpenTopoData(minLat, maxLat, minLon, maxLon))),
                ex -> {
                    log.warn("OpenTopoData fallback triggered: {}", ex.getMessage());
                    return new ElevationSummary(false, "OpenTopoData SRTM30m", null, null, null, null,
                            List.of(), "Fallback active: " + ex.getClass().getSimpleName());
                }
        );
    }

    public ClimateSummary fetchClimateRecharge(double centerLat, double centerLon) {
        return circuitBreakerFactory.create("openMeteo").run(
                withMdc(() -> timed("Open-Meteo", () -> callOpenMeteo(centerLat, centerLon))),
                ex -> {
                    log.warn("Open-Meteo fallback triggered: {}", ex.getMessage());
                    return new ClimateSummary(false, "Open-Meteo ERA5 Archive", null, null,
                            null, null, null, null, "Fallback active: " + ex.getClass().getSimpleName());
                }
        );
    }

    public SurfaceWaterSummary fetchSurfaceWater(double minLat, double maxLat, double minLon, double maxLon) {
        return circuitBreakerFactory.create("overpassApi").run(
                withMdc(() -> timed("Overpass", () -> callOverpass(minLat, maxLat, minLon, maxLon))),
                ex -> {
                    log.warn("Overpass API fallback triggered: {}", ex.getMessage());
                    return new SurfaceWaterSummary(false, "OSM Overpass API", 0,
                            List.of(), "Fallback active: " + ex.getClass().getSimpleName());
                }
        );
    }

    private static <T> Supplier<T> withMdc(Supplier<T> supplier) {
        Map<String, String> context = MDC.getCopyOfContextMap();
        return () -> {
            Map<String, String> previous = MDC.getCopyOfContextMap();
            if (context == null) {
                MDC.clear();
            } else {
                MDC.setContextMap(context);
            }
            try {
                return supplier.get();
            } finally {
                if (previous == null) {
                    MDC.clear();
                } else {
                    MDC.setContextMap(previous);
                }
            }
        };
    }

    /** Logs each upstream call: start at DEBUG, outcome and duration at INFO (ok) or WARN (failed). */
    private static <T> T timed(String upstream, Supplier<T> call) {
        long startNanos = System.nanoTime();
        log.debug("{}: request started", upstream);
        try {
            T result = call.get();
            log.info("{}: ok in {} ms", upstream, (System.nanoTime() - startNanos) / 1_000_000L);
            return result;
        } catch (RuntimeException ex) {
            log.warn("{}: failed after {} ms: {}", upstream,
                    (System.nanoTime() - startNanos) / 1_000_000L, ex.toString());
            throw ex;
        }
    }

    private ElevationSummary callOpenTopoData(double minLat, double maxLat, double minLon, double maxLon) {
        List<String> coords = new ArrayList<>(GRID_SIZE * GRID_SIZE);
        for (int r = 0; r < GRID_SIZE; r++) {
            double lat = minLat + (maxLat - minLat) * r / (GRID_SIZE - 1);
            for (int c = 0; c < GRID_SIZE; c++) {
                double lon = minLon + (maxLon - minLon) * c / (GRID_SIZE - 1);
                coords.add(String.format(Locale.US, "%.5f,%.5f", lat, lon));
            }
        }

        URI uri = UriComponentsBuilder.fromUriString("https://api.opentopodata.org/v1/srtm30m")
                .queryParam("locations", String.join("|", coords))
                .build()
                .encode()
                .toUri();

        JsonNode root = restClient.get().uri(uri).retrieve().body(JsonNode.class);
        if (root == null || !root.has("results")) {
            throw new IllegalStateException("Empty response from OpenTopoData");
        }

        List<ElevationPoint> points = new ArrayList<>();
        // Missing samples stay NaN so they cannot create fake slopes against a real neighbour.
        double[][] matrix = new double[GRID_SIZE][GRID_SIZE];
        for (double[] row : matrix) {
            Arrays.fill(row, Double.NaN);
        }
        double min = Double.POSITIVE_INFINITY;
        double max = Double.NEGATIVE_INFINITY;
        double sum = 0.0;
        int idx = 0;

        for (JsonNode item : root.get("results")) {
            JsonNode elevNode = item.get("elevation");
            if (elevNode != null && !elevNode.isNull()) {
                double elev = elevNode.asDouble();
                double lat = item.path("location").path("lat").asDouble();
                double lon = item.path("location").path("lng").asDouble();
                points.add(new ElevationPoint(round4(lat), round4(lon), round2(elev)));
                matrix[idx / GRID_SIZE][idx % GRID_SIZE] = elev;
                min = Math.min(min, elev);
                max = Math.max(max, elev);
                sum += elev;
            }
            idx++;
        }

        if (points.isEmpty()) {
            throw new IllegalStateException("No valid elevation samples returned");
        }

        double avgSlope = estimateAverageSlopeDegrees(matrix, minLat, maxLat, minLon, maxLon);
        log.debug("OpenTopoData: {} of {} samples valid, elevation {}..{} m, mean slope {} deg",
                points.size(), root.get("results").size(), round2(min), round2(max), round2(avgSlope));
        return new ElevationSummary(
                true,
                "OpenTopoData SRTM30m",
                round2(min),
                round2(max),
                round2(sum / points.size()),
                round2(avgSlope),
                points,
                "30m SRTM elevation sampled on " + GRID_SIZE + "x" + GRID_SIZE + " grid"
        );
    }

    private ClimateSummary callOpenMeteo(double lat, double lon) {
        LocalDate end = LocalDate.now().minusDays(5); // ERA5 reanalysis has a short lag
        LocalDate start = end.minusDays(364);

        URI uri = UriComponentsBuilder.fromUriString("https://archive-api.open-meteo.com/v1/archive")
                .queryParam("latitude", String.format(Locale.US, "%.4f", lat))
                .queryParam("longitude", String.format(Locale.US, "%.4f", lon))
                .queryParam("start_date", start.toString())
                .queryParam("end_date", end.toString())
                .queryParam("daily", "precipitation_sum,et0_fao_evapotranspiration")
                .queryParam("hourly", "soil_moisture_28_to_100cm")
                .queryParam("timezone", "UTC")
                .build()
                .toUri();

        JsonNode root = restClient.get().uri(uri).retrieve().body(JsonNode.class);
        if (root == null || !root.has("daily")) {
            throw new IllegalStateException("Empty response from Open-Meteo Archive");
        }

        double totalRain = sumArray(root.path("daily").path("precipitation_sum"));
        double totalEt0 = sumArray(root.path("daily").path("et0_fao_evapotranspiration"));
        Double meanMoisture = averageArray(root.path("hourly").path("soil_moisture_28_to_100cm"));
        log.debug("Open-Meteo: rain {} mm, ET0 {} mm, mean deep soil moisture {}",
                round2(totalRain), round2(totalEt0), meanMoisture);

        return new ClimateSummary(
                true,
                "Open-Meteo ERA5 Archive",
                start.toString(),
                end.toString(),
                round2(totalRain),
                round2(totalEt0),
                round2(totalRain - totalEt0),
                meanMoisture == null ? null : round4(meanMoisture),
                "Trailing 365-day precipitation, ET0, and 28-100cm soil moisture"
        );
    }

    private SurfaceWaterSummary callOverpass(double minLat, double maxLat, double minLon, double maxLon) {
        String bbox = String.format(Locale.US, "%.5f,%.5f,%.5f,%.5f", minLat, minLon, maxLat, maxLon);
        String query = "[out:json][timeout:10];("
                + "way[\"waterway\"~\"river|stream|canal\"](" + bbox + ");"
                + "way[\"natural\"=\"water\"](" + bbox + ");"
                + "relation[\"natural\"=\"water\"](" + bbox + ");"
                + ");out center 60;";

        MultiValueMap<String, String> form = new LinkedMultiValueMap<>();
        form.add("data", query);

        JsonNode root = restClient.post()
                .uri("https://overpass-api.de/api/interpreter")
                .contentType(MediaType.APPLICATION_FORM_URLENCODED)
                .body(form)
                .retrieve()
                .body(JsonNode.class);

        if (root == null || !root.has("elements")) {
            throw new IllegalStateException("Empty response from Overpass API");
        }
        log.debug("Overpass: {} raw elements returned", root.get("elements").size());

        List<WaterFeature> features = new ArrayList<>();
        for (JsonNode el : root.get("elements")) {
            JsonNode center = el.path("center");
            if (center.has("lat") && center.has("lon")) {
                JsonNode tags = el.path("tags");
                String name = tags.path("name").asText("Unnamed Water Body");
                String type = tags.has("waterway")
                        ? tags.path("waterway").asText()
                        : tags.path("water").asText("water_body");
                features.add(new WaterFeature(
                        name,
                        type,
                        round4(center.path("lat").asDouble()),
                        round4(center.path("lon").asDouble())
                ));
            }
        }

        List<WaterFeature> deduped = features.stream().limit(60).collect(Collectors.toList());
        return new SurfaceWaterSummary(
                true,
                "OSM Overpass API",
                deduped.size(),
                deduped,
                "Live mapped rivers, streams, canals, lakes, and tanks"
        );
    }

    private double estimateAverageSlopeDegrees(double[][] m, double minLat, double maxLat, double minLon, double maxLon) {
        double midLatRad = Math.toRadians((minLat + maxLat) / 2.0);
        double dyMeters = Math.max(1.0, ((maxLat - minLat) / (GRID_SIZE - 1)) * 111_320.0);
        double dxMeters = Math.max(1.0, ((maxLon - minLon) / (GRID_SIZE - 1)) * 111_320.0 * Math.cos(midLatRad));

        double slopeSum = 0.0;
        int count = 0;
        for (int r = 0; r < GRID_SIZE - 1; r++) {
            for (int c = 0; c < GRID_SIZE - 1; c++) {
                double z00 = m[r][c];
                double z01 = m[r][c + 1];
                double z10 = m[r + 1][c];
                if (Double.isNaN(z00) || Double.isNaN(z01) || Double.isNaN(z10)) {
                    continue; // skip cells touching a missing sample
                }
                double dzDx = (z01 - z00) / dxMeters;
                double dzDy = (z10 - z00) / dyMeters;
                double grad = Math.hypot(dzDx, dzDy);
                slopeSum += Math.toDegrees(Math.atan(grad));
                count++;
            }
        }
        return count == 0 ? 0.0 : slopeSum / count;
    }

    private double sumArray(JsonNode arr) {
        if (arr == null || !arr.isArray()) return 0.0;
        double sum = 0.0;
        for (JsonNode n : arr) {
            if (!n.isNull()) sum += n.asDouble();
        }
        return sum;
    }

    private Double averageArray(JsonNode arr) {
        if (arr == null || !arr.isArray()) return null;
        double sum = 0.0;
        int count = 0;
        for (JsonNode n : arr) {
            if (!n.isNull()) {
                sum += n.asDouble();
                count++;
            }
        }
        return count == 0 ? null : sum / count;
    }

    private double round2(double v) {
        return Math.round(v * 100.0) / 100.0;
    }

    private double round4(double v) {
        return Math.round(v * 10000.0) / 10000.0;
    }
}