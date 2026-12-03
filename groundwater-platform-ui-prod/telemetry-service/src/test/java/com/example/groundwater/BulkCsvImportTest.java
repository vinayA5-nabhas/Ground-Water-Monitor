package com.example.groundwater;

import com.example.groundwater.repository.ReadingRepository;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.mock.web.MockMultipartFile;
import org.springframework.test.web.servlet.MockMvc;

import java.nio.charset.StandardCharsets;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.multipart;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

@SpringBootTest
@AutoConfigureMockMvc
class BulkCsvImportTest {

    @Autowired
    private MockMvc mockMvc;

    @Autowired
    private ReadingRepository readingRepository;

    @Test
    void dryRunValidatesAndSkipsDuplicatesWithoutPersisting() throws Exception {
        long before = readingRepository.count();
        String csv = """
                stationCode,waterLevelMeters,recordedAt,source
                ST-01,9.6,2026-11-09T06:00:00Z,SEED
                ST-01,11.2,2026-11-20T06:00:00Z,CSV_TEST
                """;

        mockMvc.perform(post("/api/readings/import")
                        .contentType("text/csv")
                        .param("dryRun", "true")
                        .content(csv))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.dryRun").value(true))
                .andExpect(jsonPath("$.insertedCount").value(1))
                .andExpect(jsonPath("$.skippedDuplicates").value(1))
                .andExpect(jsonPath("$.errorCount").value(0));

        assertThat(readingRepository.count()).isEqualTo(before);
    }

    @Test
    void atomicImportRollsBackEntireBatchOnRowError() throws Exception {
        long before = readingRepository.count();
        String csv = """
                stationCode,waterLevelMeters,recordedAt,source
                ST-01,11.3,2026-11-21T06:00:00Z,ATOMIC_OK
                ST-01,999.0,2026-11-22T06:00:00Z,TOO_DEEP
                UNKNOWN,10.0,2026-11-22T06:00:00Z,BAD_STATION
                """;

        mockMvc.perform(post("/api/readings/import")
                        .contentType("text/csv")
                        .param("atomic", "true")
                        .content(csv))
                .andExpect(status().isUnprocessableEntity())
                .andExpect(jsonPath("$.atomic").value(true))
                .andExpect(jsonPath("$.rolledBack").value(true))
                .andExpect(jsonPath("$.insertedCount").value(0))
                .andExpect(jsonPath("$.errorCount").value(2));

        assertThat(readingRepository.count()).isEqualTo(before);
    }

    @Test
    void partialImportCommitsValidRowsAndReportsErrors() throws Exception {
        long before = readingRepository.count();
        String csv = """
                stationCode,waterLevelMeters,recordedAt,source
                ST-02,12.1,2026-11-23T06:00:00Z,PARTIAL_OK
                ST-02,-5.0,2026-11-24T06:00:00Z,NEGATIVE_ERR
                ST-02,10.7,2026-11-09T06:00:00Z,DUP_ROW
                """;

        MockMultipartFile file = new MockMultipartFile(
                "file", "readings.csv", "text/csv", csv.getBytes(StandardCharsets.UTF_8));

        mockMvc.perform(multipart("/api/readings/import")
                        .file(file)
                        .param("atomic", "false")
                        .param("skipDuplicates", "true"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.atomic").value(false))
                .andExpect(jsonPath("$.rolledBack").value(false))
                .andExpect(jsonPath("$.insertedCount").value(1))
                .andExpect(jsonPath("$.skippedDuplicates").value(1))
                .andExpect(jsonPath("$.errorCount").value(1));

        assertThat(readingRepository.count()).isEqualTo(before + 1);
    }
}
