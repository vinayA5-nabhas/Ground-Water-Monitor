package com.example.groundwater.dto;

public record BasinSummaryDto(
        String basin,
        long stationCount,
        double averageWellDepthMeters
) {
}