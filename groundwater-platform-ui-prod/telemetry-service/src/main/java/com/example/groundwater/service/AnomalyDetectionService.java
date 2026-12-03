package com.example.groundwater.service;

import com.example.groundwater.config.AnomalyProperties;
import com.example.groundwater.dto.AnomalyDto;
import com.example.groundwater.dto.AnomalySeverity;
import com.example.groundwater.dto.AnomalyType;
import com.example.groundwater.exception.InvalidTelemetryRequestException;
import com.example.groundwater.exception.StationNotFoundException;
import com.example.groundwater.model.MonitoringStation;
import com.example.groundwater.model.WaterLevelReading;
import com.example.groundwater.repository.ReadingRepository;
import com.example.groundwater.repository.StationRepository;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;

@Service
public class AnomalyDetectionService {

    private static final Logger log = LoggerFactory.getLogger(AnomalyDetectionService.class);

    private final StationRepository stationRepository;
    private final ReadingRepository readingRepository;
    private final AnomalyProperties props;

    public AnomalyDetectionService(
            StationRepository stationRepository,
            ReadingRepository readingRepository,
            AnomalyProperties props
    ) {
        this.stationRepository = stationRepository;
        this.readingRepository = readingRepository;
        this.props = props;
    }

    @Transactional(readOnly = true)
    public List<AnomalyDto> detectAll(
            String basin,
            AnomalyType typeFilter,
            AnomalySeverity severityFilter,
            Instant asOf,
            Integer windowDaysOverride
    ) {
        int windowDays = resolveWindowDays(windowDaysOverride);
        List<MonitoringStation> stations = (basin != null && !basin.isBlank())
                ? stationRepository.findByBasinIgnoreCase(basin.trim())
                : stationRepository.findAll();

        List<WaterLevelReading> allReadings = readingRepository.findAllOrderedForAnalysis();
        Instant referenceTime = resolveReferenceTime(asOf, allReadings);

        Map<Long, List<WaterLevelReading>> readingsByStation = new LinkedHashMap<>();
        for (WaterLevelReading reading : allReadings) {
            readingsByStation.computeIfAbsent(reading.getStation().getId(), k -> new ArrayList<>()).add(reading);
        }

        List<AnomalyDto> anomalies = new ArrayList<>();
        for (MonitoringStation station : stations) {
            List<WaterLevelReading> history = readingsByStation.getOrDefault(station.getId(), List.of());
            anomalies.addAll(evaluateStation(station, history, referenceTime, windowDays));
        }

        List<AnomalyDto> filtered = anomalies.stream()
                .filter(a -> typeFilter == null || a.type() == typeFilter)
                .filter(a -> severityFilter == null || a.severity() == severityFilter)
                .sorted(Comparator
                        .comparingInt((AnomalyDto a) -> a.severity() == AnomalySeverity.CRITICAL ? 0 : 1)
                        .thenComparing(AnomalyDto::detectedAt, Comparator.reverseOrder())
                        .thenComparing(AnomalyDto::stationCode))
                .toList();

        log.debug("Anomaly scan completed: stations={}, referenceTime={}, windowDays={}, anomalies={}",
                stations.size(), referenceTime, windowDays, filtered.size());
        return filtered;
    }

    @Transactional(readOnly = true)
    public List<AnomalyDto> detectForStation(Long stationId, Instant asOf, Integer windowDaysOverride) {
        int windowDays = resolveWindowDays(windowDaysOverride);
        MonitoringStation station = stationRepository.findById(stationId)
                .orElseThrow(() -> new StationNotFoundException(stationId));

        List<WaterLevelReading> history = readingRepository.findByStationIdOrderByRecordedAtAsc(stationId);
        Instant referenceTime = asOf != null
                ? asOf
                : (props.isUseWallClock()
                        ? Instant.now()
                        : readingRepository.findMaxRecordedAt().orElseGet(Instant::now));

        return evaluateStation(station, history, referenceTime, windowDays).stream()
                .sorted(Comparator
                        .comparingInt((AnomalyDto a) -> a.severity() == AnomalySeverity.CRITICAL ? 0 : 1)
                        .thenComparing(AnomalyDto::detectedAt, Comparator.reverseOrder()))
                .toList();
    }

    /** Pure evaluation routine reusable by both REST queries and Phase 3 live alert persistence. */
    public List<AnomalyDto> evaluateStation(
            MonitoringStation station,
            List<WaterLevelReading> chronologicalReadings,
            Instant referenceTime,
            int windowDays
    ) {
        List<AnomalyDto> found = new ArrayList<>();
        List<WaterLevelReading> upToRef = chronologicalReadings.stream()
                .filter(r -> !r.getRecordedAt().isAfter(referenceTime))
                .toList();

        if (upToRef.isEmpty()) {
            found.add(new AnomalyDto(
                    station.getId(), station.getStationCode(), station.getName(), station.getBasin(),
                    AnomalyType.STALE_SENSOR, AnomalySeverity.CRITICAL,
                    "No water-level readings recorded for " + station.getStationCode() + ".",
                    null, (double) props.getStaleHours(), referenceTime
            ));
            return found;
        }

        WaterLevelReading latest = upToRef.getLast();

        // 1 & 2. Threshold breach on latest reading (CRITICAL takes precedence over WARNING)
        if (latest.getWaterLevelMeters() >= station.getCriticalThresholdMeters()) {
            found.add(new AnomalyDto(
                    station.getId(), station.getStationCode(), station.getName(), station.getBasin(),
                    AnomalyType.CRITICAL_THRESHOLD, AnomalySeverity.CRITICAL,
                    String.format(Locale.US, "Water depth %.2f m breached critical threshold (%.2f m).",
                            latest.getWaterLevelMeters(), station.getCriticalThresholdMeters()),
                    round2(latest.getWaterLevelMeters()), round2(station.getCriticalThresholdMeters()),
                    latest.getRecordedAt()
            ));
        } else if (latest.getWaterLevelMeters() >= station.getWarningThresholdMeters()) {
            found.add(new AnomalyDto(
                    station.getId(), station.getStationCode(), station.getName(), station.getBasin(),
                    AnomalyType.WARNING_THRESHOLD, AnomalySeverity.WARNING,
                    String.format(Locale.US, "Water depth %.2f m reached warning threshold (%.2f m).",
                            latest.getWaterLevelMeters(), station.getWarningThresholdMeters()),
                    round2(latest.getWaterLevelMeters()), round2(station.getWarningThresholdMeters()),
                    latest.getRecordedAt()
            ));
        }

        // 3. Stale sensor check against referenceTime
        double hoursSinceLatest = Duration.between(latest.getRecordedAt(), referenceTime).toMinutes() / 60.0;
        if (hoursSinceLatest >= props.getStaleHours()) {
            AnomalySeverity severity = hoursSinceLatest >= props.getStaleHours() * 2.0
                    ? AnomalySeverity.CRITICAL : AnomalySeverity.WARNING;
            found.add(new AnomalyDto(
                    station.getId(), station.getStationCode(), station.getName(), station.getBasin(),
                    AnomalyType.STALE_SENSOR, severity,
                    String.format(Locale.US, "No telemetry received for %.1f hours (limit %d h).",
                            hoursSinceLatest, props.getStaleHours()),
                    round2(hoursSinceLatest), (double) props.getStaleHours(), referenceTime
            ));
        }

        // Rolling lookback window for rate-of-change and telemetry-gap detection
        Instant windowStart = referenceTime.minus(Duration.ofDays(windowDays));
        List<WaterLevelReading> inWindow = upToRef.stream()
                .filter(r -> !r.getRecordedAt().isBefore(windowStart))
                .toList();

        // 4. Sudden drop (depth increased sharply between two consecutive readings)
        double worstDrop = 0.0;
        WaterLevelReading worstDropReading = null;
        for (int i = 1; i < inWindow.size(); i++) {
            double delta = inWindow.get(i).getWaterLevelMeters() - inWindow.get(i - 1).getWaterLevelMeters();
            if (delta > worstDrop) {
                worstDrop = delta;
                worstDropReading = inWindow.get(i);
            }
        }
        if (worstDropReading != null && worstDrop >= props.getSuddenDropMeters()) {
            AnomalySeverity severity = worstDrop >= props.getSuddenDropMeters() * 2.0
                    ? AnomalySeverity.CRITICAL : AnomalySeverity.WARNING;
            found.add(new AnomalyDto(
                    station.getId(), station.getStationCode(), station.getName(), station.getBasin(),
                    AnomalyType.SUDDEN_DROP, severity,
                    String.format(Locale.US, "Sudden water-table drop of %.2f m between consecutive readings (threshold %.2f m).",
                            worstDrop, props.getSuddenDropMeters()),
                    round2(worstDrop), round2(props.getSuddenDropMeters()), worstDropReading.getRecordedAt()
            ));
        }

        // 5. Telemetry gap inside the rolling window
        double maxGapHours = 0.0;
        WaterLevelReading gapEndReading = null;
        for (int i = 1; i < inWindow.size(); i++) {
            double gapH = Duration.between(inWindow.get(i - 1).getRecordedAt(), inWindow.get(i).getRecordedAt())
                    .toMinutes() / 60.0;
            if (gapH > maxGapHours) {
                maxGapHours = gapH;
                gapEndReading = inWindow.get(i);
            }
        }
        if (gapEndReading != null && maxGapHours > props.getTelemetryGapHours()) {
            found.add(new AnomalyDto(
                    station.getId(), station.getStationCode(), station.getName(), station.getBasin(),
                    AnomalyType.TELEMETRY_GAP, AnomalySeverity.WARNING,
                    String.format(Locale.US, "Telemetry gap of %.1f hours detected in reading history (limit %d h).",
                            maxGapHours, props.getTelemetryGapHours()),
                    round2(maxGapHours), (double) props.getTelemetryGapHours(), gapEndReading.getRecordedAt()
            ));
        }

        return found;
    }

    private Instant resolveReferenceTime(Instant asOf, List<WaterLevelReading> allReadings) {
        if (asOf != null) return asOf;
        if (props.isUseWallClock() || allReadings.isEmpty()) return Instant.now();
        return allReadings.stream()
                .map(WaterLevelReading::getRecordedAt)
                .max(Comparator.naturalOrder())
                .orElseGet(Instant::now);
    }

    private int resolveWindowDays(Integer override) {
        int days = override != null ? override : props.getWindowDays();
        if (days < 1 || days > 365) {
            throw new InvalidTelemetryRequestException("windowDays must be between 1 and 365.");
        }
        return days;
    }

    private static double round2(double v) {
        return Math.round(v * 100.0) / 100.0;
    }
}
