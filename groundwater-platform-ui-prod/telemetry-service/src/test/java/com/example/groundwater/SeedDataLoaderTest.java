package com.example.groundwater;

import com.example.groundwater.config.SeedDataLoader;
import com.example.groundwater.model.MonitoringStation;
import com.example.groundwater.model.WaterLevelReading;
import com.example.groundwater.repository.ReadingRepository;
import com.example.groundwater.repository.StationRepository;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.dao.DataIntegrityViolationException;

import java.time.Instant;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

@SpringBootTest
class SeedDataLoaderTest {

    @Autowired
    private StationRepository stationRepository;

    @Autowired
    private ReadingRepository readingRepository;

    @Autowired
    private SeedDataLoader seedDataLoader;

    @Test
    void seedsStationsAndReadingsOnStartup() {
        assertThat(stationRepository.count()).isEqualTo(25);
        assertThat(readingRepository.count()).isEqualTo(238);
        assertThat(stationRepository.findByStationCode("ST-01")).isPresent();
        assertThat(stationRepository.findByStationCode("ST-12")).isPresent();
    }

    @Test
    void reRunningSeedLoaderDoesNotDuplicateData() throws Exception {
        seedDataLoader.run();
        seedDataLoader.run();

        assertThat(stationRepository.count()).isEqualTo(25);
        assertThat(readingRepository.count()).isEqualTo(238);
    }

    @Test
    void rejectsDuplicateStationAndTimestampReading() {
        MonitoringStation st01 = stationRepository.findByStationCode("ST-01").orElseThrow();
        Instant existingTimestamp = Instant.parse("2026-11-09T06:00:00Z");

        assertThatThrownBy(() -> readingRepository.saveAndFlush(
                new WaterLevelReading(st01, 10.5, existingTimestamp, "DUP_TEST")
        )).isInstanceOf(DataIntegrityViolationException.class);
    }
}
