package com.example.bore.controller;

import com.example.bore.dto.BoreAnalysisDtos.BoreAnalysisRequest;
import com.example.bore.dto.BoreAnalysisDtos.BoreAnalysisResponse;
import com.example.bore.service.BoreAnalysisService;
import java.util.List;
import java.util.Map;
import java.util.Set;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestController;

@RestController
@RequestMapping("/api/bore-points")
public class BoreAnalysisController {

    private static final Logger log = LoggerFactory.getLogger(BoreAnalysisController.class);
    private static final Set<Integer> ALLOWED_PRECISION_METERS = Set.of(1, 5, 10);
    private static final double BOUNDS_EPSILON = 1e-9;

    private final BoreAnalysisService boreAnalysisService;

    public BoreAnalysisController(BoreAnalysisService boreAnalysisService) {
        this.boreAnalysisService = boreAnalysisService;
    }

    @PostMapping("/detect")
    public BoreAnalysisResponse detect(@RequestBody BoreAnalysisRequest request) {
        if (request == null) {
            throw new IllegalArgumentException("Request body is required.");
        }
        // NaN makes every range comparison below false, so it must be rejected explicitly.
        if (!Double.isFinite(request.minLat()) || !Double.isFinite(request.maxLat())
                || !Double.isFinite(request.minLon()) || !Double.isFinite(request.maxLon())) {
            throw new IllegalArgumentException("Coordinates must be finite numbers.");
        }
        if (request.minLat() < -90 || request.maxLat() > 90
                || request.minLon() < -180 || request.maxLon() > 180) {
            throw new IllegalArgumentException("Coordinates are outside valid WGS84 bounds.");
        }
        if (request.minLat() >= request.maxLat() || request.minLon() >= request.maxLon()) {
            throw new IllegalArgumentException("minLat must be less than maxLat and minLon less than maxLon.");
        }
        if ((request.maxLat() - request.minLat()) > 1.5 || (request.maxLon() - request.minLon()) > 1.5) {
            throw new IllegalArgumentException("Selected area is too large (max span is 1.5 degrees). Zoom in closer and select a smaller loop.");
        }
        if (request.precisionMeters() != null && !ALLOWED_PRECISION_METERS.contains(request.precisionMeters())) {
            throw new IllegalArgumentException("Location precision must be 1, 5, or 10 metres.");
        }
        if (request.polygon() != null && !request.polygon().isEmpty()) {
            validatePolygon(request);
        }
        return boreAnalysisService.analyzeArea(request);
    }

    private static void validatePolygon(BoreAnalysisRequest request) {
        List<List<Double>> corners = request.polygon();
        if (corners.size() < 3 || corners.size() > 200) {
            throw new IllegalArgumentException("A closed selection loop needs between 3 and 200 corners.");
        }
        for (List<Double> corner : corners) {
            if (corner == null || corner.size() != 2 || corner.get(0) == null || corner.get(1) == null
                    || !Double.isFinite(corner.get(0)) || !Double.isFinite(corner.get(1))) {
                throw new IllegalArgumentException("Each corner must be a [lat, lon] pair of finite numbers.");
            }
            double lat = corner.get(0);
            double lon = corner.get(1);
            if (lat < request.minLat() - BOUNDS_EPSILON || lat > request.maxLat() + BOUNDS_EPSILON
                    || lon < request.minLon() - BOUNDS_EPSILON || lon > request.maxLon() + BOUNDS_EPSILON) {
                throw new IllegalArgumentException("Selection loop corners must lie inside the enclosing bounds.");
            }
        }
    }

    @ExceptionHandler(IllegalArgumentException.class)
    @ResponseStatus(HttpStatus.BAD_REQUEST)
    public Map<String, String> handleInvalidRequest(IllegalArgumentException ex) {
        log.warn("scan rejected: {}", ex.getMessage());
        return Map.of("error", "INVALID_AREA", "message", ex.getMessage());
    }
}
