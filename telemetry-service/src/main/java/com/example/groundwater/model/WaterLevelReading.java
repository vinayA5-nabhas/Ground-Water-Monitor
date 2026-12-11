package com.example.groundwater.model;

import jakarta.persistence.*;
import java.time.Instant;

@Entity
@Table(
        name = "water_level_readings",
        uniqueConstraints = @UniqueConstraint(
                name = "uq_reading_station_recorded_at",
                columnNames = {"station_id", "recorded_at"}
        )
)
public class WaterLevelReading {

    @Id
    @GeneratedValue(strategy = GenerationType.IDENTITY)
    private Long id;

    @ManyToOne(fetch = FetchType.LAZY, optional = false)
    @JoinColumn(name = "station_id", nullable = false)
    private MonitoringStation station;

    // Depth to water level in meters below ground level (higher value = deeper/lower water table)
    @Column(nullable = false)
    private double waterLevelMeters;

    @Column(nullable = false)
    private Instant recordedAt;

    @Column(nullable = false)
    private String source;

    protected WaterLevelReading() {
    }

    public WaterLevelReading(MonitoringStation station, double waterLevelMeters, Instant recordedAt, String source) {
        this.station = station;
        this.waterLevelMeters = waterLevelMeters;
        this.recordedAt = recordedAt;
        this.source = source;
    }

    public Long getId() { return id; }
    public MonitoringStation getStation() { return station; }
    public double getWaterLevelMeters() { return waterLevelMeters; }
    public Instant getRecordedAt() { return recordedAt; }
    public String getSource() { return source; }
}
