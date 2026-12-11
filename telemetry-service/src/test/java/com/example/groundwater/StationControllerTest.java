package com.example.groundwater;

import com.example.groundwater.repository.StationRepository;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.transaction.annotation.Transactional;

import static org.hamcrest.Matchers.hasSize;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

@SpringBootTest
@AutoConfigureMockMvc
@Transactional
class StationControllerTest {

    @Autowired
    private MockMvc mockMvc;

    @Autowired
    private StationRepository stationRepository;

    @Test
    void listsAllSeededStationsAndFiltersByBasin() throws Exception {
        mockMvc.perform(get("/api/stations"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$", hasSize(25)));

        mockMvc.perform(get("/api/stations").param("basin", "Musi"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$", hasSize(5)));
    }

    @Test
    void returnsBasinSummaries() throws Exception {
        mockMvc.perform(get("/api/stations/basins"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$", hasSize(4)));
    }

    @Test
    void returnsStationDetailOrNotFound() throws Exception {
        Long st01Id = stationRepository.findByStationCode("ST-01").orElseThrow().getId();

        mockMvc.perform(get("/api/stations/{id}", st01Id))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.station.stationCode").value("ST-01"))
                .andExpect(jsonPath("$.readings", hasSize(10)));

        mockMvc.perform(get("/api/stations/99999"))
                .andExpect(status().isNotFound());
    }

    @Test
    void rejectsReadingDeeperThanTheWellOrDatedInTheFuture() throws Exception {
        Long st01Id = stationRepository.findByStationCode("ST-01").orElseThrow().getId();

        // ST-01 is 45 m deep, so a 60 m depth to water is physically impossible.
        mockMvc.perform(post("/api/stations/{id}/readings", st01Id)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"waterLevelMeters\":60.0,\"source\":\"TEST_RUN\"}"))
                .andExpect(status().isBadRequest());

        mockMvc.perform(post("/api/stations/{id}/readings", st01Id)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"waterLevelMeters\":13.0,\"recordedAt\":\"2999-01-01T00:00:00Z\"}"))
                .andExpect(status().isBadRequest());
    }

    @Test
    void createsValidReadingAndRejectsNegativeLevel() throws Exception {
        Long st01Id = stationRepository.findByStationCode("ST-01").orElseThrow().getId();

        mockMvc.perform(post("/api/stations/{id}/readings", st01Id)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"waterLevelMeters\":13.25,\"source\":\"TEST_RUN\"}"))
                .andExpect(status().isCreated())
                .andExpect(jsonPath("$.stationCode").value("ST-01"))
                .andExpect(jsonPath("$.waterLevelMeters").value(13.25));

        mockMvc.perform(post("/api/stations/{id}/readings", st01Id)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"waterLevelMeters\":-2.0}"))
                .andExpect(status().isBadRequest());
    }
}