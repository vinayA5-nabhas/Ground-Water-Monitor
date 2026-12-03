package com.example.groundwater.dto;

public record ImportRowError(
        int rowNumber,
        String rawLine,
        String reason
) {
}
