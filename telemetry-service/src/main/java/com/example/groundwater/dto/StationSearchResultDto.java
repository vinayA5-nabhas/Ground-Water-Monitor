package com.example.groundwater.dto;

import com.example.groundwater.model.MonitoringStation;
import com.example.groundwater.model.WaterLevelReading;

import java.time.Instant;

public record StationSearchResultDto(
        Long id,
        String stationCode,
        String name,
        String basin,
        double latitude,
        double longitude,
        double wellDepthMeters,
        double warningThresholdMeters,
        double criticalThresholdMeters,
        Double latestWaterLevelMeters,
        Instant latestRecordedAt,
        Double distanceKm
) {
    public static StationSearchResultDto from(
            MonitoringStation station,
            WaterLevelReading latest,
            Double distanceKm
    ) {
        return new StationSearchResultDto(
                station.getId(),
                station.getStationCode(),
                station.getName(),
                station.getBasin(),
                station.getLatitude(),
                station.getLongitude(),
                station.getWellDepthMeters(),
                station.getWarningThresholdMeters(),
                station.getCriticalThresholdMeters(),
                latest != null ? latest.getWaterLevelMeters() : null,
                latest != null ? latest.getRecordedAt() : null,
                distanceKm
        );
    }
}
