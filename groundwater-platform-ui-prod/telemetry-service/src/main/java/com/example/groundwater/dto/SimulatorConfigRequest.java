package com.example.groundwater.dto;

public record SimulatorConfigRequest(
        Long intervalMs,
        Integer batchSize,
        Double spikeProbability,
        Double dropProbability
) {
}
