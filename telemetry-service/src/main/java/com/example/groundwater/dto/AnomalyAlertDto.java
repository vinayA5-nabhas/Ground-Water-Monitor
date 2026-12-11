package com.example.groundwater.dto;

import com.example.groundwater.model.AlertStatus;
import com.example.groundwater.model.AnomalyAlert;

import java.time.Instant;

public record AnomalyAlertDto(
        Long id,
        Long stationId,
        String stationCode,
        String stationName,
        String basin,
        AnomalyType anomalyType,
        AnomalySeverity severity,
        AlertStatus status,
        String message,
        Double metricValue,
        Double thresholdValue,
        Instant detectedAt,
        Instant acknowledgedAt,
        Instant resolvedAt,
        String acknowledgedBy
) {
    public static AnomalyAlertDto from(AnomalyAlert alert) {
        return new AnomalyAlertDto(
                alert.getId(),
                alert.getStation().getId(),
                alert.getStation().getStationCode(),
                alert.getStation().getName(),
                alert.getStation().getBasin(),
                alert.getAnomalyType(),
                alert.getSeverity(),
                alert.getStatus(),
                alert.getMessage(),
                alert.getMetricValue(),
                alert.getThresholdValue(),
                alert.getDetectedAt(),
                alert.getAcknowledgedAt(),
                alert.getResolvedAt(),
                alert.getAcknowledgedBy()
        );
    }
}
