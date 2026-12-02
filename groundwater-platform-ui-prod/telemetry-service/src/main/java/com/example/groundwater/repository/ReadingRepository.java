package com.example.groundwater.repository;

import com.example.groundwater.model.WaterLevelReading;
import org.springframework.data.jpa.repository.EntityGraph;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Query;

import java.util.List;
import java.util.Optional;

public interface ReadingRepository extends JpaRepository<WaterLevelReading, Long> {

    List<WaterLevelReading> findByStationIdOrderByRecordedAtAsc(Long stationId);

    Optional<WaterLevelReading> findTopByStationIdOrderByRecordedAtDesc(Long stationId);

    /** Station is fetched in the same query so mapping to DTOs does not trigger one query per row. */
    @EntityGraph(attributePaths = "station")
    List<WaterLevelReading> findTop20ByOrderByRecordedAtDesc();

    /**
     * Latest reading of every station in a single query (replaces one query per station).
     * If two readings share the exact same timestamp a station can appear twice; callers keep one.
     */
    @Query("select r from WaterLevelReading r join fetch r.station "
            + "where r.recordedAt = (select max(r2.recordedAt) from WaterLevelReading r2 where r2.station = r.station)")
    List<WaterLevelReading> findLatestPerStation();
}
