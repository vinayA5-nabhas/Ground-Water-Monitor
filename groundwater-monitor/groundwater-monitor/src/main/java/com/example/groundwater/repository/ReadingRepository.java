package com.example.groundwater.repository;

import com.example.groundwater.model.WaterLevelReading;
import org.springframework.data.jpa.repository.JpaRepository;

import java.util.List;
import java.util.Optional;

public interface ReadingRepository extends JpaRepository<WaterLevelReading, Long> {
    List<WaterLevelReading> findByStationIdOrderByRecordedAtAsc(Long stationId);
    Optional<WaterLevelReading> findTopByStationIdOrderByRecordedAtDesc(Long stationId);
    List<WaterLevelReading> findTop20ByOrderByRecordedAtDesc();
}