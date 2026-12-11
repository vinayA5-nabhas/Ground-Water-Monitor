package com.example.bore.dto;

import java.time.Instant;
import java.util.List;

public final class BoreAnalysisDtos {
    private BoreAnalysisDtos() {}

    public record BoreAnalysisRequest(
            double minLat,
            double maxLat,
            double minLon,
            double maxLon,
            Integer gridResolution,
            Integer topCount,
            // Closed loop boundary as [lat, lon] corners. Only points strictly inside this loop are scored.
            List<List<Double>> polygon,
            // Optional location precision in metres: 1, 5, or 10.
            Integer precisionMeters
    ) {
        /** Backward-compatible 7-arg constructor for existing callers/tests. */
        public BoreAnalysisRequest(
                double minLat,
                double maxLat,
                double minLon,
                double maxLon,
                Integer gridResolution,
                Integer topCount,
                List<List<Double>> polygon
        ) {
            this(minLat, maxLat, minLon, maxLon, gridResolution, topCount, polygon, null);
        }
    }

    public record FactorScores(
            Double telemetryScore,
            Double terrainScore,
            Double surfaceWaterScore,
            Double climateScore
    ) {}

    public record CandidateZone(
            int rank,
            double lat,
            double lon,
            int targetRadiusMeters,
            double suitabilityScore,
            String grade,
            String confidence,
            Double estimatedWaterDepthMeters,
            Double elevationMeters,
            String nearestWaterBody,
            Double nearestWaterKm,
            String nearestStationCode,
            Double nearestStationKm,
            FactorScores factors,
            List<String> reasons
    ) {}

    public record HeatmapCell(
            double lat,
            double lon,
            double score
    ) {}

    public record BoreAnalysisResponse(
            double minLat,
            double maxLat,
            double minLon,
            double maxLon,
            double cellLatStep,
            double cellLonStep,
            Integer precisionMeters,
            Instant analyzedAt,
            long elapsedMs,
            int stationsEvaluated,
            List<String> dataSourcesUsed,
            String fieldAdvisory,
            List<CandidateZone> recommendations,
            List<HeatmapCell> heatmapCells
    ) {}
}
