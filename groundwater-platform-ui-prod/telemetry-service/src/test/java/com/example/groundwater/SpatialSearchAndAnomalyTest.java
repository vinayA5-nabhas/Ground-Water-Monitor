package com.example.groundwater;

import com.example.groundwater.repository.StationRepository;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.transaction.annotation.Transactional;

import static org.hamcrest.Matchers.greaterThan;
import static org.hamcrest.Matchers.greaterThanOrEqualTo;
import static org.hamcrest.Matchers.hasItem;
import static org.hamcrest.Matchers.hasSize;
import static org.hamcrest.Matchers.lessThanOrEqualTo;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

@SpringBootTest
@AutoConfigureMockMvc
@Transactional
class SpatialSearchAndAnomalyTest {

    @Autowired
    private MockMvc mockMvc;

    @Autowired
    private StationRepository stationRepository;

    @Test
    void radiusSearchReturnsNearbyStationsSortedByDistanceKm() throws Exception {
        // Search around ST-01 (Secunderabad: 17.44, 78.498) within 25 km
        mockMvc.perform(get("/api/stations/search")
                        .param("lat", "17.44")
                        .param("lon", "78.498")
                        .param("radiusKm", "25"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$", hasSize(greaterThanOrEqualTo(2))))
                .andExpect(jsonPath("$[0].stationCode").value("ST-01"))
                .andExpect(jsonPath("$[0].distanceKm").value(0.0))
                .andExpect(jsonPath("$[1].distanceKm", lessThanOrEqualTo(25.0)));
    }

    @Test
    void boundingBoxSearchFiltersCorrectlyAndSupportsBasinFilter() throws Exception {
        mockMvc.perform(get("/api/stations/search")
                        .param("minLat", "17.15")
                        .param("maxLat", "17.50")
                        .param("minLon", "78.35")
                        .param("maxLon", "78.70")
                        .param("basin", "Musi"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$[*].stationCode", hasItem("ST-01")))
                .andExpect(jsonPath("$[*].stationCode", hasItem("ST-02")));
    }

    @Test
    void invalidSpatialSearchReturnsRfc7807ProblemDetail() throws Exception {
        mockMvc.perform(get("/api/stations/search")
                        .param("minLat", "18.0")
                        .param("maxLat", "17.0")
                        .param("minLon", "78.0")
                        .param("maxLon", "79.0"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.title").value("Invalid Request"))
                .andExpect(jsonPath("$.status").value(400))
                .andExpect(jsonPath("$.detail").isNotEmpty());
    }

    @Test
    void detectsAllFiveAnomalyTypesOnSeededDataset() throws Exception {
        mockMvc.perform(get("/api/anomalies"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$", hasSize(greaterThan(0))))
                .andExpect(jsonPath("$[*].type", hasItem("CRITICAL_THRESHOLD")))
                .andExpect(jsonPath("$[*].type", hasItem("WARNING_THRESHOLD")))
                .andExpect(jsonPath("$[*].type", hasItem("SUDDEN_DROP")))
                .andExpect(jsonPath("$[*].type", hasItem("STALE_SENSOR")))
                .andExpect(jsonPath("$[*].type", hasItem("TELEMETRY_GAP")));
    }

    @Test
    void stationAnomalyEndpointDetectsSt19TelemetryGapAndSt05StaleSensor() throws Exception {
        Long st19Id = stationRepository.findByStationCode("ST-19").orElseThrow().getId();
        Long st05Id = stationRepository.findByStationCode("ST-05").orElseThrow().getId();

        mockMvc.perform(get("/api/stations/{id}/anomalies", st19Id))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$[*].type", hasItem("TELEMETRY_GAP")));

        mockMvc.perform(get("/api/stations/{id}/anomalies", st05Id))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$[*].type", hasItem("STALE_SENSOR")));
    }

    @Test
    void duplicateSingleReadingReturns409ProblemDetail() throws Exception {
        Long st01Id = stationRepository.findByStationCode("ST-01").orElseThrow().getId();

        mockMvc.perform(post("/api/stations/{id}/readings", st01Id)
                        .contentType(MediaType.APPLICATION_JSON)
                        /* .content("{"waterLevelMeters":10.5,"recordedAt":"2026-11-09T06:00:00Z","source":"DUP"}"))
                .andExpect(status().isConflict()) */

                .content("{\"waterLevelMeters\":10.5,\"recordedAt\":\"2026-11-09T06:00:00Z\",\"source\":\"DUP\"}")).andExpect(status().isConflict())

                
                .andExpect(jsonPath("$.title").value("Duplicate Reading"))
                .andExpect(jsonPath("$.status").value(409))
                .andExpect(jsonPath("$.stationCode").value("ST-01"));
    }
}
