/*
 * Checks for the helpers and the rendered markup of the main components.
 * Run from the frontend folder:
 *   mkdir -p .tmp && npx esbuild scripts/render-checks.tsx --bundle --platform=node --format=cjs \
 *     --jsx=automatic --loader:.css=empty --define:import.meta.env.DEV=false \
 *     --banner:js="globalThis.localStorage={getItem:()=>null,setItem(){}};" \
 *     --outfile=.tmp/render-checks.cjs && NODE_PATH=$PWD/node_modules node .tmp/render-checks.cjs
 */
import { renderToStaticMarkup } from "react-dom/server";
import villageFile from "../public/data/village-wells.json";
import { BorePanel } from "../src/components/BorePanel";
import { BoundaryBanner } from "../src/components/BoundaryBanner";
import { StationCard } from "../src/components/StationCard";
import { ZoneDialog } from "../src/components/ZoneDialog";
import {
  boxAroundPoint,
  cellSizeMeters,
  circlePolygon,
  depthClass,
  destinationPoint,
  escapeHtml,
  formatArea,
  formatCoords,
  formatDistance,
  formatDms,
  googleDirectionsUrl,
  googleSearchUrl,
  haversineM,
  levelStatus,
  nearestPoint,
  newestFirst,
  pointInPolygon,
  polygonAreaSqM,
  polygonBounds,
} from "../src/domain";
import { accuracyVerdict, describeGeoError } from "../src/location";
import type { BoreAnalysisResponse, Reading, StationDetail, VillageWell } from "../src/types";

let failures = 0;
function check(name: string, ok: boolean, detail = "") {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : `  -> ${detail}`}`);
  if (!ok) failures++;
}
const near = (actual: number, expected: number, tolerance: number) =>
  Math.abs(actual - expected) <= Math.abs(expected) * tolerance;
const noop = () => {};
const asyncNoop = async () => {};
const villages = villageFile.wells as VillageWell[];

// ---------- Station card (oldest-first API order, as the backend returns it) ----------
const st01Readings: Reading[] = Array.from({ length: 10 }, (_, i) => ({
  id: i + 1,
  waterLevelMeters: Number((9.6 + i * 0.12).toFixed(2)),
  source: "SEED",
  recordedAt: `2026-11-${String(9 + i).padStart(2, "0")}T06:00:00Z`,
}));
const st01: StationDetail = {
  station: {
    id: 1, stationCode: "ST-01", name: "Secunderabad North Borewell", basin: "Musi",
    latitude: 17.44, longitude: 78.498, wellDepthMeters: 45,
    warningThresholdMeters: 16, criticalThresholdMeters: 22, latestWaterLevelMeters: 10.68,
  },
  readings: st01Readings,
};
const card = renderToStaticMarkup(<StationCard detail={st01} onClose={noop} onRefresh={asyncNoop} />);
check("Latest is the newest reading (10.68 m), not the oldest (9.6 m)",
  card.includes("<strong>10.68 m</strong>") && !card.includes("<strong>9.6 m</strong>"));
check("ST-01 is Normal (10.68 is below warning 16)", card.includes("status-normal"));
check("Recent readings list is newest first",
  card.indexOf("10.68 m <small>") > 0 && card.indexOf("10.68 m <small>") < card.indexOf("9.6 m <small>"));
const st12: StationDetail = {
  station: {
    id: 12, stationCode: "ST-12", name: "Gadwal Dryland Piezometer", basin: "Krishna",
    latitude: 16.233, longitude: 77.805, wellDepthMeters: 65,
    warningThresholdMeters: 19, criticalThresholdMeters: 25, latestWaterLevelMeters: 26.5,
  },
  readings: [{ id: 99, waterLevelMeters: 26.5, source: "SEED", recordedAt: "2026-11-18T06:00:00Z" }],
};
check("ST-12 (26.5 m, critical 25) is flagged Critical",
  renderToStaticMarkup(<StationCard detail={st12} onClose={noop} onRefresh={asyncNoop} />).includes("status-critical"));
const empty: StationDetail = { ...st12, readings: [], station: { ...st12.station, latestWaterLevelMeters: undefined } };
const emptyHtml = renderToStaticMarkup(<StationCard detail={empty} onClose={noop} onRefresh={asyncNoop} />);
check("No readings shows 'No data' and a dash, never an invented level",
  emptyHtml.includes("status-no_data") && emptyHtml.includes("<strong>—</strong>"));
check("levelStatus: exactly at warning is WARNING", levelStatus(16, 16, 22) === "WARNING");
check("levelStatus: just below warning is NORMAL", levelStatus(15.99, 16, 22) === "NORMAL");
check("levelStatus: exactly at critical is CRITICAL", levelStatus(22, 16, 22) === "CRITICAL");
check("levelStatus: missing or NaN level is NO_DATA",
  levelStatus(null, 16, 22) === "NO_DATA" && levelStatus(Number.NaN, 16, 22) === "NO_DATA");
const shuffled: Reading[] = [st01Readings[3], { waterLevelMeters: 1, recordedAt: "not-a-date" }, st01Readings[9]];
const sorted = newestFirst(shuffled);
check("newestFirst: latest first, unparseable timestamps last",
  sorted[0].recordedAt === st01Readings[9].recordedAt && sorted[sorted.length - 1].recordedAt === "not-a-date");

// ---------- Scan result used by the panel and popup ----------
const analysis: BoreAnalysisResponse = {
  minLat: 17.4, maxLat: 17.5, minLon: 78.4, maxLon: 78.5, cellLatStep: 0.0182, cellLonStep: 0.0182,
  elapsedMs: 412, stationsEvaluated: 3,
  dataSourcesUsed: ["Telemetry Piezometer Network (IDW)", "OpenTopoData SRTM 30m Elevation"],
  fieldAdvisory: "Verify with VES survey.",
  recommendations: [{
    rank: 1, lat: 17.45, lon: 78.45, targetRadiusMeters: 180, suitabilityScore: 71.4, grade: "GOOD",
    confidence: "MEDIUM", estimatedWaterDepthMeters: 11.2, elevationMeters: 540, nearestWaterBody: null,
    nearestWaterKm: null, nearestStationCode: "ST-01", nearestStationKm: 2.1,
    factors: { telemetryScore: 66.5, terrainScore: null, surfaceWaterScore: 88, climateScore: 74.2 },
    reasons: ["Est. depth 11.2m near ST-01 (2.1 km)", "365-day recharge score 74/100"],
  }],
  heatmapCells: [],
};
const panelProps = {
  detectMode: false, boundaryMode: false, scanning: false, locating: false, error: null,
  analysis, panelOpen: true, boundaryAreaSqM: null, fix: null, locateError: null, fixVillage: null,
  showVillages: true, onToggleDetectMode: noop, onToggleBoundary: noop, onLocate: noop, onScanHere: noop,
  onToggleVillages: noop, onClearScan: noop, onOpenPanel: noop, onClosePanel: noop, onOpenZone: noop,
};
const bore = renderToStaticMarkup(<BorePanel {...panelProps} />);
const buttons = bore.match(/<button[\s\S]*?<\/button>/g) ?? [];
check("No block-level elements inside any <button> (valid HTML)",
  buttons.every((b) => !/<(div|ul|ol|p|dl)[\s>]/.test(b)));
check("Zone grade and score rendered", bore.includes("Zone #1 · GOOD") && bore.includes("71.4/100"));
check("One factor bar per available factor (terrain is missing)",
  (bore.match(/factor-fill/g) ?? []).length === 3 && bore.includes("no data"));
check("Scale legend uses the grade thresholds", bore.includes("Excellent 78+") && bore.includes("Moderate 46+"));
check("Subtitle reports stations with readings", bore.includes("3 telemetry stations with readings"));
check("Toolbar offers boundary, locate and village controls",
  bore.includes("Draw land boundary") && bore.includes("Locate me") && bore.includes("Hide village wells"));

const withFix = renderToStaticMarkup(
  <BorePanel {...panelProps} analysis={null} fix={{ lat: 17.4399, lon: 78.4983, accuracyM: 12, takenAt: 0 }}
    fixVillage={{ name: "Alwal Village", distanceM: 1180, depthM: 8.4, yieldLps: 4.2 }} />
);
check("Location section shows accuracy and its rating", withFix.includes("Accuracy ±12 m · Good"));
check("Location section names the nearest village well, marked unverified",
  withFix.includes("Alwal Village") && withFix.includes("1.2 km") && withFix.includes("(unverified)"));
check("Location section offers a 500 m scan and a Google Maps link",
  withFix.includes("Scan 500 m box around me") && withFix.includes("google.com/maps"));
check("Land area is shown when a boundary was scanned",
  renderToStaticMarkup(<BorePanel {...panelProps} boundaryAreaSqM={4046.8564224} />).includes("Land area: <strong>1.00 acres (0.40 ha)</strong>"));

// ---------- Zone popup ----------
const zone = analysis.recommendations[0];
const popup = renderToStaticMarkup(
  <ZoneDialog zone={zone} analysis={analysis} villages={villages} onClose={noop} onShowOnGlobe={noop} />
);
check("Popup shows decimal and degree coordinates",
  popup.includes("17.45000, 78.45000") && popup.includes("17°27′00.0″N"));
const escapeAttr = (s: string) => s.replace(/&/g, "&amp;");
check("Popup links to Google Maps search and directions",
  popup.includes(`href="${escapeAttr(googleSearchUrl(17.45, 78.45))}"`) &&
  popup.includes(`href="${escapeAttr(googleDirectionsUrl(17.45, 78.45))}"`));
check("Popup links open in a new tab safely",
  (popup.match(/target="_blank" rel="noopener noreferrer"/g) ?? []).length === 2);
check("Popup states the cell size and the precision caveat",
  popup.includes("best-scoring scan cell") && popup.includes("east–west by"));
check("Popup shows the estimated depth with its label", popup.includes("Depth to water (estimated)") && popup.includes("11.2 m"));
check("Popup names the nearest village well and marks it unverified",
  popup.includes("Nearest village well") && popup.includes("unverified"));
check("Popup with no zone renders no links",
  !renderToStaticMarkup(<ZoneDialog zone={null} analysis={null} villages={[]} onClose={noop} onShowOnGlobe={noop} />)
    .includes("google.com/maps"));

// ---------- Boundary banner ----------
const banner2 = renderToStaticMarkup(
  <BoundaryBanner corners={2} areaSqM={null} scanning={false} onUndo={noop} onAnalyse={noop} onCancel={noop} />
);
const banner4 = renderToStaticMarkup(
  <BoundaryBanner corners={4} areaSqM={12345} scanning={false} onUndo={noop} onAnalyse={noop} onCancel={noop} />
);
check("Analyse is disabled with fewer than three corners", /disabled=""[^>]*>Analyse boundary/.test(banner2));
check("Analyse is enabled with four corners", !/disabled=""[^>]*>Analyse boundary/.test(banner4));
check("Banner shows the live area once there are corners", banner4.includes("Area so far: "));

// ---------- Geometry ----------
const flatArea = (d: number, lat: number) => {
  const R = 6378137;
  const rad = (x: number) => (x * Math.PI) / 180;
  return rad(d) * R * (rad(d) * R * Math.cos(rad(lat)));
};
const eq = [[0, 0], [0, 1], [1, 1], [1, 0]] as [number, number][];
check("Polygon area: 1° × 1° at the equator is about 1.2392e10 m²",
  near(polygonAreaSqM(eq), 1.2392e10, 0.005), String(polygonAreaSqM(eq)));
const hyd = [[17.44, 78.5], [17.44, 78.6], [17.54, 78.6], [17.54, 78.5]] as [number, number][];
check("Polygon area: 0.1° × 0.1° near Hyderabad matches the flat-earth reference",
  near(polygonAreaSqM(hyd), flatArea(0.1, 17.49), 0.005), `${polygonAreaSqM(hyd)} vs ${flatArea(0.1, 17.49)}`);
check("Polygon area does not depend on corner order",
  near(polygonAreaSqM([...hyd].reverse()), polygonAreaSqM(hyd), 1e-9));
check("Triangle is half the square it sits in",
  near(polygonAreaSqM([[17.44, 78.5], [17.44, 78.6], [17.54, 78.6]]), polygonAreaSqM(hyd) / 2, 0.005));
check("formatArea: 1 acre reads as 1.00 acres (0.40 ha)", formatArea(4046.8564224) === "1.00 acres (0.40 ha)",
  formatArea(4046.8564224));
check("formatArea: tiny areas stay in square metres", formatArea(100) === "100 m²", formatArea(100));
check("formatArea: large areas drop to one decimal place", formatArea(50 * 4046.8564224).startsWith("50.0 acres"),
  formatArea(50 * 4046.8564224));
check("Polygon bounds cover all corners", JSON.stringify(polygonBounds(hyd)) ===
  JSON.stringify({ minLat: 17.44, maxLat: 17.54, minLon: 78.5, maxLon: 78.6 }));
check("pointInPolygon: centre of a square is inside", pointInPolygon(0.5, 0.5, eq));
check("pointInPolygon: a point outside the square is not", !pointInPolygon(1.5, 0.5, eq));
const uShape: [number, number][] = [[0, 0], [3, 0], [3, 3], [2, 3], [2, 1], [1, 1], [1, 3], [0, 3]];
// In (lat, lon) space the open notch is lat 1..2, lon 1..3; the band below it spans the full width.
check("pointInPolygon: the open notch of a U shape is outside", !pointInPolygon(1.5, 2, uShape));
check("pointInPolygon: the band below the notch is inside", pointInPolygon(0.5, 2, uShape));
check("pointInPolygon: the arm above the notch is inside", pointInPolygon(2.5, 1.5, uShape));
check("haversineM: 0.01° of latitude is about 1112 m", near(haversineM(17.44, 78.5, 17.45, 78.5), 1112, 0.01),
  String(haversineM(17.44, 78.5, 17.45, 78.5)));
const far = destinationPoint(17.44, 78.5, 1000, 73);
check("destinationPoint: 1 km out and back is 1 km", near(haversineM(17.44, 78.5, far[0], far[1]), 1000, 0.001),
  String(haversineM(17.44, 78.5, far[0], far[1])));
const ring = circlePolygon(17.44, 78.5, 150, 64);
const worst = Math.max(...ring.map(([la, lo]) => Math.abs(haversineM(17.44, 78.5, la, lo) - 150)));
check("circlePolygon: every vertex is 150 m from the centre (within 0.5 m)", worst < 0.5, String(worst));
const box = boxAroundPoint(17.44, 78.5, 250);
check("boxAroundPoint 250: the box is 500 m across", near(haversineM(17.44, box.minLon, 17.44, box.maxLon), 500, 0.01),
  String(haversineM(17.44, box.minLon, 17.44, box.maxLon)));
check("nearestPoint returns the closest village", nearestPoint(17.5, 78.508, [
  { lat: 17.6, lon: 78.5 }, { lat: 17.501, lon: 78.508 },
])?.item.lat === 17.501);
check("formatDistance: under 1 km in metres, above in kilometres",
  formatDistance(850) === "850 m" && formatDistance(1500) === "1.5 km");
check("depthClass bands", depthClass(8.4) === "shallow" && depthClass(15) === "moderate" && depthClass(22) === "deep");
check("escapeHtml neutralises markup",
  escapeHtml(`<b>&'"</b>`) === "&lt;b&gt;&amp;&#39;&quot;&lt;/b&gt;");

// ---------- Location ----------
check("accuracyVerdict: 8 m is excellent", accuracyVerdict(8).level === "excellent");
check("accuracyVerdict: 25 m is good", accuracyVerdict(25).level === "good");
check("accuracyVerdict: 80 m is fair", accuracyVerdict(80).level === "fair");
check("accuracyVerdict: 400 m is poor (not capped)", accuracyVerdict(400).level === "poor");
check("describeGeoError: permission denied", describeGeoError({ code: 1 }).includes("permission"));
check("describeGeoError: position unavailable", describeGeoError({ code: 2 }).includes("GPS"));
check("describeGeoError: timeout", describeGeoError({ code: 3 }).includes("No position fix yet"));

// ---------- Coordinates and cell size ----------
check("Decimal coordinates use 5 places", formatCoords(17.45, 78.45) === "17.45000, 78.45000");
check("DMS for 17.45 N, 78.45 E", formatDms(17.45, "N", "S") === "17°27′00.0″N" && formatDms(78.45, "E", "W") === "78°27′00.0″E");
check("DMS for a southern, western value", formatDms(-12.5, "N", "S") === "12°30′00.0″S");
check("DMS never prints 60 seconds or 60 minutes", formatDms(17.99999999, "N", "S") === "18°00′00.0″N");
check("Cell size: north-south follows the lat step", cellSizeMeters(0.0182, 0.0182, 17.45).northSouthM === Math.round(0.0182 * 111320));
check("Cell size: east-west is shorter at this latitude",
  cellSizeMeters(0.0182, 0.0182, 17.45).eastWestM < cellSizeMeters(0.0182, 0.0182, 17.45).northSouthM);

// ---------- Village well data ----------
check("Village data has 117 wells", villages.length === 117, String(villages.length));
check("Village data: every well is inside the Telangana box",
  villages.every((w) => w.lat >= 15.8 && w.lat <= 19.95 && w.lon >= 77.15 && w.lon <= 81.35));
check("Village data: depths and yields are positive numbers",
  villages.every((w) => w.depthM > 0 && w.yieldLps > 0 && w.preMonsoonDepthM > 0));
check("Village data: ids are unique", new Set(villages.map((w) => w.id)).size === villages.length);
check("Village data states it is unverified", /not been checked/.test(villageFile.sourceNote));

console.log(failures === 0 ? "\nALL CHECKS PASSED" : `\n${failures} CHECK(S) FAILED`);
process.exit(failures === 0 ? 0 : 1);
