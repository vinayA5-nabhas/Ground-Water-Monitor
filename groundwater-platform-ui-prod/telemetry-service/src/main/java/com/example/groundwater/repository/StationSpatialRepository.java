package com.example.groundwater.repository;

import com.example.groundwater.model.MonitoringStation;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.jdbc.core.namedparam.MapSqlParameterSource;
import org.springframework.jdbc.core.namedparam.NamedParameterJdbcTemplate;
import org.springframework.stereotype.Repository;

import javax.sql.DataSource;
import java.sql.Connection;
import java.sql.SQLException;
import java.util.Comparator;
import java.util.List;

/**
 * Spatial query repository backed by PostGIS GEOGRAPHY(Point, 4326) + GiST index in PostgreSQL,
 * with a transparent Haversine/bounding-box fallback for the in-memory H2 test profile.
 */
@Repository
public class StationSpatialRepository {

    private static final Logger log = LoggerFactory.getLogger(StationSpatialRepository.class);
    private static final double EARTH_RADIUS_KM = 6371.0088;

    private final NamedParameterJdbcTemplate jdbc;
    private final StationRepository stationRepository;
    private final boolean postgisEnabled;

    public StationSpatialRepository(
            NamedParameterJdbcTemplate jdbc,
            StationRepository stationRepository,
            DataSource dataSource
    ) {
        this.jdbc = jdbc;
        this.stationRepository = stationRepository;
        this.postgisEnabled = detectPostgres(dataSource);
        log.info("Spatial search engine initialized: {}",
                postgisEnabled ? "PostGIS native (ST_DWithin / ST_MakeEnvelope + GiST)" : "H2 fallback (Haversine)");
    }

    public List<SpatialMatch> findWithinRadius(double lat, double lon, double radiusKm, String basin) {
        String normBasin = normalizeBasin(basin);
        if (postgisEnabled) {
            StringBuilder sql = new StringBuilder("""
                    SELECT id,
                           CAST(ROUND(CAST(ST_Distance(location, CAST(ST_SetSRID(ST_MakePoint(:lon, :lat), 4326) AS geography)) / 1000.0 AS numeric), 3) AS double precision) AS distance_km
                    FROM monitoring_stations
                    WHERE ST_DWithin(location, CAST(ST_SetSRID(ST_MakePoint(:lon, :lat), 4326) AS geography), :radiusMeters)
                    """);
            MapSqlParameterSource params = new MapSqlParameterSource()
                    .addValue("lat", lat)
                    .addValue("lon", lon)
                    .addValue("radiusMeters", radiusKm * 1000.0);

            if (normBasin != null) {
                sql.append(" AND LOWER(basin) = LOWER(:basin)");
                params.addValue("basin", normBasin);
            }
            sql.append(" ORDER BY distance_km ASC, station_code ASC");

            return jdbc.query(sql.toString(), params, (rs, rowNum) ->
                    new SpatialMatch(rs.getLong("id"), rs.getDouble("distance_km")));
        }

        // H2 test fallback using exact spherical Haversine distance
        return stationRepository.findAll().stream()
                .filter(s -> normBasin == null || s.getBasin().equalsIgnoreCase(normBasin))
                .map(s -> new SpatialMatch(s.getId(), round3(haversineKm(lat, lon, s.getLatitude(), s.getLongitude()))))
                .filter(m -> m.distanceKm() <= radiusKm)
                .sorted(Comparator.comparingDouble(SpatialMatch::distanceKm).thenComparingLong(SpatialMatch::stationId))
                .toList();
    }

    public List<SpatialMatch> findWithinBoundingBox(
            double minLat, double maxLat, double minLon, double maxLon,
            Double refLat, Double refLon, String basin
    ) {
        String normBasin = normalizeBasin(basin);
        boolean hasRef = refLat != null && refLon != null;
        if (postgisEnabled) {
            String distanceExpr = hasRef
                    ? "CAST(ROUND(CAST(ST_Distance(location, CAST(ST_SetSRID(ST_MakePoint(:refLon, :refLat), 4326) AS geography)) / 1000.0 AS numeric), 3) AS double precision)"
                    : "CAST(NULL AS double precision)";
            String orderExpr = hasRef ? "distance_km ASC, station_code ASC" : "station_code ASC";

            StringBuilder sql = new StringBuilder("""
                    SELECT id, %s AS distance_km
                    FROM monitoring_stations
                    WHERE ST_Intersects(CAST(location AS geometry), ST_MakeEnvelope(:minLon, :minLat, :maxLon, :maxLat, 4326))
                    """.formatted(distanceExpr));

            MapSqlParameterSource params = new MapSqlParameterSource()
                    .addValue("minLat", minLat)
                    .addValue("maxLat", maxLat)
                    .addValue("minLon", minLon)
                    .addValue("maxLon", maxLon);

            if (normBasin != null) {
                sql.append(" AND LOWER(basin) = LOWER(:basin)");
                params.addValue("basin", normBasin);
            }
            if (hasRef) {
                params.addValue("refLat", refLat).addValue("refLon", refLon);
            }
            sql.append(" ORDER BY ").append(orderExpr);

            return jdbc.query(sql.toString(), params, (rs, rowNum) -> {
                double d = rs.getDouble("distance_km");
                return new SpatialMatch(rs.getLong("id"), rs.wasNull() ? null : d);
            });
        }

        // H2 test fallback
        return stationRepository.findAll().stream()
                .filter(s -> normBasin == null || s.getBasin().equalsIgnoreCase(normBasin))
                .filter(s -> s.getLatitude() >= minLat && s.getLatitude() <= maxLat
                        && s.getLongitude() >= minLon && s.getLongitude() <= maxLon)
                .sorted(hasRef
                        ? Comparator.comparingDouble((MonitoringStation s) ->
                                haversineKm(refLat, refLon, s.getLatitude(), s.getLongitude()))
                                .thenComparing(MonitoringStation::getStationCode)
                        : Comparator.comparing(MonitoringStation::getStationCode))
                .map(s -> new SpatialMatch(
                        s.getId(),
                        hasRef ? round3(haversineKm(refLat, refLon, s.getLatitude(), s.getLongitude())) : null))
                .toList();
    }

    private static boolean detectPostgres(DataSource dataSource) {
        try (Connection conn = dataSource.getConnection()) {
            String product = conn.getMetaData().getDatabaseProductName();
            return product != null && product.toLowerCase().contains("postgresql");
        } catch (SQLException ex) {
            log.warn("Could not detect database product name; defaulting to H2 spatial fallback: {}", ex.getMessage());
            return false;
        }
    }

    private static String normalizeBasin(String basin) {
        return (basin == null || basin.isBlank()) ? null : basin.trim();
    }

    static double haversineKm(double lat1, double lon1, double lat2, double lon2) {
        double dLat = Math.toRadians(lat2 - lat1);
        double dLon = Math.toRadians(lon2 - lon1);
        double a = Math.sin(dLat / 2) * Math.sin(dLat / 2)
                + Math.cos(Math.toRadians(lat1)) * Math.cos(Math.toRadians(lat2))
                * Math.sin(dLon / 2) * Math.sin(dLon / 2);
        return EARTH_RADIUS_KM * 2.0 * Math.atan2(Math.sqrt(a), Math.sqrt(1.0 - a));
    }

    private static double round3(double v) {
        return Math.round(v * 1000.0) / 1000.0;
    }

    public record SpatialMatch(Long stationId, Double distanceKm) {}
}
