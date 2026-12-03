package com.example.groundwater;

import com.example.groundwater.dto.AnomalyType;
import com.example.groundwater.model.AlertStatus;
import com.example.groundwater.model.AnomalyAlert;
import com.example.groundwater.repository.AnomalyAlertRepository;
import com.example.groundwater.repository.ReadingRepository;
import com.example.groundwater.repository.StationRepository;
import com.example.groundwater.service.TelemetrySimulatorService;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.http.MediaType;
import org.springframework.test.annotation.DirtiesContext;
import org.springframework.test.web.servlet.MockMvc;

import java.util.EnumSet;

import static org.assertj.core.api.Assertions.assertThat;
import static org.hamcrest.Matchers.greaterThan;
import static org.hamcrest.Matchers.hasItem;
import static org.hamcrest.Matchers.hasSize;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

@SpringBootTest
@AutoConfigureMockMvc
@DirtiesContext(classMode = DirtiesContext.ClassMode.AFTER_CLASS)
class AlertLifecycleAndSimulatorTest {

    @Autowired
    private MockMvc mockMvc;

    @Autowired
    private StationRepository stationRepository;

    @Autowired
    private ReadingRepository readingRepository;

    @Autowired
    private AnomalyAlertRepository alertRepository;

    @Autowired
    private TelemetrySimulatorService simulatorService;

    @AfterEach
    void tearDown() {
        simulatorService.stop();
    }

    @Test
    void persistedAlertsTransitionThroughOpenAcknowledgedAndResolved() throws Exception {
        // Initial startup sync already persisted seeded anomalies into anomaly_alerts
        mockMvc.perform(get("/api/alerts").param("status", "OPEN"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$", hasSize(greaterThan(0))))
                .andExpect(jsonPath("$[*].stationCode", hasItem("ST-12")));

        AnomalyAlert target = alertRepository.findAllWithStationOrderByDetectedAtDesc().stream()
                .filter(a -> a.getStatus() == AlertStatus.OPEN)
                .findFirst()
                .orElseThrow();

        // OPEN -> ACKNOWLEDGED
        mockMvc.perform(patch("/api/alerts/{id}/acknowledge", target.getId())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"acknowledgedBy\":\"field-engineer\"}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.status").value("ACKNOWLEDGED"))
                .andExpect(jsonPath("$.acknowledgedBy").value("field-engineer"))
                .andExpect(jsonPath("$.acknowledgedAt").isNotEmpty());

        // ACKNOWLEDGED -> RESOLVED
        mockMvc.perform(patch("/api/alerts/{id}/resolve", target.getId()))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.status").value("RESOLVED"))
                .andExpect(jsonPath("$.resolvedAt").isNotEmpty());

        // Re-acknowledging a RESOLVED alert returns 400 ProblemDetail
        mockMvc.perform(patch("/api/alerts/{id}/acknowledge", target.getId()))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.status").value(400));

        // Unknown alert returns 404 ProblemDetail
        mockMvc.perform(get("/api/alerts/999999"))
                .andExpect(status().isNotFound())
                .andExpect(jsonPath("$.title").value("Alert Not Found"));
    }

    @Test
    void criticalReadingCreatesAlertAndRecoveryAutoResolvesIt() throws Exception {
        Long st01Id = stationRepository.findByStationCode("ST-01").orElseThrow().getId();

        // ST-01 critical threshold is 22.0 m; logging 24.0 m must raise an OPEN CRITICAL_THRESHOLD alert
        mockMvc.perform(post("/api/stations/{id}/readings", st01Id)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"waterLevelMeters\":24.0,\"recordedAt\":\"2026-11-25T06:00:00Z\",\"source\":\"ALERT_TEST\"}"))
                .andExpect(status().isCreated());

        AnomalyAlert raised = alertRepository
                .findFirstByStationIdAndAnomalyTypeAndStatusInOrderByDetectedAtDesc(
                        st01Id, AnomalyType.CRITICAL_THRESHOLD, EnumSet.of(AlertStatus.OPEN))
                .orElseThrow();
        assertThat(raised.getMetricValue()).isEqualTo(24.0);

        // Subsequent normal reading (10.5 m < warning 16.0 m) must auto-resolve the CRITICAL_THRESHOLD alert
        mockMvc.perform(post("/api/stations/{id}/readings", st01Id)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"waterLevelMeters\":10.5,\"recordedAt\":\"2026-11-26T06:00:00Z\",\"source\":\"RECOVERY_TEST\"}"))
                .andExpect(status().isCreated());

        AnomalyAlert refreshed = alertRepository.findById(raised.getId()).orElseThrow();
        assertThat(refreshed.getStatus()).isEqualTo(AlertStatus.RESOLVED);
        assertThat(refreshed.getResolvedAt()).isNotNull();
    }

    @Test
    void virtualThreadSimulatorEmitsReadingsAndSupportsStartSpeedStop() throws Exception {
        long readingsBefore = readingRepository.count();

        mockMvc.perform(patch("/api/simulator/speed")
                        .param("intervalMs", "1500")
                        .param("batchSize", "4")
                        .param("spikeProbability", "0.25")
                        .param("dropProbability", "0.0"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.intervalMs").value(1500))
                .andExpect(jsonPath("$.batchSize").value(4));

        mockMvc.perform(post("/api/simulator/tick"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.emittedReadings", greaterThan(0)));

        assertThat(readingRepository.count()).isGreaterThan(readingsBefore);

        mockMvc.perform(post("/api/simulator/start").param("intervalMs", "2000"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.running").value(true));

        mockMvc.perform(post("/api/simulator/stop"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.running").value(false));
    }
}
