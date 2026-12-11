package com.example.groundwater;

import com.example.groundwater.dto.CreateReadingRequest;
import com.example.groundwater.dto.ReadingDto;
import com.example.groundwater.dto.StationDto;
import com.example.groundwater.repository.StationRepository;
import com.example.groundwater.service.ReadingService;
import com.example.groundwater.service.StationService;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.transaction.annotation.Transactional;

import java.time.Instant;

import static org.assertj.core.api.Assertions.assertThat;

@SpringBootTest
@Transactional
class ReadingServiceTest {

    @Autowired
    private ReadingService readingService;

    @Autowired
    private StationService stationService;

    @Autowired
    private StationRepository stationRepository;

    @Test
    void addsReadingAndUpdatesStationHistory() {
        Long st02Id = stationRepository.findByStationCode("ST-02").orElseThrow().getId();

        ReadingDto created = readingService.addReading(
                st02Id,
                new CreateReadingRequest(14.75, Instant.parse("2026-11-19T06:00:00Z"), "UNIT_TEST")
        );

        assertThat(created.stationCode()).isEqualTo("ST-02");
        assertThat(created.waterLevelMeters()).isEqualTo(14.75);
        assertThat(stationService.getStationDetail(st02Id).readings()).hasSize(11);
        assertThat(readingService.getRecentReadings()).isNotEmpty();
    }

    @Test
    void stationListReportsNewestSeededReadingAsLatest() {
        // readings.csv: ST-01 runs 9.60 m (2026-11-09) up to 10.68 m (2026-11-18); 10.68 m must be "latest".
        StationDto st01 = stationService.listStations(null).stream()
                .filter(s -> s.stationCode().equals("ST-01"))
                .findFirst()
                .orElseThrow();

        assertThat(st01.latestWaterLevelMeters()).isEqualTo(10.68);
        assertThat(st01.latestRecordedAt()).isEqualTo(Instant.parse("2026-11-18T06:00:00Z"));
    }
}