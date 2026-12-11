package com.example.bore.geo.dto;

import java.time.Instant;
import java.util.List;

public record GeoEnrichmentResponse(
        double minLat,
        double maxLat,
        double minLon,
        double maxLon,
        Instant fetchedAt,
        long elapsedMs,
        ElevationSummary elevation,
        ClimateSummary climate,
        SurfaceWaterSummary surfaceWater
) {
    public record ElevationPoint(double lat, double lon, double elevationMeters) {}

    public record ElevationSummary(
            boolean live,
            String source,
            Double minElevationMeters,
            Double maxElevationMeters,
            Double meanElevationMeters,
            Double averageSlopeDegrees,
            List<ElevationPoint> gridPoints,
            String note
    ) {}

    public record ClimateSummary(
            boolean live,
            String source,
            String periodStart,
            String periodEnd,
            Double annualRainfallMm,
            Double annualEt0Mm,
            Double rechargeBalanceMm,
            Double meanDeepSoilMoisture,
            String note
    ) {}

    public record WaterFeature(String name, String type, double lat, double lon) {}

    public record SurfaceWaterSummary(
            boolean live,
            String source,
            int featureCount,
            List<WaterFeature> features,
            String note
    ) {}
}