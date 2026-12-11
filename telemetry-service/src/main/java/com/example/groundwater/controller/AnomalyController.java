package com.example.groundwater.controller;

import com.example.groundwater.dto.AnomalyDto;
import com.example.groundwater.dto.AnomalySeverity;
import com.example.groundwater.dto.AnomalyType;
import com.example.groundwater.service.AnomalyDetectionService;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

import java.time.Instant;
import java.util.List;

@RestController
@RequestMapping("/api/anomalies")
public class AnomalyController {

    private final AnomalyDetectionService anomalyDetectionService;

    public AnomalyController(AnomalyDetectionService anomalyDetectionService) {
        this.anomalyDetectionService = anomalyDetectionService;
    }

    @GetMapping
    public List<AnomalyDto> listAnomalies(
            @RequestParam(required = false) String basin,
            @RequestParam(required = false) AnomalyType type,
            @RequestParam(required = false) AnomalySeverity severity,
            @RequestParam(required = false) Instant asOf,
            @RequestParam(required = false) Integer windowDays
    ) {
        return anomalyDetectionService.detectAll(basin, type, severity, asOf, windowDays);
    }
}
