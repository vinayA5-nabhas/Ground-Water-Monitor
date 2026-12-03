package com.example.groundwater.controller;

import com.example.groundwater.dto.AcknowledgeAlertRequest;
import com.example.groundwater.dto.AnomalyAlertDto;
import com.example.groundwater.dto.AnomalySeverity;
import com.example.groundwater.model.AlertStatus;
import com.example.groundwater.service.AlertService;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PatchMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

import java.util.List;

@RestController
@RequestMapping("/api/alerts")
public class AlertController {

    private final AlertService alertService;

    public AlertController(AlertService alertService) {
        this.alertService = alertService;
    }

    @GetMapping
    public List<AnomalyAlertDto> listAlerts(
            @RequestParam(required = false) AlertStatus status,
            @RequestParam(required = false) Long stationId,
            @RequestParam(required = false) AnomalySeverity severity,
            @RequestParam(required = false) String basin
    ) {
        return alertService.listAlerts(status, stationId, severity, basin);
    }

    @GetMapping("/{id}")
    public AnomalyAlertDto getAlert(@PathVariable Long id) {
        return alertService.getAlert(id);
    }

    @PostMapping("/sync")
    public List<AnomalyAlertDto> syncAlerts() {
        return alertService.syncAllStationAlerts();
    }

    @PatchMapping("/{id}/acknowledge")
    public AnomalyAlertDto acknowledgeAlert(
            @PathVariable Long id,
            @RequestBody(required = false) AcknowledgeAlertRequest request
    ) {
        String operator = request != null ? request.acknowledgedBy() : null;
        return alertService.acknowledgeAlert(id, operator);
    }

    @PatchMapping("/{id}/resolve")
    public AnomalyAlertDto resolveAlert(@PathVariable Long id) {
        return alertService.resolveAlert(id);
    }
}
