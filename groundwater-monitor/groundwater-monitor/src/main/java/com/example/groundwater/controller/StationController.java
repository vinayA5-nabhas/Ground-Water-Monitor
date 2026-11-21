package com.example.groundwater.controller;

import com.example.groundwater.dto.BasinSummaryDto;
import com.example.groundwater.dto.CreateReadingRequest;
import com.example.groundwater.dto.ReadingDto;
import com.example.groundwater.dto.StationDetailDto;
import com.example.groundwater.dto.StationDto;
import com.example.groundwater.service.ReadingService;
import com.example.groundwater.service.StationService;
import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.*;

import java.util.List;

@RestController
@RequestMapping("/api/stations")
public class StationController {

    private final StationService stationService;
    private final ReadingService readingService;

    public StationController(StationService stationService, ReadingService readingService) {
        this.stationService = stationService;
        this.readingService = readingService;
    }

    @GetMapping
    public List<StationDto> listStations(@RequestParam(required = false) String basin) {
        return stationService.listStations(basin);
    }

    @GetMapping("/{id}")
    public StationDetailDto getStation(@PathVariable Long id) {
        return stationService.getStationDetail(id);
    }

    @GetMapping("/basins")
    public List<BasinSummaryDto> listBasins() {
        return stationService.getBasinSummaries();
    }

    @PostMapping("/{id}/readings")
    @ResponseStatus(HttpStatus.CREATED)
    public ReadingDto addReading(@PathVariable Long id, @RequestBody CreateReadingRequest request) {
        return readingService.addReading(id, request);
    }
}