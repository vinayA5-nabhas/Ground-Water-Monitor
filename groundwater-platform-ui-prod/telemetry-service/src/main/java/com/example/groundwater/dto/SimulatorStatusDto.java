package com.example.groundwater.dto;

import java.time.Instant;
import java.util.List;

public record SimulatorStatusDto(
        boolean running,
        long intervalMs,
        int batchSize,
        double spikeProbability,
        double dropProbability,
        long emittedReadings,
        long simulatedSpikes,
        long skippedDroppedSensors,
        List<String> droppedStationCodes,
        Instant startedAt,
        Instant lastTickAt
) {
}
