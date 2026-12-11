package com.example.groundwater.dto;

import java.time.Instant;

public record CreateReadingRequest(
        Double waterLevelMeters,
        Instant recordedAt,
        String source
) {
}