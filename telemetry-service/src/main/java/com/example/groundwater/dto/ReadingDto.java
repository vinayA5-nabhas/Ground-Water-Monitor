package com.example.groundwater.dto;

import com.example.groundwater.model.WaterLevelReading;
import java.time.Instant;

public record ReadingDto(
        Long id,
        String stationCode,
        double waterLevelMeters,
        Instant recordedAt,
        String source
) {
    public static ReadingDto from(WaterLevelReading reading) {
        return new ReadingDto(
                reading.getId(),
                reading.getStation().getStationCode(),
                reading.getWaterLevelMeters(),
                reading.getRecordedAt(),
                reading.getSource()
        );
    }
}