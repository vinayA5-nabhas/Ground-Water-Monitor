package com.example.groundwater.service;

import com.example.groundwater.dto.CreateReadingRequest;
import com.example.groundwater.dto.ReadingDto;
import com.example.groundwater.exception.StationNotFoundException;
import com.example.groundwater.model.MonitoringStation;
import com.example.groundwater.model.WaterLevelReading;
import com.example.groundwater.repository.ReadingRepository;
import com.example.groundwater.repository.StationRepository;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.server.ResponseStatusException;

import java.time.Instant;
import java.util.List;

@Service
public class ReadingService {

    private final StationRepository stationRepository;
    private final ReadingRepository readingRepository;

    public ReadingService(StationRepository stationRepository, ReadingRepository readingRepository) {
        this.stationRepository = stationRepository;
        this.readingRepository = readingRepository;
    }

    @Transactional
    public ReadingDto addReading(Long stationId, CreateReadingRequest request) {
        if (request == null || request.waterLevelMeters() == null || request.waterLevelMeters() < 0) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "waterLevelMeters must be a non-negative number.");
        }

        MonitoringStation station = stationRepository.findById(stationId)
                .orElseThrow(() -> new StationNotFoundException(stationId));

        Instant recordedAt = request.recordedAt() != null ? request.recordedAt() : Instant.now();
        String source = (request.source() != null && !request.source().isBlank())
                ? request.source().trim()
                : "MANUAL";

        WaterLevelReading saved = readingRepository.save(
                new WaterLevelReading(station, request.waterLevelMeters(), recordedAt, source)
        );
        return ReadingDto.from(saved);
    }

    @Transactional(readOnly = true)
    public List<ReadingDto> getRecentReadings() {
        return readingRepository.findTop20ByOrderByRecordedAtDesc().stream()
                .map(ReadingDto::from)
                .toList();
    }
}