package com.example.groundwater.controller;

import com.example.groundwater.dto.AnomalyDto;
import com.example.groundwater.dto.BasinSummaryDto;
import com.example.groundwater.dto.CreateReadingRequest;
import com.example.groundwater.dto.ReadingDto;
import com.example.groundwater.dto.StationDetailDto;
import com.example.groundwater.dto.StationDto;
import com.example.groundwater.dto.StationSearchResultDto;
import com.example.groundwater.service.AnomalyDetectionService;
import com.example.groundwater.service.ReadingService;
import com.example.groundwater.service.StationService;
import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.*;

import java.time.Instant;
import java.util.List;

@RestController
@RequestMapping("/api/stations")
public class StationController {

    private final StationService stationService;
    private final ReadingService readingService;
    private final AnomalyDetectionService anomalyDetectionService;

    public StationController(
            StationService stationService,
            ReadingService readingService,
            AnomalyDetectionService anomalyDetectionService
    ) {
        this.stationService = stationService;
        this.readingService = readingService;
        this.anomalyDetectionService = anomalyDetectionService;
    }

    @GetMapping
    public List<StationDto> listStations(@RequestParam(required = false) String basin) {
        return stationService.listStations(basin);
    }

    @GetMapping("/search")
    public List<StationSearchResultDto> searchStations(
            @RequestParam(required = false) Double minLat,
            @RequestParam(required = false) Double maxLat,
            @RequestParam(required = false) Double minLon,
            @RequestParam(required = false) Double maxLon,
            @RequestParam(required = false) Double lat,
            @RequestParam(required = false) Double lon,
            @RequestParam(required = false) Double radiusKm,
            @RequestParam(required = false) String basin
    ) {
        return stationService.searchStations(minLat, maxLat, minLon, maxLon, lat, lon, radiusKm, basin);
    }

    @GetMapping("/{id}")
    public StationDetailDto getStation(@PathVariable Long id) {
        return stationService.getStationDetail(id);
    }

    @GetMapping("/{id}/anomalies")
    public List<AnomalyDto> getStationAnomalies(
            @PathVariable Long id,
            @RequestParam(required = false) Instant asOf,
            @RequestParam(required = false) Integer windowDays
    ) {
        return anomalyDetectionService.detectForStation(id, asOf, windowDays);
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
