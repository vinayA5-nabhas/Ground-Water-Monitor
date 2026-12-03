# AquaGlobe — Groundwater Geo-Telemetry Platform

A production-grade **Java 21 / Spring Boot 3** microservices platform and **React + MapLibre GL JS** 3D globe dashboard for groundwater monitoring, geospatial screening, real-time anomaly detection, and borewell suitability analysis.

---

## Architecture Overview

| Service / Module | Port | Responsibility |
| :--- | :---: | :--- |
| **`discovery-server`** | `8761` | Netflix Eureka service registry + Spring Boot Actuator |
| **`api-gateway`** | `8080` | Spring Cloud Gateway (WebMVC) routing & request-ID logging |
| **`telemetry-service`** | `8081` | PostgreSQL 16 + PostGIS persistence, Flyway migrations, spatial search, rolling-window anomaly engine, bulk CSV import, persisted alert lifecycle, Java 21 Virtual Thread sensor simulator, and STOMP WebSockets |
| **`geo-enrichment-service`** | `8082` | External geospatial enrichment (SRTM 30m elevation, OSM Overpass surface water, Open-Meteo rainfall & soil moisture) |
| **`bore-analysis-service`** | `8083` | Multi-factor borewell suitability engine (IDW telemetry, terrain slope, surface water proximity, climate recharge) with polygon boundary clipping |
| **`frontend`** | `5173` | React + TypeScript + Vite 3D globe UI (`maplibre-gl`), land-boundary drawing, live STOMP WebSocket stream, and **Live Ops** dashboard |
| **`postgis`** | `5432` | `postgis/postgis:16-3.4` with `GEOGRAPHY(Point, 4326)` + GiST spatial index |

---

## Key Engineering Highlights

* **Zero-Data-Loss Persistence & Profiles:** Flyway versioned migrations (`V1__init_schema.sql`, `V2__add_spatial_and_alert_tables.sql`) with `ddl-auto=validate`, unique `(station_id, recorded_at)` constraint, and idempotent startup seeding (`25` stations, `238` readings). Spring profiles keep fast offline H2 tests (`test`) separate from PostgreSQL + PostGIS (`default`, `docker`, `prod`).
* **Native PostGIS Spatial Indexing:** Station coordinates sync automatically via a PostgreSQL trigger into `GEOGRAPHY(Point, 4326)` with a **GiST** index, powering millisecond `ST_DWithin` radius queries (sorted by `distanceKm`) and `ST_MakeEnvelope` bounding-box queries, with a Haversine fallback for H2 tests.
* **Rolling-Window Anomaly Engine & Persisted Alerts:** Configurable rules (`groundwater.anomaly.*`) detect `CRITICAL_THRESHOLD`, `WARNING_THRESHOLD`, `SUDDEN_DROP`, `STALE_SENSOR`, and `TELEMETRY_GAP`. Alerts persist in `anomaly_alerts` across `OPEN` → `ACKNOWLEDGED` → `RESOLVED` states and auto-resolve when water levels recover.
* **Transactional Bulk CSV Ingestion:** `POST /api/readings/import` supports `multipart/form-data` and raw `text/csv` with `dryRun`, `atomic=true` (all-or-nothing rollback returning HTTP `422` with per-row errors) vs. `atomic=false` (per-row `REQUIRES_NEW` commits), and duplicate skipping.
* **Java 21 Virtual Thread Sensor Simulator & WebSocket STOMP:** A toggleable background simulator spawns virtual threads per station tick to emit realistic depth drift, drawdown spikes, and simulated dropped sensors through the same ingestion + alert pipeline, broadcasting committed events to `/topic/readings` and `/topic/alerts`.
* **Standardized RFC 7807 Errors:** Centralized `@RestControllerAdvice` returns `ProblemDetail` payloads for `400`, `404`, and `409` responses with `requestId` correlation.
* **Interactive 3D Globe & Live Ops UI:** Includes polygon **Draw Land Boundary** scanning (numbered corners, boundary outline, polygon-clipped heatmap), live STOMP updates with anomaly status halos on the globe, a 4-tab **Live Ops** panel (Alerts, Simulator, CSV Import, PostGIS Search), and reload-persistent filter/station state.

---

## Quick Start

### Option 1: Full Stack with Docker Compose

```bash
docker compose up --build -d
```

Then start the React frontend in dev mode:

```bash
cd frontend
npm ci
npm run dev
```

Open `http://localhost:5173`.

### Option 2: Local Development (PostGIS in Docker + Local Maven Services)

1. **Start PostGIS:**
   ```bash
   docker compose up -d postgis
   ```
2. **Start backend services** (in separate terminals, starting with `discovery-server`):
   ```bash
   mvn -pl discovery-server spring-boot:run
   mvn -pl telemetry-service spring-boot:run
   mvn -pl geo-enrichment-service spring-boot:run
   mvn -pl bore-analysis-service spring-boot:run
   mvn -pl api-gateway spring-boot:run
   ```
3. **Start the frontend:**
   ```bash
   cd frontend
   npm ci
   npm run dev
   ```

---

## API & WebSocket Reference

All REST endpoints are accessible through `api-gateway` (`http://localhost:8080`) or directly on each service port.

### Stations & PostGIS Spatial Search (`telemetry-service`)
* `GET /api/stations?basin={name}` — List monitoring stations with latest reading
* `GET /api/stations/{id}` — Station metadata and full chronological reading history
* `GET /api/stations/basins` — River basin summaries
* `GET /api/stations/search?lat={lat}&lon={lon}&radiusKm={km}&basin={name}` — PostGIS `ST_DWithin` radius search sorted by `distanceKm`
* `GET /api/stations/search?minLat=...&maxLat=...&minLon=...&maxLon=...&basin={name}` — PostGIS `ST_MakeEnvelope` bounding-box search

### Readings & Bulk CSV Import (`telemetry-service`)
* `GET /api/readings/recent` — 20 most recent readings across the network
* `POST /api/stations/{id}/readings` — Log a single reading (`409 Conflict` on duplicate timestamp)
* `POST /api/readings/import?dryRun=false&atomic=true&skipDuplicates=true` — Bulk CSV import (`text/csv` or `multipart/form-data` with `file`)

### Anomalies & Persisted Alerts (`telemetry-service`)
* `GET /api/anomalies?basin=...&type=...&severity=...&windowDays=14` — Live rolling-window anomaly scan
* `GET /api/stations/{id}/anomalies` — Anomalies for a single station
* `GET /api/alerts?status=OPEN&severity=CRITICAL&basin=...` — List persisted alerts
* `POST /api/alerts/sync` — Reconcile network-wide alerts
* `PATCH /api/alerts/{id}/acknowledge` — Transition `OPEN` → `ACKNOWLEDGED` (`{"acknowledgedBy":"operator"}`)
* `PATCH /api/alerts/{id}/resolve` — Transition `OPEN` / `ACKNOWLEDGED` → `RESOLVED`

### Virtual Thread Simulator (`telemetry-service`)
* `GET /api/simulator/status` — Current state, interval, batch size, and counters
* `POST /api/simulator/start` — Start background virtual-thread stream
* `POST /api/simulator/stop` — Stop background stream
* `PATCH /api/simulator/speed` — Update `intervalMs`, `batchSize`, `spikeProbability`, `dropProbability`
* `POST /api/simulator/tick` — Trigger a single simulation burst immediately

### Borewell Suitability Analysis (`bore-analysis-service`)
* `POST /api/bore-points/detect` — Score a bounding box or drawn land-boundary `polygon` (`[lat, lon][]`) and return top candidate zones + heatmap cells

### WebSocket STOMP Topics (`telemetry-service`)
* **Endpoint:** `ws://localhost:8081/ws` (proxied via Vite at `/ws`, SockJS fallback at `/ws-sockjs`)
* `/topic/readings` — Live `ReadingEventDto` frames broadcast after DB commit
* `/topic/alerts` — Live `AnomalyAlertDto` frames on alert creation, escalation, acknowledgement, and resolution

### Operations & Health (All 5 Services)
* `GET /actuator/health`, `GET /actuator/info`, `GET /actuator/metrics`

---

## Testing & CI

GitHub Actions (`.github/workflows/ci.yml`) runs both backend and frontend verification on every push and pull request:

```bash
# Backend build & all 21 JUnit / MockMvc / STOMP integration tests (offline H2 test profile)
mvn -B clean verify

# Frontend lint, TypeScript check, and production bundle
cd frontend
npm run lint
npm run build
```