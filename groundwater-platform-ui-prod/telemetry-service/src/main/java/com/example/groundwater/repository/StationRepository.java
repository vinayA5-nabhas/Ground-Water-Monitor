package com.example.groundwater.repository;

import com.example.groundwater.model.MonitoringStation;
import org.springframework.data.jpa.repository.JpaRepository;

import java.util.List;
import java.util.Optional;

public interface StationRepository extends JpaRepository<MonitoringStation, Long> {
    Optional<MonitoringStation> findByStationCode(String stationCode);
    List<MonitoringStation> findByBasinIgnoreCase(String basin);
}