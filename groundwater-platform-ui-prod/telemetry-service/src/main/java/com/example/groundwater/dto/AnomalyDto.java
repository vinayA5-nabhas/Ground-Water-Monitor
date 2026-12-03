package com.example.groundwater.dto;

import java.time.Instant;

public record AnomalyDto(
        Long stationId,
        String stationCode,
        String stationName,
        String basin,
        AnomalyType type,
        AnomalySeverity severity,
        String message,
        Double metricValue,
        Double thresholdValue,
        Instant detectedAt
) {
}
