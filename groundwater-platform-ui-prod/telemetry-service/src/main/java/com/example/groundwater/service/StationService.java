package com.example.groundwater.service;

import com.example.groundwater.dto.BasinSummaryDto;
import com.example.groundwater.dto.ReadingDto;
import com.example.groundwater.dto.StationDetailDto;
import com.example.groundwater.dto.StationDto;
import com.example.groundwater.dto.StationSearchResultDto;
import com.example.groundwater.exception.InvalidTelemetryRequestException;
import com.example.groundwater.exception.StationNotFoundException;
import com.example.groundwater.model.MonitoringStation;
import com.example.groundwater.model.WaterLevelReading;
import com.example.groundwater.repository.ReadingRepository;
import com.example.groundwater.repository.StationRepository;
import com.example.groundwater.repository.StationSpatialRepository;
import com.example.groundwater.repository.StationSpatialRepository.SpatialMatch;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.util.Comparator;
import java.util.List;
import java.util.Map;
import java.util.function.Function;
import java.util.stream.Collectors;

@Service
public class StationService {

    private static final double MAX_RADIUS_KM = 2000.0;

    private final StationRepository stationRepository;
    private final ReadingRepository readingRepository;
    private final StationSpatialRepository spatialRepository;

    public StationService(
            StationRepository stationRepository,
            ReadingRepository readingRepository,
            StationSpatialRepository spatialRepository
    ) {
        this.stationRepository = stationRepository;
        this.readingRepository = readingRepository;
        this.spatialRepository = spatialRepository;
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
    public List<StationSearchResultDto> searchStations(
            Double minLat, Double maxLat, Double minLon, Double maxLon,
            Double lat, Double lon, Double radiusKm,
            String basin
    ) {
        boolean anyBox = minLat != null || maxLat != null || minLon != null || maxLon != null;
        boolean allBox = minLat != null && maxLat != null && minLon != null && maxLon != null;
        boolean anyRadius = radiusKm != null || (!anyBox && (lat != null || lon != null));
        boolean allRadius = lat != null && lon != null && radiusKm != null;

        if (anyBox && !allBox) {
            throw new InvalidTelemetryRequestException(
                    "Bounding-box search requires all four parameters: minLat, maxLat, minLon, and maxLon.");
        }
        if (anyRadius && !allRadius && !allBox) {
            throw new InvalidTelemetryRequestException(
                    "Radius search requires lat, lon, and radiusKm.");
        }
        if (!allBox && !allRadius) {
            throw new InvalidTelemetryRequestException(
                    "Provide either bounding-box (minLat, maxLat, minLon, maxLon) or radius (lat, lon, radiusKm) parameters.");
        }
        if (allBox && allRadius) {
            throw new InvalidTelemetryRequestException(
                    "Provide either bounding-box parameters or radiusKm, not both simultaneously.");
        }

        List<SpatialMatch> matches;
        if (allRadius) {
            validateLatLon(lat, lon, "center");
            if (!Double.isFinite(radiusKm) || radiusKm <= 0 || radiusKm > MAX_RADIUS_KM) {
                throw new InvalidTelemetryRequestException(
                        "radiusKm must be greater than 0 and at most " + (int) MAX_RADIUS_KM + " km.");
            }
            matches = spatialRepository.findWithinRadius(lat, lon, radiusKm, basin);
        } else {
            validateLatLon(minLat, minLon, "min");
            validateLatLon(maxLat, maxLon, "max");
            if (minLat >= maxLat || minLon >= maxLon) {
                throw new InvalidTelemetryRequestException(
                        "minLat must be less than maxLat and minLon must be less than maxLon.");
            }
            if ((lat != null) != (lon != null)) {
                throw new InvalidTelemetryRequestException(
                        "Provide both lat and lon when sorting bounding-box results by distance.");
            }
            if (lat != null) {
                validateLatLon(lat, lon, "reference");
            }
            matches = spatialRepository.findWithinBoundingBox(minLat, maxLat, minLon, maxLon, lat, lon, basin);
        }

        if (matches.isEmpty()) {
            return List.of();
        }

        List<Long> ids = matches.stream().map(SpatialMatch::stationId).toList();
        Map<Long, MonitoringStation> stationsById = stationRepository.findAllById(ids).stream()
                .collect(Collectors.toMap(MonitoringStation::getId, Function.identity()));
        Map<Long, WaterLevelReading> latestByStation = readingRepository.findLatestPerStation().stream()
                .collect(Collectors.toMap(r -> r.getStation().getId(), r -> r, (first, second) -> first));

        return matches.stream()
                .filter(m -> stationsById.containsKey(m.stationId()))
                .map(m -> StationSearchResultDto.from(
                        stationsById.get(m.stationId()),
                        latestByStation.get(m.stationId()),
                        m.distanceKm()))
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

    private static void validateLatLon(Double lat, Double lon, String label) {
        if (lat == null || lon == null || !Double.isFinite(lat) || !Double.isFinite(lon)) {
            throw new InvalidTelemetryRequestException(label + " latitude and longitude must be finite numbers.");
        }
        if (lat < -90.0 || lat > 90.0 || lon < -180.0 || lon > 180.0) {
            throw new InvalidTelemetryRequestException(label + " coordinates are outside valid WGS84 bounds.");
        }
    }
}
