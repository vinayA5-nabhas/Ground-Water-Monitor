package com.example.bore.service;

import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;

/**
 * Computes watershed-scale hydrogeological indicators from a buffered SRTM elevation grid:
 * <ul>
 *   <li>D8 steepest-descent flow direction and upslope flow accumulation</li>
 *   <li>Topographic Wetness Index: TWI = ln(a / tan(slope))</li>
 *   <li>Catchment Topographic Position Index (TPI = local elevation - catchment mean)</li>
 *   <li>Distance to primary valley/drainage convergence axes (hard-rock fracture lineament proxy)</li>
 *   <li>Regional Telangana / Deccan lithology & aquifer profile</li>
 * </ul>
 */
final class CatchmentHydrology {

    private static final double METERS_PER_DEGREE = 111_320.0;
    private static final double EARTH_RADIUS_M = 6_371_000.0;
    private static final int GRID_SIZE = 21;
    private static final double MIN_TAN_SLOPE = 0.008;
    private static final double MAX_SLOPE_DEG = 45.0;

    private static final int[][] D8_DIRS = {
            {-1, -1}, {-1, 0}, {-1, 1},
            {0, -1},           {0, 1},
            {1, -1},  {1, 0},  {1, 1}
    };

    record DemPoint(double lat, double lon, double elev) {}

    record HydrogeologyProfile(
            String provinceName,
            String typicalTargetDepth,
            double rechargeModifier
    ) {}

    record HydrologySample(
            double elevationMeters,
            double slopeDeg,
            double twi,
            double tpiMeters,
            double flowAccumulation,
            double distToDrainageAxisM,
            double terrainScore,
            String landformLabel,
            HydrogeologyProfile profile
    ) {}

    private final double minLat;
    private final double minLon;
    private final double cellLatDeg;
    private final double cellLonDeg;
    private final double minElev;
    private final double maxElev;
    private final double[][] elevGrid;
    private final double[][] slopeDegGrid;
    private final double[][] flowAccGrid;
    private final double[][] twiGrid;
    private final double[][] tpiGrid;
    private final List<double[]> drainageAxes;
    private final HydrogeologyProfile profile;

    private CatchmentHydrology(
            double minLat, double minLon,
            double cellLatDeg, double cellLonDeg,
            double minElev, double maxElev,
            double[][] elevGrid, double[][] slopeDegGrid,
            double[][] flowAccGrid, double[][] twiGrid, double[][] tpiGrid,
            List<double[]> drainageAxes,
            HydrogeologyProfile profile
    ) {
        this.minLat = minLat;
        this.minLon = minLon;
        this.cellLatDeg = cellLatDeg;
        this.cellLonDeg = cellLonDeg;
        this.minElev = minElev;
        this.maxElev = maxElev;
        this.elevGrid = elevGrid;
        this.slopeDegGrid = slopeDegGrid;
        this.flowAccGrid = flowAccGrid;
        this.twiGrid = twiGrid;
        this.tpiGrid = tpiGrid;
        this.drainageAxes = drainageAxes;
        this.profile = profile;
    }

    static CatchmentHydrology build(
            double minLat, double maxLat, double minLon, double maxLon,
            List<DemPoint> demPoints
    ) {
        double centerLat = (minLat + maxLat) / 2.0;
        double centerLon = (minLon + maxLon) / 2.0;
        double cosLat = Math.max(0.05, Math.cos(Math.toRadians(centerLat)));

        double spanLat = Math.max(0.0005, maxLat - minLat);
        double spanLon = Math.max(0.0005, maxLon - minLon);
        double cellLatDeg = spanLat / (GRID_SIZE - 1);
        double cellLonDeg = spanLon / (GRID_SIZE - 1);
        double cellDyM = Math.max(15.0, cellLatDeg * METERS_PER_DEGREE);
        double cellDxM = Math.max(15.0, cellLonDeg * METERS_PER_DEGREE * cosLat);
        double cellWidthM = Math.sqrt(cellDxM * cellDyM);
        double cellAreaSqM = cellDxM * cellDyM;

        double[][] elev = new double[GRID_SIZE][GRID_SIZE];
        double sumElev = 0.0;
        double minE = Double.POSITIVE_INFINITY;
        double maxE = Double.NEGATIVE_INFINITY;

        for (int r = 0; r < GRID_SIZE; r++) {
            double lat = minLat + r * cellLatDeg;
            for (int c = 0; c < GRID_SIZE; c++) {
                double lon = minLon + c * cellLonDeg;
                double e = idwElevation(lat, lon, demPoints);
                elev[r][c] = e;
                sumElev += e;
                if (e < minE) minE = e;
                if (e > maxE) maxE = e;
            }
        }
        double meanE = sumElev / (GRID_SIZE * GRID_SIZE);

        // 1. D8 steepest-descent flow routing
        int[][][] flowTarget = new int[GRID_SIZE][GRID_SIZE][];
        List<int[]> order = new ArrayList<>(GRID_SIZE * GRID_SIZE);
        for (int r = 0; r < GRID_SIZE; r++) {
            for (int c = 0; c < GRID_SIZE; c++) {
                order.add(new int[] {r, c});
                double bestDrop = 0.0;
                int[] bestNb = null;
                for (int[] d : D8_DIRS) {
                    int nr = r + d[0];
                    int nc = c + d[1];
                    if (nr < 0 || nr >= GRID_SIZE || nc < 0 || nc >= GRID_SIZE) continue;
                    double dist = (d[0] != 0 && d[1] != 0)
                            ? Math.hypot(cellDxM, cellDyM)
                            : (d[0] != 0 ? cellDyM : cellDxM);
                    double grad = (elev[r][c] - elev[nr][nc]) / dist;
                    if (grad > bestDrop) {
                        bestDrop = grad;
                        bestNb = new int[] {nr, nc};
                    }
                }
                flowTarget[r][c] = bestNb;
            }
        }

        // Accumulate from highest elevation down to lowest
        order.sort(Comparator.comparingDouble((int[] rc) -> elev[rc[0]][rc[1]]).reversed());
        double[][] flowAcc = new double[GRID_SIZE][GRID_SIZE];
        for (int r = 0; r < GRID_SIZE; r++) {
            for (int c = 0; c < GRID_SIZE; c++) {
                flowAcc[r][c] = 1.0;
            }
        }
        for (int[] rc : order) {
            int r = rc[0], c = rc[1];
            int[] target = flowTarget[r][c];
            if (target != null) {
                flowAcc[target[0]][target[1]] += flowAcc[r][c];
            }
        }

        // 2. Local slope, TWI = ln(a / tan(beta)), and TPI = elev - meanElev
        double[][] slopeDeg = new double[GRID_SIZE][GRID_SIZE];
        double[][] twi = new double[GRID_SIZE][GRID_SIZE];
        double[][] tpi = new double[GRID_SIZE][GRID_SIZE];
        List<Double> allAcc = new ArrayList<>(GRID_SIZE * GRID_SIZE);

        for (int r = 0; r < GRID_SIZE; r++) {
            int r0 = Math.max(0, r - 1);
            int r1 = Math.min(GRID_SIZE - 1, r + 1);
            double dy = Math.max(1.0, (r1 - r0) * cellDyM);
            for (int c = 0; c < GRID_SIZE; c++) {
                int c0 = Math.max(0, c - 1);
                int c1 = Math.min(GRID_SIZE - 1, c + 1);
                double dx = Math.max(1.0, (c1 - c0) * cellDxM);

                double dzdx = (elev[r][c1] - elev[r][c0]) / dx;
                double dzdy = (elev[r1][c] - elev[r0][c]) / dy;
                double tanBeta = Math.hypot(dzdx, dzdy);
                double deg = clamp(Math.toDegrees(Math.atan(tanBeta)), 0.0, MAX_SLOPE_DEG);
                slopeDeg[r][c] = deg;

                double specificCatchmentArea = (flowAcc[r][c] * cellAreaSqM) / cellWidthM;
                twi[r][c] = Math.log(specificCatchmentArea / Math.max(MIN_TAN_SLOPE, tanBeta));
                tpi[r][c] = elev[r][c] - meanE;
                allAcc.add(flowAcc[r][c]);
            }
        }

        // 3. Extract primary valley/drainage convergence axes (top ~15% flow accumulation cells)
        allAcc.sort(Double::compareTo);
        double thresholdAcc = Math.max(4.0, allAcc.get((int) (allAcc.size() * 0.85)));
        List<double[]> axes = new ArrayList<>();
        for (int r = 0; r < GRID_SIZE; r++) {
            double lat = minLat + r * cellLatDeg;
            for (int c = 0; c < GRID_SIZE; c++) {
                if (flowAcc[r][c] >= thresholdAcc) {
                    double lon = minLon + c * cellLonDeg;
                    axes.add(new double[] {lat, lon, flowAcc[r][c]});
                }
            }
        }
        if (axes.isEmpty()) {
            // Flat terrain fallback: mark lowest elevation cell as valley anchor
            int bestR = 0, bestC = 0;
            for (int r = 0; r < GRID_SIZE; r++) {
                for (int c = 0; c < GRID_SIZE; c++) {
                    if (elev[r][c] < elev[bestR][bestC]) {
                        bestR = r;
                        bestC = c;
                    }
                }
            }
            axes.add(new double[] {minLat + bestR * cellLatDeg, minLon + bestC * cellLonDeg, flowAcc[bestR][bestC]});
        }

        HydrogeologyProfile profile = classifyHydrogeology(centerLat, centerLon);
        return new CatchmentHydrology(
                minLat, minLon,
                cellLatDeg, cellLonDeg,
                minE, maxE,
                elev, slopeDeg, flowAcc, twi, tpi,
                axes, profile
        );
    }

    HydrogeologyProfile profile() {
        return profile;
    }

    /** Samples catchment hydrology at any exact (lat, lon) via bilinear interpolation. */
    HydrologySample sample(double lat, double lon) {
        double elevM = bilinear(elevGrid, lat, lon);
        double slope = clamp(bilinear(slopeDegGrid, lat, lon), 0.0, MAX_SLOPE_DEG);
        double twi = bilinear(twiGrid, lat, lon);
        double tpiM = bilinear(tpiGrid, lat, lon);
        double acc = Math.max(1.0, bilinear(flowAccGrid, lat, lon));

        double distAxisM = Double.POSITIVE_INFINITY;
        for (double[] ax : drainageAxes) {
            double d = haversineMeters(lat, lon, ax[0], ax[1]);
            if (d < distAxisM) distAxisM = d;
        }
        if (!Double.isFinite(distAxisM)) distAxisM = 500.0;

        // 1. TWI score (40%): dry ridges ~5.0 -> low; valley convergence zones 11-15 -> high
        double twiScore = clamp(24.0 + ((twi - 5.0) / 9.5) * 72.0, 20.0, 97.0);

        // 2. Drainage-axis & flow accumulation convergence score (25%)
        double axisProximityPart = distAxisM <= 45.0
                ? 96.0
                : distAxisM <= 250.0
                    ? 96.0 - ((distAxisM - 45.0) / 205.0) * 28.0
                    : distAxisM <= 800.0
                        ? 68.0 - ((distAxisM - 250.0) / 550.0) * 34.0
                        : 30.0;
        double accPart = clamp(32.0 + Math.log1p(acc) * 14.5, 30.0, 97.0);
        double convergenceScore = axisProximityPart * 0.60 + accPart * 0.40;

        // 3. Catchment TPI valley-vs-ridge score (20%)
        double relief = maxElev - minElev;
        double tpiScore = relief > 2.5
                ? clamp(62.0 - (tpiM / Math.max(4.0, relief * 0.5)) * 36.0, 20.0, 96.0)
                : 72.0;

        // 4. Local infiltration slope score (15%)
        double slopeScore = clamp(96.0 - slope * 5.8, 20.0, 96.0);

        double combined = (twiScore * 0.40) + (convergenceScore * 0.25) + (tpiScore * 0.20) + (slopeScore * 0.15);
        double adjusted = clamp(combined * profile.rechargeModifier(), 18.0, 97.5);

        String landform;
        if (tpiM <= -3.0 && twi >= 10.0) {
            landform = "Valley floor convergence";
        } else if (tpiM <= -1.0 || twi >= 9.5) {
            landform = "Gentle depression / recharge slope";
        } else if (tpiM >= 4.0) {
            landform = "Elevated ridge (higher runoff)";
        } else {
            landform = "Mid-slope recharge zone";
        }

        return new HydrologySample(
                round1(elevM),
                round1(slope),
                round1(twi),
                round1(tpiM),
                round1(acc),
                Math.round(distAxisM),
                round1(adjusted),
                landform,
                profile
        );
    }

    /**
     * Classifies Telangana / Deccan regional lithology provinces so scoring and field explanations
     * reflect real hard-rock vs. sedimentary vs. basaltic hydrogeology.
     */
    static HydrogeologyProfile classifyHydrogeology(double lat, double lon) {
        // Outside Telangana/AP/Deccan bounding envelope -> general fallback
        if (lat < 15.0 || lat > 20.5 || lon < 76.5 || lon > 82.0) {
            return new HydrogeologyProfile("Regional Watershed Aquifer", "30-90 m", 1.00);
        }
        // Godavari Valley Gondwana Sedimentary & Alluvial Corridor (NE Telangana)
        if (lat >= 17.55 && lon >= 79.45) {
            return new HydrogeologyProfile("Godavari Gondwana Sedimentary / Alluvial Belt", "25-75 m", 1.06);
        }
        // Krishna–Tungabhadra Alluvial & Limestone Belt (South Telangana)
        if (lat <= 16.95 && lon >= 77.60 && lon <= 80.35) {
            return new HydrogeologyProfile("Krishna-Limestone & Alluvial Corridor", "20-65 m", 1.05);
        }
        // Deccan Traps Basalt (NW & far-West Telangana: Adilabad, Nirmal, Vikarabad, Zaheerabad)
        if ((lat >= 19.0 && lon <= 79.35) || (lat >= 17.15 && lat <= 18.15 && lon <= 77.95)) {
            return new HydrogeologyProfile("Deccan Traps Basalt (Vesicular / Inter-trappean)", "30-90 m", 1.01);
        }
        // Central Telangana Peninsular Gneissic Complex (Hyderabad, Medchal, Rangareddy, Karimnagar, Warangal, Siddipet, Medak)
        return new HydrogeologyProfile("Peninsular Gneissic Hard-Rock (Fractured Granite)", "35-110 m", 0.99);
    }

    private double bilinear(double[][] grid, double lat, double lon) {
        double rf = clamp((lat - minLat) / cellLatDeg, 0.0, GRID_SIZE - 1.0001);
        double cf = clamp((lon - minLon) / cellLonDeg, 0.0, GRID_SIZE - 1.0001);
        int r0 = (int) Math.floor(rf);
        int c0 = (int) Math.floor(cf);
        int r1 = Math.min(GRID_SIZE - 1, r0 + 1);
        int c1 = Math.min(GRID_SIZE - 1, c0 + 1);
        double dr = rf - r0;
        double dc = cf - c0;

        double top = grid[r0][c0] * (1.0 - dc) + grid[r0][c1] * dc;
        double bot = grid[r1][c0] * (1.0 - dc) + grid[r1][c1] * dc;
        return top * (1.0 - dr) + bot * dr;
    }

    private static double idwElevation(double lat, double lon, List<DemPoint> points) {
        double num = 0.0, den = 0.0;
        for (DemPoint p : points) {
            double d = Math.max(1.0, haversineMeters(lat, lon, p.lat(), p.lon()));
            double w = 1.0 / (d * d);
            num += w * p.elev();
            den += w;
        }
        return den == 0.0 ? 0.0 : num / den;
    }

    private static double haversineMeters(double lat1, double lon1, double lat2, double lon2) {
        double dLat = Math.toRadians(lat2 - lat1);
        double dLon = Math.toRadians(lon2 - lon1);
        double a = Math.sin(dLat / 2) * Math.sin(dLat / 2)
                + Math.cos(Math.toRadians(lat1)) * Math.cos(Math.toRadians(lat2))
                * Math.sin(dLon / 2) * Math.sin(dLon / 2);
        return EARTH_RADIUS_M * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
    }

    private static double clamp(double v, double min, double max) {
        return Math.max(min, Math.min(max, v));
    }

    private static double round1(double v) {
        return Math.round(v * 10.0) / 10.0;
    }
}
