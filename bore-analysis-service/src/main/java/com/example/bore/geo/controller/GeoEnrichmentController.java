package com.example.bore.geo.controller;

import com.example.bore.geo.dto.GeoEnrichmentResponse;
import com.example.bore.geo.service.GeoEnrichmentService;
import java.util.Map;
import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestController;

@RestController
@RequestMapping("/api/geo")
public class GeoEnrichmentController {

    private final GeoEnrichmentService geoEnrichmentService;

    public GeoEnrichmentController(GeoEnrichmentService geoEnrichmentService) {
        this.geoEnrichmentService = geoEnrichmentService;
    }

    @GetMapping("/enrich")
    public GeoEnrichmentResponse enrich(
            @RequestParam double minLat,
            @RequestParam double maxLat,
            @RequestParam double minLon,
            @RequestParam double maxLon
    ) {
        if (minLat < -90 || maxLat > 90 || minLon < -180 || maxLon > 180) {
            throw new IllegalArgumentException("Coordinates out of valid WGS84 bounds.");
        }
        if (minLat >= maxLat || minLon >= maxLon) {
            throw new IllegalArgumentException("minLat must be less than maxLat and minLon less than maxLon.");
        }
        if ((maxLat - minLat) > 1.5 || (maxLon - minLon) > 1.5) {
            throw new IllegalArgumentException("Selected area is too large (max span is 1.5 degrees). Zoom in and select a smaller box.");
        }

        return geoEnrichmentService.enrichArea(
                round3(minLat), round3(maxLat), round3(minLon), round3(maxLon)
        );
    }

    @ExceptionHandler(IllegalArgumentException.class)
    @ResponseStatus(HttpStatus.BAD_REQUEST)
    public Map<String, String> handleBadRequest(IllegalArgumentException ex) {
        return Map.of("error", "INVALID_AREA", "message", ex.getMessage());
    }

    private double round3(double v) {
        return Math.round(v * 1000.0) / 1000.0;
    }
}