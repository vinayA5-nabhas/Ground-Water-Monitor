package com.example.groundwater.model;

import jakarta.persistence.*;

@Entity
@Table(name = "monitoring_stations")
public class MonitoringStation {

    @Id
    @GeneratedValue(strategy = GenerationType.IDENTITY)
    private Long id;

    @Column(nullable = false, unique = true)
    private String stationCode;

    @Column(nullable = false)
    private String name;

    @Column(nullable = false)
    private String basin;

    @Column(nullable = false)
    private double latitude;

    @Column(nullable = false)
    private double longitude;

    @Column(nullable = false)
    private double wellDepthMeters;

    @Column(nullable = false)
    private double warningThresholdMeters;

    @Column(nullable = false)
    private double criticalThresholdMeters;

    protected MonitoringStation() {
    }

    public MonitoringStation(
            String stationCode,
            String name,
            String basin,
            double latitude,
            double longitude,
            double wellDepthMeters,
            double warningThresholdMeters,
            double criticalThresholdMeters
    ) {
        this.stationCode = stationCode;
        this.name = name;
        this.basin = basin;
        this.latitude = latitude;
        this.longitude = longitude;
        this.wellDepthMeters = wellDepthMeters;
        this.warningThresholdMeters = warningThresholdMeters;
        this.criticalThresholdMeters = criticalThresholdMeters;
    }

    public Long getId() { return id; }
    public String getStationCode() { return stationCode; }
    public String getName() { return name; }
    public String getBasin() { return basin; }
    public double getLatitude() { return latitude; }
    public double getLongitude() { return longitude; }
    public double getWellDepthMeters() { return wellDepthMeters; }
    public double getWarningThresholdMeters() { return warningThresholdMeters; }
    public double getCriticalThresholdMeters() { return criticalThresholdMeters; }

    public void setName(String name) { this.name = name; }
    public void setBasin(String basin) { this.basin = basin; }
    public void setLatitude(double latitude) { this.latitude = latitude; }
    public void setLongitude(double longitude) { this.longitude = longitude; }
    public void setWellDepthMeters(double wellDepthMeters) { this.wellDepthMeters = wellDepthMeters; }
    public void setWarningThresholdMeters(double warningThresholdMeters) { this.warningThresholdMeters = warningThresholdMeters; }
    public void setCriticalThresholdMeters(double criticalThresholdMeters) { this.criticalThresholdMeters = criticalThresholdMeters; }
}