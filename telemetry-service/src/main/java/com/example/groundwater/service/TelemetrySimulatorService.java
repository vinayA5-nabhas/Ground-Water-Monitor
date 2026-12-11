package com.example.groundwater.service;

import com.example.groundwater.dto.CreateReadingRequest;
import com.example.groundwater.dto.SimulatorConfigRequest;
import com.example.groundwater.dto.SimulatorStatusDto;
import com.example.groundwater.exception.DuplicateReadingException;
import com.example.groundwater.exception.InvalidTelemetryRequestException;
import com.example.groundwater.model.MonitoringStation;
import com.example.groundwater.model.WaterLevelReading;
import com.example.groundwater.repository.ReadingRepository;
import com.example.groundwater.repository.StationRepository;
import jakarta.annotation.PreDestroy;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Service;

import java.time.Instant;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.ThreadLocalRandom;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicLong;
import java.util.concurrent.atomic.AtomicReference;
import java.util.stream.Collectors;

/**
 * Toggleable live borewell telemetry simulator powered by Java 21 Virtual Threads.
 * Each tick fans out lightweight virtual tasks that emit realistic depth drift, occasional pressure spikes,
 * and simulated dropped sensors through the exact same ReadingService -> AlertService -> STOMP pipeline.
 */
@Service
public class TelemetrySimulatorService {

    private static final Logger log = LoggerFactory.getLogger(TelemetrySimulatorService.class);
    private static final long MIN_INTERVAL_MS = 500L;
    private static final long MAX_INTERVAL_MS = 60_000L;
    private static final int MIN_BATCH_SIZE = 1;
    private static final int MAX_BATCH_SIZE = 25;

    private final StationRepository stationRepository;
    private final ReadingRepository readingRepository;
    private final ReadingService readingService;

    private final ExecutorService virtualExecutor = Executors.newVirtualThreadPerTaskExecutor();
    private final AtomicBoolean running = new AtomicBoolean(false);
    private final AtomicLong intervalMs = new AtomicLong(3_000L);
    private final AtomicInteger batchSize = new AtomicInteger(3);
    private final AtomicReference<Double> spikeProbability = new AtomicReference<>(0.15);
    private final AtomicReference<Double> dropProbability = new AtomicReference<>(0.08);

    private final AtomicLong emittedReadings = new AtomicLong(0);
    private final AtomicLong simulatedSpikes = new AtomicLong(0);
    private final AtomicLong skippedDroppedSensors = new AtomicLong(0);
    private final Set<String> droppedStations = ConcurrentHashMap.newKeySet();

    private final AtomicReference<Instant> startedAt = new AtomicReference<>();
    private final AtomicReference<Instant> lastTickAt = new AtomicReference<>();
    private final AtomicReference<Thread> loopThread = new AtomicReference<>();

    public TelemetrySimulatorService(
            StationRepository stationRepository,
            ReadingRepository readingRepository,
            ReadingService readingService
    ) {
        this.stationRepository = stationRepository;
        this.readingRepository = readingRepository;
        this.readingService = readingService;
    }

    public SimulatorStatusDto getStatus() {
        List<String> droppedSorted = droppedStations.stream().sorted().toList();
        return new SimulatorStatusDto(
                running.get(),
                intervalMs.get(),
                batchSize.get(),
                spikeProbability.get(),
                dropProbability.get(),
                emittedReadings.get(),
                simulatedSpikes.get(),
                skippedDroppedSensors.get(),
                droppedSorted,
                startedAt.get(),
                lastTickAt.get()
        );
    }

    public SimulatorStatusDto start(SimulatorConfigRequest config) {
        applyConfig(config);
        if (running.compareAndSet(false, true)) {
            startedAt.set(Instant.now());
            Thread driver = Thread.ofVirtual()
                    .name("telemetry-simulator-driver")
                    .start(this::runLoop);
            loopThread.set(driver);
            log.info("Virtual-thread telemetry simulator started (interval={} ms, batchSize={}, spikeProb={}, dropProb={})",
                    intervalMs.get(), batchSize.get(), spikeProbability.get(), dropProbability.get());
        }
        return getStatus();
    }

    public SimulatorStatusDto updateConfig(SimulatorConfigRequest config) {
        applyConfig(config);
        log.info("Telemetry simulator config updated (interval={} ms, batchSize={}, spikeProb={}, dropProb={})",
                intervalMs.get(), batchSize.get(), spikeProbability.get(), dropProbability.get());
        return getStatus();
    }

    public SimulatorStatusDto stop() {
        if (running.compareAndSet(true, false)) {
            Thread t = loopThread.getAndSet(null);
            if (t != null) {
                t.interrupt();
            }
            log.info("Virtual-thread telemetry simulator stopped (total emitted={})", emittedReadings.get());
        }
        return getStatus();
    }

    /** Executes one virtual-thread simulation burst immediately and returns the updated simulator status. */
    public SimulatorStatusDto runSingleTick() {
        List<MonitoringStation> stations = stationRepository.findAll();
        if (stations.isEmpty()) {
            return getStatus();
        }

        Map<Long, Double> latestDepthByStation = readingRepository.findLatestPerStation().stream()
                .collect(Collectors.toMap(
                        r -> r.getStation().getId(),
                        WaterLevelReading::getWaterLevelMeters,
                        (a, b) -> a
                ));

        List<MonitoringStation> candidates = new ArrayList<>(stations);
        Collections.shuffle(candidates, ThreadLocalRandom.current());
        int count = Math.min(batchSize.get(), candidates.size());
        List<MonitoringStation> selected = candidates.subList(0, count);

        droppedStations.clear();
        List<CompletableFuture<Void>> tasks = new ArrayList<>(selected.size());
        Instant tickTime = Instant.now();

        for (int i = 0; i < selected.size(); i++) {
            MonitoringStation station = selected.get(i);
            Double lastDepth = latestDepthByStation.get(station.getId());
            // Offset by milliseconds inside a tick to keep timestamps unique even across rapid ticks
            Instant readingTime = tickTime.minusMillis(selected.size() - i);
            tasks.add(CompletableFuture.runAsync(
                    () -> emitStationReading(station, lastDepth, readingTime),
                    virtualExecutor
            ));
        }

        CompletableFuture.allOf(tasks.toArray(CompletableFuture[]::new)).join();
        lastTickAt.set(Instant.now());
        return getStatus();
    }

    private void runLoop() {
        while (running.get()) {
            try {
                runSingleTick();
                Thread.sleep(intervalMs.get());
            } catch (InterruptedException ex) {
                Thread.currentThread().interrupt();
                break;
            } catch (Exception ex) {
                log.warn("Telemetry simulator tick encountered an error: {}", ex.getMessage());
                try {
                    Thread.sleep(Math.max(1_000L, intervalMs.get()));
                } catch (InterruptedException ie) {
                    Thread.currentThread().interrupt();
                    break;
                }
            }
        }
    }

    private void emitStationReading(MonitoringStation station, Double previousDepth, Instant recordedAt) {
        ThreadLocalRandom rng = ThreadLocalRandom.current();

        // Simulate intermittent dropped/offline sensors
        if (rng.nextDouble() < dropProbability.get()) {
            droppedStations.add(station.getStationCode());
            skippedDroppedSensors.incrementAndGet();
            log.debug("Simulated dropped sensor for {} on virtual thread {}",
                    station.getStationCode(), Thread.currentThread().isVirtual());
            return;
        }

        double baseline = previousDepth != null ? previousDepth : station.getWarningThresholdMeters() * 0.72;
        double nextDepth;
        String source;

        if (rng.nextDouble() < spikeProbability.get()) {
            // Sudden drawdown spike (pushes water table deeper by 1.8m - 4.0m)
            double drop = 1.8 + rng.nextDouble(2.2);
            nextDepth = clamp(baseline + drop, 1.0, station.getWellDepthMeters() - 0.5);
            source = "SIMULATOR_SPIKE";
            simulatedSpikes.incrementAndGet();
        } else {
            // Normal gentle seasonal drift (-0.35m recharge to +0.45m extraction)
            double drift = rng.nextDouble(-0.35, 0.45);
            nextDepth = clamp(baseline + drift, 1.0, station.getWellDepthMeters() - 0.5);
            source = "SIMULATOR_VT";
        }

        double rounded = Math.round(nextDepth * 100.0) / 100.0;
        try {
            readingService.addReading(station.getId(), new CreateReadingRequest(rounded, recordedAt, source));
            emittedReadings.incrementAndGet();
        } catch (DuplicateReadingException ex) {
            // Retry once with a slightly earlier millisecond timestamp if rapid ticks collided
            try {
                readingService.addReading(
                        station.getId(),
                        new CreateReadingRequest(rounded, recordedAt.minusMillis(rng.nextInt(5, 50)), source)
                );
                emittedReadings.incrementAndGet();
            } catch (Exception ignored) {
                log.debug("Skipped colliding simulated reading for {}", station.getStationCode());
            }
        }
    }

    private void applyConfig(SimulatorConfigRequest config) {
        if (config == null) return;
        if (config.intervalMs() != null) {
            long val = config.intervalMs();
            if (val < MIN_INTERVAL_MS || val > MAX_INTERVAL_MS) {
                throw new InvalidTelemetryRequestException(
                        "intervalMs must be between " + MIN_INTERVAL_MS + " and " + MAX_INTERVAL_MS + ".");
            }
            intervalMs.set(val);
        }
        if (config.batchSize() != null) {
            int val = config.batchSize();
            if (val < MIN_BATCH_SIZE || val > MAX_BATCH_SIZE) {
                throw new InvalidTelemetryRequestException(
                        "batchSize must be between " + MIN_BATCH_SIZE + " and " + MAX_BATCH_SIZE + ".");
            }
            batchSize.set(val);
        }
        if (config.spikeProbability() != null) {
            double val = config.spikeProbability();
            if (!Double.isFinite(val) || val < 0.0 || val > 1.0) {
                throw new InvalidTelemetryRequestException("spikeProbability must be between 0.0 and 1.0.");
            }
            spikeProbability.set(val);
        }
        if (config.dropProbability() != null) {
            double val = config.dropProbability();
            if (!Double.isFinite(val) || val < 0.0 || val > 0.5) {
                throw new InvalidTelemetryRequestException("dropProbability must be between 0.0 and 0.5.");
            }
            dropProbability.set(val);
        }
    }

    private static double clamp(double v, double min, double max) {
        return Math.max(min, Math.min(max, v));
    }

    @PreDestroy
    public void shutdown() {
        stop();
        virtualExecutor.close();
    }
}
