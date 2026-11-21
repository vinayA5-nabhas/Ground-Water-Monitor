package com.example.groundwater.dto;

import java.util.List;

public record StationDetailDto(
        StationDto station,
        List<ReadingDto> readings
) {
}