package com.example.groundwater.service;

import com.example.groundwater.dto.CreateReadingRequest;
import com.example.groundwater.dto.ReadingDto;
import com.example.groundwater.exception.StationNotFoundException;
import com.example.groundwater.model.MonitoringStation;
import com.example.groundwater.model.WaterLevelReading;
import com.example.groundwater.repository.ReadingRepository;
import com.example.groundwater.repository.StationRepository;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.server.ResponseStatusException;

import java.time.Duration;
import java.time.Instant;
import java.util.List;
import java.util.Locale;

@Service
public class ReadingService {

    private static final Logger log = LoggerFactory.getLogger(ReadingService.class);

    /** Small allowance for clock skew between the field device and the server. */
    private static final Duration FUTURE_TOLERANCE = Duration.ofMinutes(5);

    private final StationRepository stationRepository;
    private final ReadingRepository readingRepository;

    public ReadingService(StationRepository stationRepository, ReadingRepository readingRepository) {
        this.stationRepository = stationRepository;
        this.readingRepository = readingRepository;
    }

    @Transactional
    public ReadingDto addReading(Long stationId, CreateReadingRequest request) {
        Double level = request == null ? null : request.waterLevelMeters();
        if (level == null || !Double.isFinite(level) || level < 0) {
            log.warn("reading rejected for station {}: waterLevelMeters={} is not a finite non-negative number",
                    stationId, level);
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST,
                    "waterLevelMeters must be a finite, non-negative number.");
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
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, String.format(Locale.US,
                    "waterLevelMeters (%.2f) cannot exceed the well depth (%.2f m) of %s.",
                    level, station.getWellDepthMeters(), station.getStationCode()));
        }

        Instant now = Instant.now();
        Instant recordedAt = request.recordedAt() != null ? request.recordedAt() : now;
        if (recordedAt.isAfter(now.plus(FUTURE_TOLERANCE))) {
            log.warn("reading rejected for {}: recordedAt {} is in the future (server time {})",
                    station.getStationCode(), recordedAt, now);
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "recordedAt cannot be in the future.");
        }

        String source = (request.source() != null && !request.source().isBlank())
                ? request.source().trim()
                : "MANUAL";

        WaterLevelReading saved = readingRepository.save(
                new WaterLevelReading(station, level, recordedAt, source)
        );
        log.info("reading saved: {} level {} m, source {}, recorded {}",
                station.getStationCode(), level, source, recordedAt);
        return ReadingDto.from(saved);
    }

    @Transactional(readOnly = true)
    public List<ReadingDto> getRecentReadings() {
        log.debug("loading the 20 most recent readings");
        return readingRepository.findTop20ByOrderByRecordedAtDesc().stream()
                .map(ReadingDto::from)
                .toList();
    }
}
