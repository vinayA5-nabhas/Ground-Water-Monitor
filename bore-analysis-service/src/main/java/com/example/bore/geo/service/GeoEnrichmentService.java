package com.example.bore.geo.service;

import com.example.bore.geo.dto.GeoEnrichmentResponse;
import com.example.bore.geo.dto.GeoEnrichmentResponse.ClimateSummary;
import com.example.bore.geo.dto.GeoEnrichmentResponse.ElevationSummary;
import com.example.bore.geo.dto.GeoEnrichmentResponse.SurfaceWaterSummary;
import com.example.bore.logging.MdcSupport;
import org.springframework.beans.factory.annotation.Qualifier;
import java.time.Instant;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.Executor;
import java.util.concurrent.ExecutorService;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.cache.annotation.Cacheable;
import org.springframework.stereotype.Service;

@Service
public class GeoEnrichmentService {

    private static final Logger log = LoggerFactory.getLogger(GeoEnrichmentService.class);

    private final ExternalGeoClient externalGeoClient;
    private final Executor virtualExecutor;

    public GeoEnrichmentService(ExternalGeoClient externalGeoClient, @Qualifier("boreVirtualExecutor") ExecutorService boreVirtualExecutor) {
        this.externalGeoClient = externalGeoClient;
        this.virtualExecutor = MdcSupport.executor(boreVirtualExecutor);
    }

    // Degraded responses (any upstream fallback) are not cached, so one upstream blip does not
    // keep serving empty data for the whole cache lifetime.
    @Cacheable(
            value = "geoTiles",
            key = "#minLat + ':' + #maxLat + ':' + #minLon + ':' + #maxLon",
            unless = "!#result.elevation().live() || !#result.climate().live() || !#result.surfaceWater().live()"
    )
    public GeoEnrichmentResponse enrichArea(double minLat, double maxLat, double minLon, double maxLon) {
        // This line runs only on a cache miss. If it does not appear for a request, the answer came from cache.
        log.info("enrichArea (cache miss): lat {}..{}, lon {}..{}", minLat, maxLat, minLon, maxLon);

        long startNanos = System.nanoTime();
        double centerLat = (minLat + maxLat) / 2.0;
        double centerLon = (minLon + maxLon) / 2.0;

        CompletableFuture<ElevationSummary> elevationFuture = CompletableFuture.supplyAsync(
                () -> externalGeoClient.fetchElevationGrid(minLat, maxLat, minLon, maxLon), virtualExecutor);
        CompletableFuture<ClimateSummary> climateFuture = CompletableFuture.supplyAsync(
                () -> externalGeoClient.fetchClimateRecharge(centerLat, centerLon), virtualExecutor);
        CompletableFuture<SurfaceWaterSummary> waterFuture = CompletableFuture.supplyAsync(
                () -> externalGeoClient.fetchSurfaceWater(minLat, maxLat, minLon, maxLon), virtualExecutor);

        CompletableFuture.allOf(elevationFuture, climateFuture, waterFuture).join();

        ElevationSummary elevation = elevationFuture.join();
        ClimateSummary climate = climateFuture.join();
        SurfaceWaterSummary surfaceWater = waterFuture.join();
        long elapsedMs = (System.nanoTime() - startNanos) / 1_000_000L;

        log.info("enrichArea done in {} ms: elevation live={}, climate live={}, surfaceWater live={} ({} features)",
                elapsedMs, elevation.live(), climate.live(), surfaceWater.live(), surfaceWater.featureCount());

        return new GeoEnrichmentResponse(
                minLat, maxLat, minLon, maxLon,
                Instant.now(),
                elapsedMs,
                elevation,
                climate,
                surfaceWater
        );
    }
}
