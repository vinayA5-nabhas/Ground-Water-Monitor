package com.example.groundwater;

import com.example.groundwater.repository.ReadingRepository;
import com.example.groundwater.repository.StationRepository;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;

import static org.assertj.core.api.Assertions.assertThat;

@SpringBootTest
class SeedDataLoaderTest {

    @Autowired
    private StationRepository stationRepository;

    @Autowired
    private ReadingRepository readingRepository;

    @Test
    void seedsStationsAndReadingsOnStartup() {
        assertThat(stationRepository.count()).isEqualTo(25);
        assertThat(readingRepository.count()).isEqualTo(238);
        assertThat(stationRepository.findByStationCode("ST-01")).isPresent();
        assertThat(stationRepository.findByStationCode("ST-12")).isPresent();
    }
}