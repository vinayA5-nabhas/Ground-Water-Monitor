package com.example.groundwater.config;

import com.example.groundwater.model.MonitoringStation;
import com.example.groundwater.model.WaterLevelReading;
import com.example.groundwater.repository.ReadingRepository;
import com.example.groundwater.repository.StationRepository;
import com.example.groundwater.service.AlertService;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.boot.CommandLineRunner;
import org.springframework.core.io.ClassPathResource;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Transactional;

import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;

@Component
public class SeedDataLoader implements CommandLineRunner {

    private static final Logger log = LoggerFactory.getLogger(SeedDataLoader.class);

    private final StationRepository stationRepository;
    private final ReadingRepository readingRepository;
    private final AlertService alertService;

    public SeedDataLoader(
            StationRepository stationRepository,
            ReadingRepository readingRepository,
            AlertService alertService
    ) {
        this.stationRepository = stationRepository;
        this.readingRepository = readingRepository;
        this.alertService = alertService;
    }

    @Override
    @Transactional
    public void run(String... args) throws Exception {
        Map<String, MonitoringStation> stationsByCode = new HashMap<>();
        for (MonitoringStation existing : stationRepository.findAll()) {
            stationsByCode.put(existing.getStationCode(), existing);
        }

        int insertedStations = loadMissingStations(stationsByCode);
        int insertedReadings = loadMissingReadings(stationsByCode);

        if (insertedStations > 0 || insertedReadings > 0) {
            log.info("Idempotent seed complete: inserted {} new stations and {} new readings (total stations={}, readings={})",
                    insertedStations, insertedReadings, stationRepository.count(), readingRepository.count());
        } else {
            log.info("Seed data already present (stations={}, readings={}); skipped duplicate inserts",
                    stationsByCode.size(), readingRepository.count());
        }

        alertService.syncAllStationAlertsIfEmpty();
    }

    private int loadMissingStations(Map<String, MonitoringStation> stationsByCode) throws Exception {
        List<MonitoringStation> toInsert = new ArrayList<>();
        ClassPathResource resource = new ClassPathResource("data/stations.csv");

        try (BufferedReader reader = new BufferedReader(
                new InputStreamReader(resource.getInputStream(), StandardCharsets.UTF_8))) {

            String line = reader.readLine(); // skip header
            while ((line = reader.readLine()) != null) {
                if (line.isBlank()) continue;
                String[] cols = line.split(",");
                String code = cols[0].trim();

                if (stationsByCode.containsKey(code)) {
                    continue;
                }

                MonitoringStation station = new MonitoringStation(
                        code,
                        cols[1].trim(),
                        cols[2].trim(),
                        Double.parseDouble(cols[3].trim()),
                        Double.parseDouble(cols[4].trim()),
                        Double.parseDouble(cols[5].trim()),
                        Double.parseDouble(cols[6].trim()),
                        Double.parseDouble(cols[7].trim())
                );
                toInsert.add(station);
            }
        }

        if (!toInsert.isEmpty()) {
            for (MonitoringStation saved : stationRepository.saveAll(toInsert)) {
                stationsByCode.put(saved.getStationCode(), saved);
            }
        }
        return toInsert.size();
    }

    private int loadMissingReadings(Map<String, MonitoringStation> stationsByCode) throws Exception {
        Set<ReadingKey> existingKeys = new HashSet<>();
        for (Object[] row : readingRepository.findAllStationAndTimestampKeys()) {
            existingKeys.add(new ReadingKey((Long) row[0], (Instant) row[1]));
        }

        List<WaterLevelReading> toInsert = new ArrayList<>();
        ClassPathResource resource = new ClassPathResource("data/readings.csv");

        try (BufferedReader reader = new BufferedReader(
                new InputStreamReader(resource.getInputStream(), StandardCharsets.UTF_8))) {

            String line = reader.readLine(); // skip header
            while ((line = reader.readLine()) != null) {
                if (line.isBlank()) continue;
                String[] cols = line.split(",");

                MonitoringStation station = stationsByCode.get(cols[0].trim());
                if (station == null) {
                    log.warn("Skipping reading for unknown stationCode '{}'", cols[0]);
                    continue;
                }

                Instant recordedAt = Instant.parse(cols[2].trim());
                ReadingKey key = new ReadingKey(station.getId(), recordedAt);
                if (!existingKeys.add(key)) {
                    continue;
                }

                toInsert.add(new WaterLevelReading(
                        station,
                        Double.parseDouble(cols[1].trim()),
                        recordedAt,
                        cols[3].trim()
                ));
            }
        }

        if (!toInsert.isEmpty()) {
            readingRepository.saveAll(toInsert);
        }
        return toInsert.size();
    }

    private record ReadingKey(Long stationId, Instant recordedAt) {}
}
