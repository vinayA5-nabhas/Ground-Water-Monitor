package com.example.groundwater.config;

import com.example.groundwater.model.MonitoringStation;
import com.example.groundwater.model.WaterLevelReading;
import com.example.groundwater.repository.ReadingRepository;
import com.example.groundwater.repository.StationRepository;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.boot.CommandLineRunner;
import org.springframework.core.io.ClassPathResource;
import org.springframework.stereotype.Component;

import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.util.HashMap;
import java.util.Map;

@Component
public class SeedDataLoader implements CommandLineRunner {

    private static final Logger log = LoggerFactory.getLogger(SeedDataLoader.class);

    private final StationRepository stationRepository;
    private final ReadingRepository readingRepository;

    public SeedDataLoader(StationRepository stationRepository, ReadingRepository readingRepository) {
        this.stationRepository = stationRepository;
        this.readingRepository = readingRepository;
    }

    @Override
    public void run(String... args) throws Exception {
        if (stationRepository.count() > 0) {
            return;
        }

        Map<String, MonitoringStation> stationsByCode = loadStations();
        int readingCount = loadReadings(stationsByCode);

        log.info("Seeded {} monitoring stations and {} water-level readings", stationsByCode.size(), readingCount);
    }

    private Map<String, MonitoringStation> loadStations() throws Exception {
        Map<String, MonitoringStation> map = new HashMap<>();
        ClassPathResource resource = new ClassPathResource("data/stations.csv");

        try (BufferedReader reader = new BufferedReader(
                new InputStreamReader(resource.getInputStream(), StandardCharsets.UTF_8))) {

            String line = reader.readLine(); // skip header
            while ((line = reader.readLine()) != null) {
                if (line.isBlank()) continue;
                String[] cols = line.split(",");

                MonitoringStation station = new MonitoringStation(
                        cols[0].trim(),
                        cols[1].trim(),
                        cols[2].trim(),
                        Double.parseDouble(cols[3].trim()),
                        Double.parseDouble(cols[4].trim()),
                        Double.parseDouble(cols[5].trim()),
                        Double.parseDouble(cols[6].trim()),
                        Double.parseDouble(cols[7].trim())
                );

                MonitoringStation saved = stationRepository.save(station);
                map.put(saved.getStationCode(), saved);
            }
        }
        return map;
    }

    private int loadReadings(Map<String, MonitoringStation> stationsByCode) throws Exception {
        int count = 0;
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

                WaterLevelReading reading = new WaterLevelReading(
                        station,
                        Double.parseDouble(cols[1].trim()),
                        Instant.parse(cols[2].trim()),
                        cols[3].trim()
                );

                readingRepository.save(reading);
                count++;
            }
        }
        return count;
    }
}