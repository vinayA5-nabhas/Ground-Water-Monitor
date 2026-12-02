# Groundwater platform: optimisation, accuracy and UI pass

## Bugs fixed

| Area | Problem | Fix |
|---|---|---|
| Station card | "Latest" showed the **oldest** reading (ST-01 showed 9.60 m; the newest is 10.68 m). "Recent readings" listed the oldest ten. | Readings are sorted newest-first in the component, so the order no longer depends on the API. |
| Station card | No threshold status. ST-12 (26.5 m) is above its critical level (25 m), and nothing on screen flagged it. | Status badge (Normal / Warning / Critical / No data) computed from the station's thresholds. |
| Bore scoring | The slope factor used one box-wide average, so it added the same amount to every cell and could never change the ranking. | Slope is computed per cell from the interpolated elevation surface. |
| Bore scoring | Stations with no readings were given a fabricated depth (45% of well depth) and used in the model. | They are excluded and counted separately. Nothing is invented. |
| Bore scoring | Stability compared "3 array positions back". ST-19 has a 6-day gap, so its window was not 3 days. | Stability compares against the last reading at or before 3 days earlier. Identical for daily data. |
| Bore scoring | The water-distance score dropped 28 points at 150 m from water (68 to 96). | Continuous ramp, so cells just inside and outside the line score alike. |
| Geo | Elevation sampled on a 5x5 grid: about 40 km between samples on a full-size box. | 10x10 grid, the maximum OpenTopoData accepts per request. |
| Geo | Missing elevation samples became 0 m, which created false slopes. | Kept as NaN and skipped in slope calculations. |
| Geo | Degraded upstream responses (any fallback) were cached for 30 minutes. | `@Cacheable(unless = ...)` skips caching degraded responses. |
| Telemetry | Readings were accepted if NaN, deeper than the well, or dated in the future. | Rejected with a clear message. Messages are returned to the client. |
| Bore API | NaN coordinates passed the range checks, because every comparison with NaN is false. | Rejected explicitly. |
| Drawer | The closed drawer could still receive keyboard focus. | `inert` removes it from the tab order. |
| Search | A failed place search showed nothing. | Error message shown in the dropdown. Escape closes it. |
| Zone cards | Block elements (`div`, `ul`) were nested inside `<button>`, which is invalid HTML. | Restructured. |
| Startup | `soundFx` read `localStorage` at import time, which throws where storage is blocked. | Guarded. |

## Performance

- **Station list:** one query for all latest readings, replacing one query per station. For 25 stations that is 26 queries reduced to 2. The recent-readings query also fetches its station in the same query.
- **Bore scan:** the `RestClient` is built once instead of per request. Stations with no latest reading skip their history call, saving up to 6 requests per scan.
- **Selection box:** the rectangle is updated through the DOM. Previously every pointer move re-rendered the whole globe component.
- **Scans:** a new selection cancels the scan in progress (AbortController), and a stale station response cannot replace a newer one.
- **Oversized boxes** are rejected in the browser before a request is sent.

## UI

- Status badges and a threshold legend on station cards.
- Each candidate zone shows a per-factor breakdown (telemetry, terrain, surface water, rainfall) with "no data" where a factor is missing.
- A score legend whose colours match the grade bands (46 / 62 / 78).
- Mobile layout below 720 px. The app had no media queries before; panels now become full-width sheets under the top bar.
- Visible keyboard focus, reduced-motion support, labelled form fields, and `role="status"` for save and scan messages.
- Page title and description.

## How to verify

```bash
# Backend (requires Maven and JDK 21)
cd groundwater-platform
mvn -q test            # includes the new latest-reading and validation tests

# Frontend
cd frontend
npm install
npm run build          # tsc + vite build
npm run dev

# Render checks for StationCard / BorePanel (no browser needed)
mkdir -p .tmp && npx esbuild scripts/render-checks.tsx --bundle --platform=node --format=cjs --jsx=automatic \
  --loader:.css=empty --banner:js="globalThis.localStorage={getItem:()=>null,setItem(){}};" \
  --outfile=.tmp/render-checks.cjs && node .tmp/render-checks.cjs
```

### What was checked in this pass

- Frontend typecheck (TypeScript 6.0.3, project strict settings): passes.
- Frontend bundle (esbuild, all imports and CSS): passes.
- Render checks: 15/15 pass. The same station check fails on the original code (it shows 9.6 m as the latest value).
- Java: all changed modules compile without new errors. Maven and the Spring jars were not available, so the **tests have not been run**. Please run `mvn test`.

### Not verified here

- **Vite dev/build.** The bundled `node_modules` contain Windows-only native binaries, so Vite could not start in the build environment. Run `npm install` locally first.
- **Visual layout.** No browser was available, so the mobile layout and zone cards have not been seen on screen. Please check them on a phone-sized window.
- **Existing test date.** `ReadingServiceTest` uses a fixed date of 2026-11-19. The new "not in the future" rule compares against the server clock, so this test would fail on a machine whose clock is set before that date.

## Behaviour changes to be aware of

- The telemetry API now returns `400` for readings deeper than the well or dated more than 5 minutes in the future. Previously these were accepted.
- Error responses from telemetry include a `message` field (`server.error.include-message=always`), so the UI can show specific reasons.
- Bore results count only stations with readings in `stationsEvaluated`. The panel label now says "telemetry stations with readings".
- Zone scores can change, because the slope factor and the water-distance cliff are fixed and the elevation grid is denser. Expect the ranking to differ from earlier scans, especially where slope varies.

## Packaging

- Removed from the package: `node_modules` (Windows-only binaries), `target/` (stale build output, including an old static UI), and `frontend/dist` (stale; `npm run build` regenerates it).
- Added: a root `.gitignore`.

## Known issues not changed

- **Telemetry `Dockerfile`** copies only the child `pom.xml`, so the parent POM cannot resolve in a standalone Docker build. Build from the repository root with the telemetry module selected (`mvn -pl telemetry-service -am package`), or change the Docker context. Not changed here because it could not be tested.
- **H2 console** is enabled in the default configuration, and the database is in memory, so data resets on every restart.

## Recommended next steps (accuracy)

1. **Use a real DEM** (for example 30 m SRTM) sampled at the analysis grid resolution, rather than interpolating a 10x10 grid. Interpolated slope is only a regional estimate.
2. **Calibrate weights and grade bands** against outcomes such as successful wells or yield. Today they are heuristics, and the grades imply a calibration that does not exist.
3. **Compute confidence per cell,** from distance to the nearest telemetry station, instead of from global counts.
4. **Use geometry for water bodies.** Overpass `out center` reduces each feature to a point, so a long river can look nearer or farther than it is.
5. **Add reservoir tags** (`landuse=reservoir`, `water=reservoir`). Many Telangana tanks are mapped this way and are currently missed.
6. **Apply the stability window consistently** and check it against the seasonal cycle, not only a 3-day change.
7. **Disable the H2 console outside development** and move to a persistent database.

---

## Round 3: zone details popup and logging

### Zone details popup

Clicking a numbered pin on the map, or a zone card in the panel, opens a popup for that zone:

- **Coordinates** in decimal form (`17.45000, 78.45000`) and in degrees, minutes and seconds (`17°27′00.0″N 78°27′00.0″E`).
- **Copy coordinates** button, with a confirmation message.
- **Open in Google Maps** (a map view of the point) and **Directions** (turn-by-turn from the user's location). On a phone these open the Maps app.
- **Facts behind the score:** estimated depth to water (labelled as interpolated), ground elevation, suggested drilling radius, confidence, nearest telemetry station, nearest water body.
- **Precision note:** the marked point is the centre of the best-scoring scan cell. The size of that cell (for example about 2,000 m by 1,900 m for a 0.0182° cell at 17.45°N) is shown, because the strongest ground can be anywhere inside it.
- **Show on globe** closes the popup and flies the map to the point.

The popup uses the browser's native modal dialog, so Escape closes it, focus stays inside it, and clicking the backdrop closes it.

### Logging

Every service now writes to the console and to a log file, `logs/<service-name>.log`, in the folder the service was started from. Levels are DEBUG for the project's own packages and INFO for the rest.

Log line format:

```
14:03:21.120 INFO  [http-nio-8083-exec-2] [req:3f9a1c2e] c.e.bore.service.BoreAnalysisService - scan done in 412 ms: 3 stations with data, 4 sources, 3 zones
```

`[req:…]` is a request ID. Each request gets one, and it is passed from the gateway to the bore service and from there to the telemetry and geo services. Every log line written while handling that request carries the same ID.

**What is logged, by service:**

- **Every request** (all services): method, path and query, then the status and duration at completion. 4xx responses log at WARN, 5xx at ERROR.
- **Gateway:** every request routed to a service.
- **Telemetry:** every accepted reading (station, level, source, time) and every rejected reading with the values that caused the rejection. The startup line `Seeded 25 monitoring stations and 238 water-level readings` also appears here.
- **Bore analysis:** scan start with the box and grid, each zone's coordinates and score, a summary when the scan finishes, and a WARN for each factor that is skipped because its data is missing. Each outgoing call to telemetry and geo is logged with its status and duration.
- **Geo:** each upstream call (OpenTopoData, Open-Meteo, Overpass) with its duration and result, and a line each time an area is fetched from the upstream APIs. If that line does not appear for a request, the answer came from the cache.
- **Browser:** each API call with its status, duration and request ID, plus popup and scan events.

### Tracing one scan

When a scan fails, the message on screen includes the request ID, for example `Scan error: HTTP 500 (request 3f9a1c2e)`. To find everything that happened during that request, search the log files for the ID.

**Windows (PowerShell), from the `groundwater-platform` folder:**
```powershell
Get-ChildItem -Recurse -Filter *.log | Select-String "3f9a1c2e"
```

**macOS / Linux:**
```bash
grep -r "3f9a1c2e" --include=*.log .
```

### Turning on browser debug output

Debug lines appear automatically in `npm run dev`. To turn them on in any other build, run this in the browser console and reload:

```js
localStorage.setItem("aquaglobe.debug", "1")
```

To turn them off again, run `localStorage.removeItem("aquaglobe.debug")`.

### Files changed in this round

- **Backend, all services:** `logging/RequestLoggingFilter.java` (new), logging settings in each `application.yml` or `application.properties`.
- **Bore analysis:** `logging/MdcSupport.java` and `logging/RequestIdClientInterceptor.java` (new). `BoreAnalysisService`, `BoreAnalysisController`, `ServiceClientConfig` (logging added, request ID forwarded).
- **Geo:** `logging/MdcSupport.java` (new). `ExternalGeoClient` (upstream timing and results), `GeoEnrichmentService` (cache-miss and result logging).
- **Telemetry:** `ReadingService` (accepted and rejected readings logged).
- **Frontend:** `logger.ts` (new), `components/ZoneDialog.tsx` (new), `api.ts` (logged calls, request ID in errors), `domain.ts` (coordinate, DMS, Google Maps and cell-size helpers), `App.tsx` and `BorePanel.tsx` (zone clicks open the popup), `styles.css`.
- **Checks:** `frontend/scripts/render-checks.tsx` now has 30 checks, covering the popup and the coordinate helpers.
- **Git:** `logs/` is ignored.

### Not verified in this round

- **Java:** all changed modules compile without new errors, but no tests have run. Run `mvn test` as before.
- **Popup behaviour in a browser:** the render checks confirm the popup's contents and links. They do not test that the dialog opens, that Escape closes it, or that the clipboard copy works. Please check these by hand.
- **Log output:** I checked the logging configuration files, but have not seen the log files written. Start one service and check that `logs/` appears.

---

## Round 4: land boundary, locate me, village wells and GPS accuracy

Source: the Telangana Groundwater Scanner APK. Where the app already had a feature, it was optimised rather than copied.

### Land boundary (replaces the fixed four-tap idea with a general boundary)

- **Draw land boundary** starts a corner-by-corner outline. Tap each corner (three or more; up to 200), use **Undo**, then **Analyse boundary**.
- The area is shown while drawing and after a scan, in acres and hectares. The formula is corrected: the APK's version reported exactly half the true area (about 14,600 acres where a 0.1° × 0.1° box near Hyderabad is about 29,200).
- The backend scores only the grid cells inside the boundary, so every candidate zone lies inside the land. The request accepts an optional `polygon` of `[lat, lon]` corners (3–200), which must lie inside the scan box.
- A four-corner boundary is just the simplest case.

### Locate me (with honest accuracy)

- **📍 Locate me** keeps watching the device position for up to 20 seconds and keeps the most accurate fix it sees. It stops early once a fix within 15 m arrives.
- The accuracy circle is drawn at its true radius. The APK capped it at 60 m, which hid poor fixes.
- Each fix is rated: Excellent (≤10 m), Good (≤30 m), Fair (≤100 m), Poor (>100 m), with advice on what to do.
- **Scan 500 m box around me** runs the bore scan on a box centred on the fix.
- Permission and GPS errors are explained in plain language.

### Village borewells

- 117 wells from the APK, in `frontend/public/data/village-wells.json`. The file records its source and states that the values have not been checked against an official source.
- Shown on the map, coloured by depth band (shallow under 10 m, moderate 10–20 m, deep over 20 m). The bands are for display only.
- Click a well for its depth, pre-monsoon depth, yield, formation and flow direction.
- The nearest village well is reported for each candidate zone (in its popup) and for your location.
- **Show / Hide village wells** toggles the layer.

### Optimised existing features

- The bore scan skips cells outside a boundary before scoring, so it does less work for small land parcels.
- Scan requests that are too large are rejected in the browser before any network call.
- The API client no longer reads a response body before checking its status.

### Tests

- **Frontend:** 69 render checks pass (`frontend/scripts/render-checks.tsx`). They cover the polygon area against a known square and against a flat-earth reference, the point-in-polygon test on a U-shape, distance and destination maths, circle and box geometry, accuracy ratings, the village data, and the boundary banner.
- **Backend:** the point-in-polygon and corner-conversion methods, copied unchanged from `BoreAnalysisService.java`, pass a harness with the same cases.
- **Not run:** the Spring service and the `mvn test` suite (Maven is not available in the build environment).

### Limits to know about

- **Browser location needs HTTPS or localhost.** Browsers block location on a plain-HTTP address such as a phone on a LAN IP. For a phone, serve the app over HTTPS, or test on localhost.
- **Desktop accuracy is often poor.** Laptops that locate using Wi-Fi commonly report 100 m or more, so the app will rate those fixes Fair or Poor. This is the honest reading.
- **Village well values are unverified.** The popups say so. Check them against the Telangana DWLR or CGWB before relying on them.
- **A boundary is not a legal survey.** Area and position are estimates from the corners you tapped.
- **Scan precision is still the scan cell.** The popup states the cell size. A point is only as precise as the grid cell it sits in.
- **Self-crossing boundaries are not rejected.** An outline that crosses itself still gives an area, so check the outline on the map before analysing.
