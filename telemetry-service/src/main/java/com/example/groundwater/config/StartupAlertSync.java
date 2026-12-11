package com.example.groundwater.config;

import com.example.groundwater.repository.StationRepository;
import com.example.groundwater.service.AlertService;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.boot.CommandLineRunner;
import org.springframework.stereotype.Component;

/**
 * Syncs anomaly alerts from existing database records on startup if anomaly_alerts is empty.
 * Does not load CSV files or insert hardcoded seed data.
 */
@Component
public class StartupAlertSync implements CommandLineRunner {

    private static final Logger log = LoggerFactory.getLogger(StartupAlertSync.class);

    private final StationRepository stationRepository;
    private final AlertService alertService;

    public StartupAlertSync(StationRepository stationRepository, AlertService alertService) {
        this.stationRepository = stationRepository;
        this.alertService = alertService;
    }

    @Override
    public void run(String... args) {
        long stations = stationRepository.count();
        if (stations == 0) {
            log.info("No stations found in database; skipping initial anomaly alert sync.");
            return;
        }
        log.info("Database ready with {} monitoring stations; ensuring initial anomaly alerts are synced.", stations);
        alertService.syncAllStationAlertsIfEmpty();
    }
}
