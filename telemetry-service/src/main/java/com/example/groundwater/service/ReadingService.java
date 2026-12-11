package com.example.groundwater.service;

import com.example.groundwater.dto.BulkImportResultDto;
import com.example.groundwater.dto.CreateReadingRequest;
import com.example.groundwater.dto.ImportRowError;
import com.example.groundwater.dto.ReadingDto;
import com.example.groundwater.dto.ReadingEventDto;
import com.example.groundwater.exception.DuplicateReadingException;
import com.example.groundwater.exception.InvalidTelemetryRequestException;
import com.example.groundwater.exception.StationNotFoundException;
import com.example.groundwater.model.MonitoringStation;
import com.example.groundwater.model.WaterLevelReading;
import com.example.groundwater.repository.ReadingRepository;
import com.example.groundwater.repository.StationRepository;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.transaction.support.TransactionTemplate;

import java.io.BufferedReader;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.time.Instant;
import java.time.format.DateTimeParseException;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.function.Function;
import java.util.stream.Collectors;

@Service
public class ReadingService {

    private static final Logger log = LoggerFactory.getLogger(ReadingService.class);

    /** Small allowance for clock skew between the field device and the server. */
    private static final Duration FUTURE_TOLERANCE = Duration.ofMinutes(5);
    private static final int MAX_IMPORT_ROWS = 10_000;

    private final StationRepository stationRepository;
    private final ReadingRepository readingRepository;
    private final AlertService alertService;
    private final TelemetryEventPublisher eventPublisher;
    private final TransactionTemplate atomicTx;
    private final TransactionTemplate rowSavepointTx;

    public ReadingService(
            StationRepository stationRepository,
            ReadingRepository readingRepository,
            AlertService alertService,
            TelemetryEventPublisher eventPublisher,
            PlatformTransactionManager transactionManager
    ) {
        this.stationRepository = stationRepository;
        this.readingRepository = readingRepository;
        this.alertService = alertService;
        this.eventPublisher = eventPublisher;
        this.atomicTx = new TransactionTemplate(transactionManager);
        this.rowSavepointTx = new TransactionTemplate(transactionManager);
        this.rowSavepointTx.setPropagationBehavior(TransactionDefinition.PROPAGATION_REQUIRES_NEW);
    }

    @Transactional
    public ReadingDto addReading(Long stationId, CreateReadingRequest request) {
        Double level = request == null ? null : request.waterLevelMeters();
        if (level == null || !Double.isFinite(level) || level < 0) {
            log.warn("reading rejected for station {}: waterLevelMeters={} is not a finite non-negative number",
                    stationId, level);
            throw new InvalidTelemetryRequestException("waterLevelMeters must be a finite, non-negative number.");
        }

        MonitoringStation station = stationRepository.findById(stationId)
                .orElseThrow(() -> {
                    log.warn("reading rejected: station id {} does not exist", stationId);
                    return new StationNotFoundException(stationId);
                });

        // Depth to water is measured from ground level, so it cannot be deeper than the well itself.
        if (level > station.getWellDepthMeters()) {
            log.warn("reading rejected for {}: {} m is deeper than the {} m well",
                    station.getStationCode(), level, station.getWellDepthMeters());
            throw new InvalidTelemetryRequestException(String.format(Locale.US,
                    "waterLevelMeters (%.2f) cannot exceed the well depth (%.2f m) of %s.",
                    level, station.getWellDepthMeters(), station.getStationCode()));
        }

        Instant now = Instant.now();
        Instant recordedAt = request.recordedAt() != null ? request.recordedAt() : now;
        if (recordedAt.isAfter(now.plus(FUTURE_TOLERANCE))) {
            log.warn("reading rejected for {}: recordedAt {} is in the future (server time {})",
                    station.getStationCode(), recordedAt, now);
            throw new InvalidTelemetryRequestException("recordedAt cannot be in the future.");
        }

        if (readingRepository.existsByStationIdAndRecordedAt(station.getId(), recordedAt)) {
            throw new DuplicateReadingException(station.getStationCode(), recordedAt);
        }

        String source = (request.source() != null && !request.source().isBlank())
                ? request.source().trim()
                : "MANUAL";

        try {
            WaterLevelReading saved = readingRepository.saveAndFlush(
                    new WaterLevelReading(station, level, recordedAt, source)
            );
            log.info("reading saved: {} level {} m, source {}, recorded {}",
                    station.getStationCode(), level, source, recordedAt);

            // Push live reading event + reconcile persisted anomaly alerts (all published after commit)
            eventPublisher.publishReading(ReadingEventDto.from(saved));
            alertService.syncAlertsForStation(station, recordedAt);

            return ReadingDto.from(saved);
        } catch (DataIntegrityViolationException ex) {
            throw new DuplicateReadingException(station.getStationCode(), recordedAt);
        }
    }

    /**
     * Bulk CSV ingestion supporting dryRun, atomic all-or-nothing rollback vs. per-row partial commit,
     * duplicate skipping on (station_id, recorded_at), and structured per-row error reporting.
     */
    public BulkImportResultDto importCsv(InputStream csvStream, boolean dryRun, boolean atomic, boolean skipDuplicates) {
        if (csvStream == null) {
            throw new InvalidTelemetryRequestException("CSV payload is required.");
        }

        List<RawCsvRow> rawRows = readCsvLines(csvStream);
        if (rawRows.isEmpty()) {
            throw new InvalidTelemetryRequestException("CSV contains no data rows.");
        }
        if (rawRows.size() > MAX_IMPORT_ROWS) {
            throw new InvalidTelemetryRequestException(
                    "CSV exceeds maximum allowed batch size of " + MAX_IMPORT_ROWS + " rows.");
        }

        if (dryRun) {
            return evaluateBatch(rawRows, true, atomic, skipDuplicates, false);
        }
        if (atomic) {
            return atomicTx.execute(status -> {
                BulkImportResultDto result = evaluateBatch(rawRows, false, true, skipDuplicates, true);
                if (result.errorCount() > 0) {
                    status.setRollbackOnly();
                    log.warn("Atomic CSV import rolled back: {} rows, {} errors", result.totalRows(), result.errorCount());
                    return new BulkImportResultDto(
                            false, true, true,
                            result.totalRows(), 0, result.skippedDuplicates(), result.errorCount(), result.errors()
                    );
                }
                log.info("Atomic CSV import committed: inserted={}, skippedDuplicates={}",
                        result.insertedCount(), result.skippedDuplicates());
                return result;
            });
        }
        return importPartial(rawRows, skipDuplicates);
    }

    private BulkImportResultDto evaluateBatch(
            List<RawCsvRow> rawRows,
            boolean dryRun,
            boolean atomic,
            boolean skipDuplicates,
            boolean persist
    ) {
        Map<String, MonitoringStation> stationsByCode = loadStationsByUpperCode();
        Set<ReadingKey> existingKeys = loadExistingReadingKeys();
        Instant now = Instant.now();

        List<WaterLevelReading> validToSave = new ArrayList<>();
        List<ImportRowError> errors = new ArrayList<>();
        int skippedDuplicates = 0;

        for (RawCsvRow raw : rawRows) {
            ParsedRow parsed = parseAndValidateRow(raw, stationsByCode, now);
            if (parsed.error() != null) {
                errors.add(parsed.error());
                continue;
            }
            ReadingKey key = new ReadingKey(parsed.station().getId(), parsed.recordedAt());
            if (!existingKeys.add(key)) {
                if (skipDuplicates) {
                    skippedDuplicates++;
                } else {
                    errors.add(new ImportRowError(raw.rowNumber(), raw.line(),
                            "Duplicate reading for " + parsed.station().getStationCode() + " at " + parsed.recordedAt()));
                }
                continue;
            }
            validToSave.add(new WaterLevelReading(
                    parsed.station(), parsed.level(), parsed.recordedAt(), parsed.source()));
        }

        int inserted = 0;
        if (persist && errors.isEmpty() && !validToSave.isEmpty()) {
            List<WaterLevelReading> savedRows = readingRepository.saveAllAndFlush(validToSave);
            inserted = savedRows.size();
            publishAndSyncImported(savedRows);
        } else if (dryRun) {
            inserted = validToSave.size();
        }

        return new BulkImportResultDto(
                dryRun, atomic, false,
                rawRows.size(), inserted, skippedDuplicates, errors.size(), errors
        );
    }

    private BulkImportResultDto importPartial(List<RawCsvRow> rawRows, boolean skipDuplicates) {
        Map<String, MonitoringStation> stationsByCode = loadStationsByUpperCode();
        Set<ReadingKey> seenKeys = loadExistingReadingKeys();
        Instant now = Instant.now();

        List<ImportRowError> errors = new ArrayList<>();
        Map<Long, MonitoringStation> affectedStations = new HashMap<>();
        Map<Long, Instant> latestTimestampByStation = new HashMap<>();
        int inserted = 0;
        int skippedDuplicates = 0;

        for (RawCsvRow raw : rawRows) {
            ParsedRow parsed = parseAndValidateRow(raw, stationsByCode, now);
            if (parsed.error() != null) {
                errors.add(parsed.error());
                continue;
            }
            ReadingKey key = new ReadingKey(parsed.station().getId(), parsed.recordedAt());
            if (!seenKeys.add(key)) {
                if (skipDuplicates) {
                    skippedDuplicates++;
                } else {
                    errors.add(new ImportRowError(raw.rowNumber(), raw.line(),
                            "Duplicate reading for " + parsed.station().getStationCode() + " at " + parsed.recordedAt()));
                }
                continue;
            }

            try {
                WaterLevelReading saved = rowSavepointTx.execute(status ->
                        readingRepository.saveAndFlush(new WaterLevelReading(
                                parsed.station(), parsed.level(), parsed.recordedAt(), parsed.source()))
                );
                if (saved != null) {
                    eventPublisher.publishReading(ReadingEventDto.from(saved));
                    affectedStations.put(parsed.station().getId(), parsed.station());
                    latestTimestampByStation.merge(
                            parsed.station().getId(),
                            parsed.recordedAt(),
                            (a, b) -> a.isAfter(b) ? a : b
                    );
                }
                inserted++;
            } catch (DataIntegrityViolationException ex) {
                if (skipDuplicates) {
                    skippedDuplicates++;
                } else {
                    errors.add(new ImportRowError(raw.rowNumber(), raw.line(),
                            "Duplicate reading for " + parsed.station().getStationCode() + " at " + parsed.recordedAt()));
                }
            }
        }

        for (Map.Entry<Long, MonitoringStation> entry : affectedStations.entrySet()) {
            alertService.syncAlertsForStation(entry.getValue(), latestTimestampByStation.get(entry.getKey()));
        }

        log.info("Partial CSV import finished: total={}, inserted={}, skippedDuplicates={}, errors={}",
                rawRows.size(), inserted, skippedDuplicates, errors.size());
        return new BulkImportResultDto(
                false, false, false,
                rawRows.size(), inserted, skippedDuplicates, errors.size(), errors
        );
    }

    private void publishAndSyncImported(List<WaterLevelReading> savedRows) {
        Map<Long, MonitoringStation> affected = new HashMap<>();
        Map<Long, Instant> latestByStation = new HashMap<>();
        for (WaterLevelReading r : savedRows) {
            eventPublisher.publishReading(ReadingEventDto.from(r));
            Long stId = r.getStation().getId();
            affected.put(stId, r.getStation());
            latestByStation.merge(stId, r.getRecordedAt(), (a, b) -> a.isAfter(b) ? a : b);
        }
        for (Map.Entry<Long, MonitoringStation> entry : affected.entrySet()) {
            alertService.syncAlertsForStation(entry.getValue(), latestByStation.get(entry.getKey()));
        }
    }

    private List<RawCsvRow> readCsvLines(InputStream csvStream) {
        List<RawCsvRow> rows = new ArrayList<>();
        try (BufferedReader reader = new BufferedReader(new InputStreamReader(csvStream, StandardCharsets.UTF_8))) {
            String line;
            int lineNum = 0;
            while ((line = reader.readLine()) != null) {
                lineNum++;
                if (line.isBlank()) continue;
                String cleaned = lineNum == 1 && line.startsWith("\uFEFF") ? line.substring(1) : line;
                if (rows.isEmpty() && isHeaderRow(cleaned)) {
                    continue;
                }
                rows.add(new RawCsvRow(lineNum, cleaned));
            }
        } catch (IOException ex) {
            throw new InvalidTelemetryRequestException("Failed to read CSV payload: " + ex.getMessage());
        }
        return rows;
    }

    private static boolean isHeaderRow(String line) {
        String lower = line.trim().toLowerCase(Locale.ROOT);
        return lower.startsWith("stationcode,") || lower.startsWith("station_code,");
    }

    private ParsedRow parseAndValidateRow(
            RawCsvRow raw,
            Map<String, MonitoringStation> stationsByCode,
            Instant now
    ) {
        String[] cols = raw.line().split(",", -1);
        if (cols.length < 3 || cols.length > 4) {
            return ParsedRow.error(raw, "Expected 3 or 4 comma-separated columns: stationCode,waterLevelMeters,recordedAt[,source].");
        }

        String code = cols[0].trim();
        if (code.isEmpty()) {
            return ParsedRow.error(raw, "stationCode is required.");
        }
        MonitoringStation station = stationsByCode.get(code.toUpperCase(Locale.ROOT));
        if (station == null) {
            return ParsedRow.error(raw, "Unknown stationCode '" + code + "'.");
        }

        double level;
        try {
            level = Double.parseDouble(cols[1].trim());
        } catch (NumberFormatException ex) {
            return ParsedRow.error(raw, "Invalid waterLevelMeters value '" + cols[1].trim() + "'.");
        }
        if (!Double.isFinite(level) || level < 0.0) {
            return ParsedRow.error(raw, "waterLevelMeters must be a finite, non-negative number.");
        }
        if (level > station.getWellDepthMeters()) {
            return ParsedRow.error(raw, String.format(Locale.US,
                    "waterLevelMeters (%.2f) exceeds well depth (%.2f m) of %s.",
                    level, station.getWellDepthMeters(), station.getStationCode()));
        }

        Instant recordedAt;
        try {
            recordedAt = Instant.parse(cols[2].trim());
        } catch (DateTimeParseException ex) {
            return ParsedRow.error(raw, "Invalid ISO-8601 recordedAt timestamp '" + cols[2].trim() + "'.");
        }
        if (recordedAt.isAfter(now.plus(FUTURE_TOLERANCE))) {
            return ParsedRow.error(raw, "recordedAt cannot be in the future.");
        }

        String source = (cols.length == 4 && !cols[3].trim().isEmpty()) ? cols[3].trim() : "CSV_IMPORT";
        return new ParsedRow(station, level, recordedAt, source, null);
    }

    private Map<String, MonitoringStation> loadStationsByUpperCode() {
        return stationRepository.findAll().stream()
                .collect(Collectors.toMap(s -> s.getStationCode().toUpperCase(Locale.ROOT), Function.identity()));
    }

    private Set<ReadingKey> loadExistingReadingKeys() {
        Set<ReadingKey> keys = new HashSet<>();
        for (Object[] row : readingRepository.findAllStationAndTimestampKeys()) {
            keys.add(new ReadingKey((Long) row[0], (Instant) row[1]));
        }
        return keys;
    }

    @Transactional(readOnly = true)
    public List<ReadingDto> getRecentReadings() {
        log.debug("loading the 20 most recent readings");
        return readingRepository.findTop20ByOrderByRecordedAtDesc().stream()
                .map(ReadingDto::from)
                .toList();
    }

    private record RawCsvRow(int rowNumber, String line) {}
    private record ReadingKey(Long stationId, Instant recordedAt) {}
    private record ParsedRow(MonitoringStation station, double level, Instant recordedAt, String source, ImportRowError error) {
        static ParsedRow error(RawCsvRow raw, String reason) {
            return new ParsedRow(null, 0.0, null, null, new ImportRowError(raw.rowNumber(), raw.line(), reason));
        }
    }
}
