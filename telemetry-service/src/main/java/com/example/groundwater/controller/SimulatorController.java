package com.example.groundwater.controller;

import com.example.groundwater.dto.SimulatorConfigRequest;
import com.example.groundwater.dto.SimulatorStatusDto;
import com.example.groundwater.service.TelemetrySimulatorService;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PatchMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

@RestController
@RequestMapping("/api/simulator")
public class SimulatorController {

    private final TelemetrySimulatorService simulatorService;

    public SimulatorController(TelemetrySimulatorService simulatorService) {
        this.simulatorService = simulatorService;
    }

    @GetMapping("/status")
    public SimulatorStatusDto status() {
        return simulatorService.getStatus();
    }

    @PostMapping("/start")
    public SimulatorStatusDto start(
            @RequestParam(required = false) Long intervalMs,
            @RequestParam(required = false) Integer batchSize,
            @RequestParam(required = false) Double spikeProbability,
            @RequestParam(required = false) Double dropProbability,
            @RequestBody(required = false) SimulatorConfigRequest body
    ) {
        SimulatorConfigRequest merged = mergeConfig(intervalMs, batchSize, spikeProbability, dropProbability, body);
        return simulatorService.start(merged);
    }

    @PostMapping("/stop")
    public SimulatorStatusDto stop() {
        return simulatorService.stop();
    }

    @PatchMapping("/speed")
    public SimulatorStatusDto updateSpeed(
            @RequestParam(required = false) Long intervalMs,
            @RequestParam(required = false) Integer batchSize,
            @RequestParam(required = false) Double spikeProbability,
            @RequestParam(required = false) Double dropProbability,
            @RequestBody(required = false) SimulatorConfigRequest body
    ) {
        SimulatorConfigRequest merged = mergeConfig(intervalMs, batchSize, spikeProbability, dropProbability, body);
        return simulatorService.updateConfig(merged);
    }

    @PostMapping("/tick")
    public SimulatorStatusDto triggerTick() {
        return simulatorService.runSingleTick();
    }

    private static SimulatorConfigRequest mergeConfig(
            Long intervalMs,
            Integer batchSize,
            Double spikeProbability,
            Double dropProbability,
            SimulatorConfigRequest body
    ) {
        return new SimulatorConfigRequest(
                intervalMs != null ? intervalMs : (body != null ? body.intervalMs() : null),
                batchSize != null ? batchSize : (body != null ? body.batchSize() : null),
                spikeProbability != null ? spikeProbability : (body != null ? body.spikeProbability() : null),
                dropProbability != null ? dropProbability : (body != null ? body.dropProbability() : null)
        );
    }
}
