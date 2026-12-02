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
            // Optional land boundary as [lat, lon] corners. When present, only grid cells inside it are scored.
            List<List<Double>> polygon
    ) {}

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
            Instant analyzedAt,
            long elapsedMs,
            int stationsEvaluated,
            List<String> dataSourcesUsed,
            String fieldAdvisory,
            List<CandidateZone> recommendations,
            List<HeatmapCell> heatmapCells
    ) {}
}