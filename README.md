# AquaGlobe — Groundwater Geo-Telemetry & Borewell Screening Platform

[![AquaGlobe CI](https://github.com/vinayA5-nabhas/Ground-Water-Monitor/actions/workflows/ci.yml/badge.svg)](https://github.com/vinayA5-nabhas/Ground-Water-Monitor/actions/workflows/ci.yml)

A **Java 21 / Spring Boot 3.5** microservices platform and **React + TypeScript + MapLibre GL JS** 3D globe & 2D satellite dashboard for real-time groundwater monitoring, PostGIS spatial search, anomaly detection, and GIS-based borewell candidate-zone screening.

## Architecture Overview (2-Microservice Setup)

AquaGlobe uses a streamlined **2-service backend** with zero CSV startup dependencies (no Eureka discovery server, no API gateway, and no separate geo-enrichment service):

| Component | Port | Responsibility | 
| ----- | ----- | ----- | 
| **`telemetry-service`** | `8081` | PostgreSQL 16 / PostGIS (Neon or local Docker) persistence via Flyway, PostGIS spatial search, rolling-window anomaly engine, persisted alert lifecycle, bulk CSV user-upload import, Java 21 Virtual Thread sensor simulator, and `/ws` STOMP WebSocket stream. | 
| **`bore-analysis-service`** | `8083` | Multi-factor borewell suitability engine (IDW telemetry, Catchment TWI & D8 drainage flow, surface water proximity, climate recharge, polygon boundary clipping, 1 m peak refinement) + merged in-process **Geo Enrichment** (OpenTopoData SRTM30m, OSM Overpass, Open-Meteo ERA5) with Caffeine caching and Resilience4j circuit breakers. Calls `telemetry-service` directly via `APP_TELEMETRY_BASE_URL`. | 
| **`frontend`** | `5173` | React + TypeScript + Vite 3D globe (`maplibre-gl`) & 2D satellite scanner, land-boundary polygon drawing, live STOMP WebSocket stream, LOOCV accuracy view, and **Live Ops** dashboard. | 
| **`postgis`** *(optional local)* | `5432` | `postgis/postgis:16-3.4` with `GEOGRAPHY(Point, 4326)` + GiST spatial index (or managed Neon PostgreSQL/PostGIS). | 

## Real-World Limitations & Domain Challenges

AquaGlobe is designed as a **pre-drilling GIS screening and decision-support tool**, not a replacement for subsurface geophysical testing. Understanding the physical, geospatial, and data limitations of remote bore-point detection is critical before interpreting any score or target circle on the map.

### 1. SRTM 30m Elevation Resolution vs. 1m / 5m / 10m Target Circles

* **30 m pixel ceiling:** Elevation data is fetched from OpenTopoData (`srtm30m`), which has a native horizontal resolution of **\~30 m × 30 m (\~900 m² per pixel)** and is sampled on a **10 × 10 grid (100 points max per request)** across a buffered catchment (\~1.8 km minimum span for small plots).

* **Interpolation is not new ground data:** Although the scanner refines candidate coordinates down to a **1 m interpolated step** and lets you display **1 m, 5 m, or 10 m** survey target circles, mathematical interpolation over a 30 m grid **cannot detect sub-30 m terrain features** (such as narrow fracture valleys, buried paleochannels, field bunds, or 2–5 m depressions). The 1 m pin represents the mathematical optimum of the interpolated surface—not a 1 m-accurate subsurface reading.

* **DSM vs. true bare earth:** SRTM is a Digital Surface Model (DSM) with typical vertical error of **±6–16 m**. Dense tree canopies, buildings, and urban roofs can artificially raise elevation readings and distort Topographic Wetness Index (TWI), Topographic Position Index (TPI), and D8 drainage flow paths.

### 2. Consumer GPS Drift & Satellite Map Registration Error (Up to 15–30 m)

* **Device GPS inaccuracy:** Standard smartphone and browser GPS (`Locate me`) typically carries **3–10 m horizontal error** in open sky and can drift **15–30 m+** near buildings, dense tree cover, power lines, or multipath urban environments.

* **Base-map alignment offset:** Satellite imagery tiles themselves can have **1–5 m orthorectification/registration offsets** against true WGS84 coordinates.

* **Field consequence:** Without survey-grade RTK/DGPS hardware, walking to a **1 m** or **5 m** target coordinate on a phone screen can easily put you 10–20 m away from the plotted point.

### 3. Subsurface Blindness in Hard-Rock Aquifers (Deccan / Telangana Geology)

* **Surface GIS cannot see underground:** Most of Telangana lies on crystalline hard rock (Peninsular Gneissic Complex — granites, gneisses, and basalts) where groundwater occurs inside **weathered regolith and narrow, irregular bedrock fractures**, not uniform porous aquifers.

* **High local spatial variance:** Two drilling spots just **5–10 m apart** under identical surface slope and vegetation can produce opposite outcomes—one intersecting a productive fracture zone at 60 m, and the other hitting solid dry granite down to 250 m. No satellite DEM, map layer, or software model can directly detect deep bedrock fractures, lineament dip angles, or fracture aperture width.

### 4. Sparse Piezometer Coverage & IDW Interpolation Distortion

* **Station density limits:** The telemetry network contains 25 observation stations spread across four river basins (Musi, Manjeera, Krishna, Godavari) with an **80 km** proximity cutoff (`NEARBY_TELEMETRY_KM = 80.0`).

* **IDW smoothing bias:** Inverse Distance Weighting (IDW) assumes water-table depth changes smoothly across space. In reality, hard-rock watersheds, geological dykes/faults, and heavy local pumping cones create sharp depth jumps over short distances. Outside 80 km of any station, the telemetry factor is skipped altogether.

### 5. Crowd-Mapped Surface Water Gaps (OSM Overpass)

* **Incomplete or stale mapping:** Surface water features (lakes, tanks, streams, canals) come from OpenStreetMap Overpass. Rural seasonal tanks, newly built check-dams, dried-up lakes, or encroached drains may be missing or out of date.

* **Proximity ≠ potable yield:** Being close to a surface water body improves recharge scoring, but does not account for **groundwater contamination** (urban sewage/industrial seepage, fluoride, nitrates, salinity) or seasonal dry-out.

### 6. Coarse Climate Reanalysis Grid (Open-Meteo ERA5)

* **Regional scale (\~9–25 km):** Trailing 365-day rainfall, FAO evapotranspiration ($\text{ET}_0$), and 28–100 cm soil moisture are sampled at the box center from ERA5 reanalysis data.

* **No plot-level differentiation:** Every point inside a small farm or urban plot shares the exact same climate score; this layer reflects regional recharge potential rather than micro-site variability.

### 7. Unmodeled Real-World Factors

* **Neighboring borewell interference:** Active nearby agricultural or apartment borewells create overlapping cones of depression that are invisible to public datasets.

* **Seasonal water-table swings:** Pre-monsoon vs. post-monsoon water levels can shift sharply, affecting sustainable yield.

* **Regulatory constraints:** Local statutory spacing and permitting rules (such as Telangana's **WALTA** guidelines) must be checked independently before drilling.

### Recommended Field Workflow

Use AquaGlobe as **Stage 1** of a two-stage groundwater exploration process:

1. **Stage 1 — GIS Pre-Screening (AquaGlobe):** Draw your land boundary to eliminate poor ridges/low-recharge areas and shortlist **1–3 high-potential candidate zones** ranked by Catchment TWI, D8 drainage convergence, surface water proximity, climate recharge, and piezometer trends.

2. **Stage 2 — On-Site Geophysical Verification:** Inside the shortlisted zone(s), commission a qualified hydrogeologist to run a **Schlumberger Vertical Electrical Sounding (VES)** or **2D Electrical Resistivity Tomography (ERT)** survey to confirm weathered-zone thickness, bedrock fracture depth, and exact rig placement before drilling.

## Key Engineering Highlights

* **Database-Driven Persistence & Profiles:** Flyway versioned migrations (`V1__init_schema.sql`, `V2__add_spatial_and_alert_tables.sql`) with `ddl-auto=validate` and a unique `(station_id, recorded_at)` constraint. Startup reads directly from PostgreSQL/Neon (`StartupAlertSync` reconciles alerts if empty) with zero CSV startup dependencies. Spring profiles separate `neon`, `docker`, `prod`, and offline H2 `test`.

* **Native PostGIS Spatial Indexing:** Station coordinates sync automatically via a PostgreSQL trigger into `GEOGRAPHY(Point, 4326)` with a **GiST** index, powering millisecond `ST_DWithin` radius queries (sorted by `distanceKm`) and `ST_MakeEnvelope` bounding-box queries, with a Haversine fallback for H2 tests.

* **Rolling-Window Anomaly Engine & Persisted Alerts:** Configurable rules (`groundwater.anomaly.*`) detect `CRITICAL_THRESHOLD`, `WARNING_THRESHOLD`, `SUDDEN_DROP`, `STALE_SENSOR`, and `TELEMETRY_GAP`. Alerts persist in `anomaly_alerts` across `OPEN` → `ACKNOWLEDGED` → `RESOLVED` states and auto-resolve when water levels recover.

* **Transactional Bulk CSV User Upload:** `POST /api/readings/import` supports `multipart/form-data` and raw `text/csv` with `dryRun`, `atomic=true` (all-or-nothing rollback returning HTTP `422` with per-row errors) vs. `atomic=false` (per-row `REQUIRES_NEW` commits), and duplicate skipping.

* **Java 21 Virtual Thread Sensor Simulator & WebSocket STOMP:** A toggleable background simulator spawns virtual threads per station tick to emit realistic depth drift, drawdown spikes, and simulated dropped sensors through the same ingestion + alert pipeline, broadcasting committed events to `/topic/readings` and `/topic/alerts`.

* **Resilient In-Process Geo Enrichment:** `bore-analysis-service` fans out OpenTopoData, Open-Meteo, and Overpass calls concurrently on Java 21 virtual threads, protected by Resilience4j circuit breakers and Caffeine caching (`geoTiles`, 30-minute TTL, degraded responses uncached).

* **Standardized RFC 7807 Errors:** Centralized `@RestControllerAdvice` returns `ProblemDetail` payloads for `400`, `404`, and `409` responses with `X-Request-Id` correlation.

* **Interactive 3D Globe & Live Ops UI:** Includes polygon **Draw Land Boundary** scanning (numbered corners, boundary outline, polygon-clipped heatmap), live STOMP updates with anomaly status halos on the globe, a 4-tab **Live Ops** panel (Alerts, Simulator, CSV Import, PostGIS Search), and reload-persistent filter/station state.

## Quick Start

### Prerequisites

* Java 21+ and Maven 3.9+

* Node.js 20+

* PostgreSQL/PostGIS database (Neon with `.env` configured for `NEON_DATABASE_URL`, `NEON_DIRECT_DATABASE_URL`, `NEON_DATABASE_USERNAME`, `NEON_DATABASE_PASSWORD`, or local Docker PostGIS)

### Option 1: Local Development with Neon (Windows PowerShell)

Run each service in its own PowerShell terminal from the repository root:

```powershell
# Terminal 1 — telemetry-service (port 8081, Neon profile)
mvn -pl telemetry-service spring-boot:run "-Dspring-boot.run.profiles=neon"

# Terminal 2 — bore-analysis-service (port 8083)
$env:APP_TELEMETRY_BASE_URL = "http://localhost:8081"
mvn -pl bore-analysis-service spring-boot:run

# Terminal 3 — frontend (port 5173)
Set-Location .\frontend
npm.cmd ci
npm.cmd run dev
```

Open `http://localhost:5173`. Vite proxies `/api/bore-points` and `/api/geo` to `localhost:8083`, and `/api` + `/ws` to `localhost:8081`.

### Option 2: Full Backend Stack with Docker Compose

```bash
docker compose up --build -d
```

Then start the React frontend in dev mode:

```bash
cd frontend
npm ci
npm run dev
```

## API & WebSocket Reference

Locally, Vite proxies requests from `http://localhost:5173` to the appropriate service; in production, the frontend targets `VITE_API_BASE` (`telemetry-service`) and `VITE_BORE_API_BASE` (`bore-analysis-service`) directly with CORS enabled.

### Stations & PostGIS Spatial Search (`telemetry-service` · `8081`)

* `GET /api/stations?basin={name}` — List monitoring stations with latest reading

* `GET /api/stations/{id}` — Station metadata and full chronological reading history

* `GET /api/stations/basins` — River basin summaries

* `GET /api/stations/search?lat={lat}&lon={lon}&radiusKm={km}&basin={name}` — PostGIS `ST_DWithin` radius search sorted by `distanceKm`

* `GET /api/stations/search?minLat=...&maxLat=...&minLon=...&maxLon=...&basin={name}` — PostGIS `ST_MakeEnvelope` bounding-box search

### Readings & Bulk CSV Import (`telemetry-service` · `8081`)

* `GET /api/readings/recent` — 20 most recent readings across the network

* `POST /api/stations/{id}/readings` — Log a single reading (`409 Conflict` on duplicate timestamp)

* `POST /api/readings/import?dryRun=false&atomic=true&skipDuplicates=true` — Bulk CSV import (`text/csv` or `multipart/form-data` with `file`)

### Anomalies & Persisted Alerts (`telemetry-service` · `8081`)

* `GET /api/anomalies?basin=...&type=...&severity=...&windowDays=14` — Live rolling-window anomaly scan

* `GET /api/stations/{id}/anomalies` — Anomalies for a single station

* `GET /api/alerts?status=OPEN&severity=CRITICAL&basin=...` — List persisted alerts

* `POST /api/alerts/sync` — Reconcile network-wide alerts

* `PATCH /api/alerts/{id}/acknowledge` — Transition `OPEN` → `ACKNOWLEDGED` (`{"acknowledgedBy":"operator"}`)

* `PATCH /api/alerts/{id}/resolve` — Transition `OPEN` / `ACKNOWLEDGED` → `RESOLVED`

### Virtual Thread Simulator (`telemetry-service` · `8081`)

* `GET /api/simulator/status` — Current state, interval, batch size, and counters

* `POST /api/simulator/start` — Start background virtual-thread stream

* `POST /api/simulator/stop` — Stop background stream

* `PATCH /api/simulator/speed` — Update `intervalMs`, `batchSize`, `spikeProbability`, `dropProbability`

* `POST /api/simulator/tick` — Trigger a single simulation burst immediately

### Borewell Suitability & Geo Enrichment (`bore-analysis-service` · `8083`)

* `POST /api/bore-points/detect` — Score a bounding box or drawn land-boundary `polygon` (`[lat, lon][]`) with optional `precisionMeters` (`1`, `5`, `10`) and return top candidate zones + heatmap cells

* `GET /api/geo/enrich?minLat=...&maxLat=...&minLon=...&maxLon=...` — Fetch cached SRTM30m elevation, OSM Overpass surface water, and Open-Meteo ERA5 climate recharge

### WebSocket STOMP Topics (`telemetry-service` · `8081`)

* **Endpoint:** `ws://localhost:8081/ws` (proxied via Vite at `/ws`, or `wss://<telemetry-host>/ws` in production; SockJS fallback at `/ws-sockjs`)

* `/topic/readings` — Live `ReadingEventDto` frames broadcast after DB commit

* `/topic/alerts` — Live `AnomalyAlertDto` frames on alert creation, escalation, acknowledgement, and resolution

### Operations & Health (Both Services)

* `GET /actuator/health`, `GET /actuator/info`, `GET /actuator/metrics` (plus `/actuator/caches` on `bore-analysis-service`)

## Testing & CI

GitHub Actions (`.github/workflows/ci.yml`) runs build and verification only (no automated deployment) on every push and pull request to `main` / `master`:

* **`backend` (Java 21 + Maven):** Compiles and packages both `telemetry-service` and `bore-analysis-service` and runs `bore-analysis-service` tests.

* **`frontend` (Node 20 + Vite):** Installs dependencies and builds the production React/TypeScript bundle.

* **`docker-check` (Docker Buildx, `push: false`):** Verifies both `telemetry-service/Dockerfile` and `bore-analysis-service/Dockerfile` build cleanly from the repository root.