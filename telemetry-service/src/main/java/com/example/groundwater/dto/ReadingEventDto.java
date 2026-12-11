package com.example.groundwater.dto;

import com.example.groundwater.model.MonitoringStation;
import com.example.groundwater.model.WaterLevelReading;

import java.time.Instant;

/** Live reading payload broadcast to STOMP subscribers on /topic/readings. */
public record ReadingEventDto(
        Long id,
        Long stationId,
        String stationCode,
        String stationName,
        String basin,
        double latitude,
        double longitude,
        double waterLevelMeters,
        Instant recordedAt,
        String source,
        String levelStatus
) {
    public static ReadingEventDto from(WaterLevelReading reading) {
        MonitoringStation st = reading.getStation();
        String status = reading.getWaterLevelMeters() >= st.getCriticalThresholdMeters()
                ? "CRITICAL"
                : reading.getWaterLevelMeters() >= st.getWarningThresholdMeters()
                        ? "WARNING"
                        : "NORMAL";
        return new ReadingEventDto(
                reading.getId(),
                st.getId(),
                st.getStationCode(),
                st.getName(),
                st.getBasin(),
                st.getLatitude(),
                st.getLongitude(),
                reading.getWaterLevelMeters(),
                reading.getRecordedAt(),
                reading.getSource(),
                status
        );
    }
}
