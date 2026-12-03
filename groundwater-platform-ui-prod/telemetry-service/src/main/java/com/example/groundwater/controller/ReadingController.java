package com.example.groundwater.controller;

import com.example.groundwater.dto.BulkImportResultDto;
import com.example.groundwater.dto.ReadingDto;
import com.example.groundwater.exception.InvalidTelemetryRequestException;
import com.example.groundwater.service.ReadingService;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.multipart.MultipartFile;

import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.List;

@RestController
@RequestMapping("/api/readings")
public class ReadingController {

    private final ReadingService readingService;

    public ReadingController(ReadingService readingService) {
        this.readingService = readingService;
    }

    @GetMapping("/recent")
    public List<ReadingDto> getRecentReadings() {
        return readingService.getRecentReadings();
    }

    @PostMapping(value = "/import", consumes = MediaType.MULTIPART_FORM_DATA_VALUE)
    public ResponseEntity<BulkImportResultDto> importCsvFile(
            @RequestParam("file") MultipartFile file,
            @RequestParam(defaultValue = "false") boolean dryRun,
            @RequestParam(defaultValue = "true") boolean atomic,
            @RequestParam(defaultValue = "true") boolean skipDuplicates
    ) throws IOException {
        if (file == null || file.isEmpty()) {
            throw new InvalidTelemetryRequestException("Uploaded CSV file is empty.");
        }
        BulkImportResultDto result = readingService.importCsv(file.getInputStream(), dryRun, atomic, skipDuplicates);
        return ResponseEntity.status(result.rolledBack() ? 422 : 200).body(result);
    }

    @PostMapping(value = "/import", consumes = {"text/csv", MediaType.TEXT_PLAIN_VALUE})
    public ResponseEntity<BulkImportResultDto> importCsvRaw(
            @RequestBody(required = false) String csvBody,
            @RequestParam(defaultValue = "false") boolean dryRun,
            @RequestParam(defaultValue = "true") boolean atomic,
            @RequestParam(defaultValue = "true") boolean skipDuplicates
    ) {
        if (csvBody == null || csvBody.isBlank()) {
            throw new InvalidTelemetryRequestException("CSV request body is empty.");
        }
        ByteArrayInputStream stream = new ByteArrayInputStream(csvBody.getBytes(StandardCharsets.UTF_8));
        BulkImportResultDto result = readingService.importCsv(stream, dryRun, atomic, skipDuplicates);
        return ResponseEntity.status(result.rolledBack() ? 422 : 200).body(result);
    }
}
