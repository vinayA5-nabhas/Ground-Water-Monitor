package com.example.groundwater.model;

import com.example.groundwater.dto.AnomalySeverity;
import com.example.groundwater.dto.AnomalyType;
import jakarta.persistence.*;

import java.time.Instant;

@Entity
@Table(name = "anomaly_alerts")
public class AnomalyAlert {

    @Id
    @GeneratedValue(strategy = GenerationType.IDENTITY)
    private Long id;

    @ManyToOne(fetch = FetchType.LAZY, optional = false)
    @JoinColumn(name = "station_id", nullable = false)
    private MonitoringStation station;

    @Enumerated(EnumType.STRING)
    @Column(name = "anomaly_type", nullable = false, length = 40)
    private AnomalyType anomalyType;

    @Enumerated(EnumType.STRING)
    @Column(name = "severity", nullable = false, length = 20)
    private AnomalySeverity severity;

    @Enumerated(EnumType.STRING)
    @Column(name = "status", nullable = false, length = 20)
    private AlertStatus status = AlertStatus.OPEN;

    @Column(name = "message", nullable = false, columnDefinition = "TEXT")
    private String message;

    @Column(name = "metric_value")
    private Double metricValue;

    @Column(name = "threshold_value")
    private Double thresholdValue;

    @Column(name = "detected_at", nullable = false)
    private Instant detectedAt;

    @Column(name = "acknowledged_at")
    private Instant acknowledgedAt;

    @Column(name = "resolved_at")
    private Instant resolvedAt;

    @Column(name = "acknowledged_by", length = 100)
    private String acknowledgedBy;

    protected AnomalyAlert() {
    }

    public AnomalyAlert(
            MonitoringStation station,
            AnomalyType anomalyType,
            AnomalySeverity severity,
            String message,
            Double metricValue,
            Double thresholdValue,
            Instant detectedAt
    ) {
        this.station = station;
        this.anomalyType = anomalyType;
        this.severity = severity;
        this.status = AlertStatus.OPEN;
        this.message = message;
        this.metricValue = metricValue;
        this.thresholdValue = thresholdValue;
        this.detectedAt = detectedAt;
    }

    public Long getId() { return id; }
    public MonitoringStation getStation() { return station; }
    public AnomalyType getAnomalyType() { return anomalyType; }
    public AnomalySeverity getSeverity() { return severity; }
    public AlertStatus getStatus() { return status; }
    public String getMessage() { return message; }
    public Double getMetricValue() { return metricValue; }
    public Double getThresholdValue() { return thresholdValue; }
    public Instant getDetectedAt() { return detectedAt; }
    public Instant getAcknowledgedAt() { return acknowledgedAt; }
    public Instant getResolvedAt() { return resolvedAt; }
    public String getAcknowledgedBy() { return acknowledgedBy; }

    public void updateObservation(AnomalySeverity severity, String message, Double metricValue, Double thresholdValue, Instant detectedAt) {
        this.severity = severity;
        this.message = message;
        this.metricValue = metricValue;
        this.thresholdValue = thresholdValue;
        this.detectedAt = detectedAt;
    }

    public void acknowledge(String operator, Instant at) {
        this.status = AlertStatus.ACKNOWLEDGED;
        this.acknowledgedBy = operator;
        this.acknowledgedAt = at;
    }

    public void resolve(Instant at) {
        this.status = AlertStatus.RESOLVED;
        this.resolvedAt = at;
    }
}
