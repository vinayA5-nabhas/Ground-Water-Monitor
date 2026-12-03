package com.example.groundwater.repository;

import com.example.groundwater.dto.AnomalyType;
import com.example.groundwater.model.AlertStatus;
import com.example.groundwater.model.AnomalyAlert;
import org.springframework.data.jpa.repository.EntityGraph;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;

import java.util.Collection;
import java.util.List;
import java.util.Optional;

public interface AnomalyAlertRepository extends JpaRepository<AnomalyAlert, Long> {

    @EntityGraph(attributePaths = "station")
    @Query("select a from AnomalyAlert a order by a.detectedAt desc, a.id desc")
    List<AnomalyAlert> findAllWithStationOrderByDetectedAtDesc();

    @EntityGraph(attributePaths = "station")
    @Query("select a from AnomalyAlert a where a.id = :id")
    Optional<AnomalyAlert> findByIdWithStation(@Param("id") Long id);

    @EntityGraph(attributePaths = "station")
    List<AnomalyAlert> findByStationIdAndStatusIn(Long stationId, Collection<AlertStatus> statuses);

    Optional<AnomalyAlert> findFirstByStationIdAndAnomalyTypeAndStatusInOrderByDetectedAtDesc(
            Long stationId,
            AnomalyType anomalyType,
            Collection<AlertStatus> statuses
    );
}
