package com.example.groundwater.repository;

import com.example.groundwater.model.WaterLevelReading;
import org.springframework.data.jpa.repository.EntityGraph;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Query;

import java.time.Instant;
import java.util.List;
import java.util.Optional;

public interface ReadingRepository extends JpaRepository<WaterLevelReading, Long> {

    List<WaterLevelReading> findByStationIdOrderByRecordedAtAsc(Long stationId);

    Optional<WaterLevelReading> findTopByStationIdOrderByRecordedAtDesc(Long stationId);

    boolean existsByStationIdAndRecordedAt(Long stationId, Instant recordedAt);

    /** Returns (stationId, recordedAt) pairs so startup seeding and bulk import can check duplicates in one query. */
    @Query("select r.station.id, r.recordedAt from WaterLevelReading r")
    List<Object[]> findAllStationAndTimestampKeys();

    @Query("select max(r.recordedAt) from WaterLevelReading r")
    Optional<Instant> findMaxRecordedAt();

    /** Loads all readings ordered per station in a single query for network-wide rolling-window anomaly scans. */
    @Query("select r from WaterLevelReading r join fetch r.station order by r.station.id asc, r.recordedAt asc")
    List<WaterLevelReading> findAllOrderedForAnalysis();

    /** Station is fetched in the same query so mapping to DTOs does not trigger one query per row. */
    @EntityGraph(attributePaths = "station")
    List<WaterLevelReading> findTop20ByOrderByRecordedAtDesc();

    /**
     * Latest reading of every station in a single query (replaces one query per station).
     * With the (station_id, recorded_at) unique constraint, each station returns at most one row.
     */
    @Query("select r from WaterLevelReading r join fetch r.station "
            + "where r.recordedAt = (select max(r2.recordedAt) from WaterLevelReading r2 where r2.station = r.station)")
    List<WaterLevelReading> findLatestPerStation();
}
