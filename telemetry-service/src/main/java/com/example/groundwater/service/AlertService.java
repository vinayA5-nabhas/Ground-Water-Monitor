package com.example.groundwater.service;

import com.example.groundwater.config.AnomalyProperties;
import com.example.groundwater.dto.AnomalyAlertDto;
import com.example.groundwater.dto.AnomalyDto;
import com.example.groundwater.dto.AnomalySeverity;
import com.example.groundwater.dto.AnomalyType;
import com.example.groundwater.exception.AlertNotFoundException;
import com.example.groundwater.exception.InvalidTelemetryRequestException;
import com.example.groundwater.model.AlertStatus;
import com.example.groundwater.model.AnomalyAlert;
import com.example.groundwater.model.MonitoringStation;
import com.example.groundwater.model.WaterLevelReading;
import com.example.groundwater.repository.AnomalyAlertRepository;
import com.example.groundwater.repository.ReadingRepository;
import com.example.groundwater.repository.StationRepository;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.time.Instant;
import java.util.ArrayList;
import java.util.EnumSet;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;

@Service
public class AlertService {

    private static final Logger log = LoggerFactory.getLogger(AlertService.class);
    private static final Set<AlertStatus> ACTIVE_STATUSES = EnumSet.of(AlertStatus.OPEN, AlertStatus.ACKNOWLEDGED);
    private static final Set<AnomalyType> AUTO_RESOLVABLE_TYPES = EnumSet.of(
            AnomalyType.CRITICAL_THRESHOLD,
            AnomalyType.WARNING_THRESHOLD,
            AnomalyType.STALE_SENSOR
    );

    private final AnomalyAlertRepository alertRepository;
    private final StationRepository stationRepository;
    private final ReadingRepository readingRepository;
    private final AnomalyDetectionService anomalyDetectionService;
    private final AnomalyProperties anomalyProperties;
    private final TelemetryEventPublisher eventPublisher;

    public AlertService(
            AnomalyAlertRepository alertRepository,
            StationRepository stationRepository,
            ReadingRepository readingRepository,
            AnomalyDetectionService anomalyDetectionService,
            AnomalyProperties anomalyProperties,
            TelemetryEventPublisher eventPublisher
    ) {
        this.alertRepository = alertRepository;
        this.stationRepository = stationRepository;
        this.readingRepository = readingRepository;
        this.anomalyDetectionService = anomalyDetectionService;
        this.anomalyProperties = anomalyProperties;
        this.eventPublisher = eventPublisher;
    }

    @Transactional(readOnly = true)
    public List<AnomalyAlertDto> listAlerts(
            AlertStatus status,
            Long stationId,
            AnomalySeverity severity,
            String basin
    ) {
        String normBasin = (basin == null || basin.isBlank()) ? null : basin.trim();
        return alertRepository.findAllWithStationOrderByDetectedAtDesc().stream()
                .filter(a -> status == null || a.getStatus() == status)
                .filter(a -> stationId == null || a.getStation().getId().equals(stationId))
                .filter(a -> severity == null || a.getSeverity() == severity)
                .filter(a -> normBasin == null || a.getStation().getBasin().equalsIgnoreCase(normBasin))
                .map(AnomalyAlertDto::from)
                .toList();
    }

    @Transactional(readOnly = true)
    public AnomalyAlertDto getAlert(Long id) {
        AnomalyAlert alert = alertRepository.findByIdWithStation(id)
                .orElseThrow(() -> new AlertNotFoundException(id));
        return AnomalyAlertDto.from(alert);
    }

    @Transactional
    public AnomalyAlertDto acknowledgeAlert(Long id, String acknowledgedBy) {
        AnomalyAlert alert = alertRepository.findByIdWithStation(id)
                .orElseThrow(() -> new AlertNotFoundException(id));

        if (alert.getStatus() == AlertStatus.RESOLVED) {
            throw new InvalidTelemetryRequestException(
                    "Alert #" + id + " is already RESOLVED and cannot be acknowledged.");
        }

        String operator = (acknowledgedBy != null && !acknowledgedBy.isBlank())
                ? acknowledgedBy.trim()
                : "operator";
        if (operator.length() > 100) {
            operator = operator.substring(0, 100);
        }

        alert.acknowledge(operator, Instant.now());
        AnomalyAlert saved = alertRepository.saveAndFlush(alert);
        AnomalyAlertDto dto = AnomalyAlertDto.from(saved);
        eventPublisher.publishAlert(dto);
        log.info("Alert #{} ({} {}) acknowledged by {}", dto.id(), dto.stationCode(), dto.anomalyType(), operator);
        return dto;
    }

    @Transactional
    public AnomalyAlertDto resolveAlert(Long id) {
        AnomalyAlert alert = alertRepository.findByIdWithStation(id)
                .orElseThrow(() -> new AlertNotFoundException(id));

        if (alert.getStatus() == AlertStatus.RESOLVED) {
            return AnomalyAlertDto.from(alert);
        }

        alert.resolve(Instant.now());
        AnomalyAlert saved = alertRepository.saveAndFlush(alert);
        AnomalyAlertDto dto = AnomalyAlertDto.from(saved);
        eventPublisher.publishAlert(dto);
        log.info("Alert #{} ({} {}) marked RESOLVED", dto.id(), dto.stationCode(), dto.anomalyType());
        return dto;
    }

    /** Idempotent initial sync called after startup seeding so existing anomalies appear in /api/alerts immediately. */
    @Transactional
    public void syncAllStationAlertsIfEmpty() {
        if (alertRepository.count() > 0) {
            return;
        }
        List<AnomalyAlertDto> created = syncAllStationAlerts(false);
        log.info("Initial anomaly alert sync persisted {} active alerts", created.size());
    }

    @Transactional
    public List<AnomalyAlertDto> syncAllStationAlerts() {
        return syncAllStationAlerts(true);
    }

    private List<AnomalyAlertDto> syncAllStationAlerts(boolean broadcast) {
        List<MonitoringStation> stations = stationRepository.findAll();
        List<WaterLevelReading> allReadings = readingRepository.findAllOrderedForAnalysis();
        Instant referenceTime = anomalyProperties.isUseWallClock()
                ? Instant.now()
                : allReadings.stream()
                        .map(WaterLevelReading::getRecordedAt)
                        .max(Instant::compareTo)
                        .orElseGet(Instant::now);

        Map<Long, List<WaterLevelReading>> byStation = new HashMap<>();
        for (WaterLevelReading r : allReadings) {
            byStation.computeIfAbsent(r.getStation().getId(), k -> new ArrayList<>()).add(r);
        }

        List<AnomalyAlertDto> changed = new ArrayList<>();
        for (MonitoringStation station : stations) {
            List<WaterLevelReading> history = byStation.getOrDefault(station.getId(), List.of());
            changed.addAll(reconcileStation(station, history, referenceTime, broadcast));
        }
        return changed;
    }

    /** Evaluates one station right after a reading is persisted, creating/updating/resolving alerts and streaming changes. */
    @Transactional
    public List<AnomalyAlertDto> syncAlertsForStation(MonitoringStation station, Instant referenceTime) {
        List<WaterLevelReading> history = readingRepository.findByStationIdOrderByRecordedAtAsc(station.getId());
        Instant ref = referenceTime != null ? referenceTime : Instant.now();
        return reconcileStation(station, history, ref, true);
    }

    private List<AnomalyAlertDto> reconcileStation(
            MonitoringStation station,
            List<WaterLevelReading> history,
            Instant referenceTime,
            boolean broadcast
    ) {
        List<AnomalyDto> detected = anomalyDetectionService.evaluateStation(
                station, history, referenceTime, anomalyProperties.getWindowDays());

        List<AnomalyAlert> activeAlerts = alertRepository.findByStationIdAndStatusIn(station.getId(), ACTIVE_STATUSES);
        Map<AnomalyType, AnomalyAlert> activeByType = new HashMap<>();
        for (AnomalyAlert existing : activeAlerts) {
            activeByType.putIfAbsent(existing.getAnomalyType(), existing);
        }

        Set<AnomalyType> detectedTypes = EnumSet.noneOf(AnomalyType.class);
        List<AnomalyAlertDto> changed = new ArrayList<>();

        for (AnomalyDto anomaly : detected) {
            detectedTypes.add(anomaly.type());
            AnomalyAlert existing = activeByType.get(anomaly.type());
            if (existing == null) {
                AnomalyAlert created = alertRepository.saveAndFlush(new AnomalyAlert(
                        station,
                        anomaly.type(),
                        anomaly.severity(),
                        anomaly.message(),
                        anomaly.metricValue(),
                        anomaly.thresholdValue(),
                        anomaly.detectedAt()
                ));
                AnomalyAlertDto dto = AnomalyAlertDto.from(created);
                changed.add(dto);
                if (broadcast) {
                    eventPublisher.publishAlert(dto);
                }
            } else {
                boolean escalated = existing.getSeverity() != anomaly.severity();
                existing.updateObservation(
                        anomaly.severity(),
                        anomaly.message(),
                        anomaly.metricValue(),
                        anomaly.thresholdValue(),
                        anomaly.detectedAt()
                );
                AnomalyAlert saved = alertRepository.saveAndFlush(existing);
                if (escalated) {
                    AnomalyAlertDto dto = AnomalyAlertDto.from(saved);
                    changed.add(dto);
                    if (broadcast) {
                        eventPublisher.publishAlert(dto);
                    }
                }
            }
        }

        // Auto-resolve threshold or stale alerts once the latest telemetry recovers
        for (AnomalyAlert active : activeAlerts) {
            if (AUTO_RESOLVABLE_TYPES.contains(active.getAnomalyType())
                    && !detectedTypes.contains(active.getAnomalyType())) {
                active.resolve(Instant.now());
                AnomalyAlert resolved = alertRepository.saveAndFlush(active);
                AnomalyAlertDto dto = AnomalyAlertDto.from(resolved);
                changed.add(dto);
                if (broadcast) {
                    eventPublisher.publishAlert(dto);
                }
            }
        }

        return changed;
    }
}
