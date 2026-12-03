package com.example.groundwater.config;

import org.springframework.boot.context.properties.ConfigurationProperties;
import org.springframework.stereotype.Component;

@Component
@ConfigurationProperties(prefix = "groundwater.anomaly")
public class AnomalyProperties {

    /** Rolling lookback window (days) used when scanning station reading history. */
    private int windowDays = 14;

    /** Minimum single-interval increase in depth-to-water (meters) flagged as SUDDEN_DROP. */
    private double suddenDropMeters = 1.5;

    /** Hours since latest reading before a station is flagged as STALE_SENSOR. */
    private long staleHours = 72;

    /** Hours between two consecutive readings inside the window before flagging TELEMETRY_GAP. */
    private long telemetryGapHours = 48;

    /**
     * When false (default), default reference time anchors to the latest reading across the network
     * so historical seed datasets and live sensor streams both evaluate staleness accurately.
     * When true, anchors strictly to Instant.now().
     */
    private boolean useWallClock = false;

    public int getWindowDays() { return windowDays; }
    public void setWindowDays(int windowDays) { this.windowDays = windowDays; }

    public double getSuddenDropMeters() { return suddenDropMeters; }
    public void setSuddenDropMeters(double suddenDropMeters) { this.suddenDropMeters = suddenDropMeters; }

    public long getStaleHours() { return staleHours; }
    public void setStaleHours(long staleHours) { this.staleHours = staleHours; }

    public long getTelemetryGapHours() { return telemetryGapHours; }
    public void setTelemetryGapHours(long telemetryGapHours) { this.telemetryGapHours = telemetryGapHours; }

    public boolean isUseWallClock() { return useWallClock; }
    public void setUseWallClock(boolean useWallClock) { this.useWallClock = useWallClock; }
}
