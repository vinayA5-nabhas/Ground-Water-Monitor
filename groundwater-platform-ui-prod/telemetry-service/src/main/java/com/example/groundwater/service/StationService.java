package com.example.groundwater.service;

import com.example.groundwater.dto.BasinSummaryDto;
import com.example.groundwater.dto.ReadingDto;
import com.example.groundwater.dto.StationDetailDto;
import com.example.groundwater.dto.StationDto;
import com.example.groundwater.exception.StationNotFoundException;
import com.example.groundwater.model.MonitoringStation;
import com.example.groundwater.model.WaterLevelReading;
import com.example.groundwater.repository.ReadingRepository;
import com.example.groundwater.repository.StationRepository;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.util.Comparator;
import java.util.List;
import java.util.Map;
import java.util.stream.Collectors;

@Service
public class StationService {

    private final StationRepository stationRepository;
    private final ReadingRepository readingRepository;

    public StationService(StationRepository stationRepository, ReadingRepository readingRepository) {
        this.stationRepository = stationRepository;
        this.readingRepository = readingRepository;
    }

    @Transactional(readOnly = true)
    public List<StationDto> listStations(String basin) {
        List<MonitoringStation> stations = (basin != null && !basin.isBlank())
                ? stationRepository.findByBasinIgnoreCase(basin.trim())
                : stationRepository.findAll();

        // One query for all latest readings instead of one query per station (N+1 removed).
        Map<Long, WaterLevelReading> latestByStation = readingRepository.findLatestPerStation().stream()
                .collect(Collectors.toMap(r -> r.getStation().getId(), r -> r, (first, second) -> first));

        return stations.stream()
                .sorted(Comparator.comparing(MonitoringStation::getStationCode))
                .map(station -> StationDto.from(station, latestByStation.get(station.getId())))
                .toList();
    }

    @Transactional(readOnly = true)
    public StationDetailDto getStationDetail(Long id) {
        MonitoringStation station = stationRepository.findById(id)
                .orElseThrow(() -> new StationNotFoundException(id));

        List<WaterLevelReading> readings = readingRepository.findByStationIdOrderByRecordedAtAsc(id);
        WaterLevelReading latest = readings.isEmpty() ? null : readings.get(readings.size() - 1);

        List<ReadingDto> readingDtos = readings.stream()
                .map(ReadingDto::from)
                .toList();

        return new StationDetailDto(StationDto.from(station, latest), readingDtos);
    }

    @Transactional(readOnly = true)
    public List<BasinSummaryDto> getBasinSummaries() {
        Map<String, List<MonitoringStation>> byBasin = stationRepository.findAll().stream()
                .collect(Collectors.groupingBy(MonitoringStation::getBasin));

        return byBasin.entrySet().stream()
                .sorted(Map.Entry.comparingByKey())
                .map(entry -> {
                    List<MonitoringStation> list = entry.getValue();
                    double avgDepth = list.stream()
                            .mapToDouble(MonitoringStation::getWellDepthMeters)
                            .average()
                            .orElse(0.0);
                    double rounded = Math.round(avgDepth * 100.0) / 100.0;
                    return new BasinSummaryDto(entry.getKey(), list.size(), rounded);
                })
                .toList();
    }
}