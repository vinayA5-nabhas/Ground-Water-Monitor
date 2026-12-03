package com.example.groundwater.exception;

import java.time.Instant;

public class DuplicateReadingException extends RuntimeException {
    private final String stationCode;
    private final Instant recordedAt;

    public DuplicateReadingException(String stationCode, Instant recordedAt) {
        super("A reading already exists for station " + stationCode + " at " + recordedAt);
        this.stationCode = stationCode;
        this.recordedAt = recordedAt;
    }

    public String getStationCode() { return stationCode; }
    public Instant getRecordedAt() { return recordedAt; }
}
