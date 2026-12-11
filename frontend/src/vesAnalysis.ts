export interface VesReadingRow {
  abHalfM: number; // Half current-electrode spacing AB/2 (m)
  rhoOhmM: number; // Apparent resistivity rho_a (Ohm-m)
}

export interface VesAnomalyWindow {
  minDepthM: number;
  maxDepthM: number;
  minRhoOhmM: number;
  quality: "PRIME_FRACTURE" | "MODERATE_FRACTURE" | "CLAY_SALINE_CAUTION";
  note: string;
}

export interface VesInterpretation {
  curveType: string;
  weatheredDepthM: number;
  targetMinDepthM: number | null;
  targetMaxDepthM: number | null;
  minApparentRho: number;
  maxApparentRho: number;
  vesScore: number;
  combinedScore: number;
  verdict: "RECOMMENDED" | "PROCEED_WITH_CAUTION" | "DO_NOT_DRILL";
  verdictLabel: string;
  summary: string;
  anomalies: VesAnomalyWindow[];
}

export interface SavedVesSurvey {
  pinKey: string;
  lat: number;
  lon: number;
  rank: number;
  gisScore: number;
  updatedAt: string;
  readings: VesReadingRow[];
  result: VesInterpretation;
}

export interface VesPreset {
  id: string;
  label: string;
  description: string;
  readings: VesReadingRow[];
}

export const VES_PRESETS: VesPreset[] = [
  {
    id: "telangana-fractured-good",
    label: "Weathered + Fractured Granite (Good)",
    description: "Classic HK curve: moist weathered zone + deep fracture pocket at ~35–55 m",
    readings: [
      { abHalfM: 2, rhoOhmM: 145 },
      { abHalfM: 5, rhoOhmM: 92 },
      { abHalfM: 10, rhoOhmM: 64 },
      { abHalfM: 20, rhoOhmM: 58 },
      { abHalfM: 35, rhoOhmM: 138 },
      { abHalfM: 50, rhoOhmM: 175 },
      { abHalfM: 70, rhoOhmM: 86 },
      { abHalfM: 90, rhoOhmM: 68 },
      { abHalfM: 110, rhoOhmM: 95 },
      { abHalfM: 140, rhoOhmM: 310 },
      { abHalfM: 180, rhoOhmM: 540 },
    ],
  },
  {
    id: "telangana-moderate-deep",
    label: "Deep Semi-Fractured Rock (Moderate)",
    description: "H-type curve with shallow soil + moderate semi-fractured zone around 45–65 m",
    readings: [
      { abHalfM: 2, rhoOhmM: 190 },
      { abHalfM: 5, rhoOhmM: 120 },
      { abHalfM: 15, rhoOhmM: 98 },
      { abHalfM: 30, rhoOhmM: 145 },
      { abHalfM: 50, rhoOhmM: 210 },
      { abHalfM: 80, rhoOhmM: 165 },
      { abHalfM: 110, rhoOhmM: 150 },
      { abHalfM: 140, rhoOhmM: 295 },
      { abHalfM: 180, rhoOhmM: 480 },
    ],
  },
  {
    id: "telangana-massive-dry",
    label: "Massive Dry Granite (Poor)",
    description: "Steep A-type rising curve (> 450 Ω·m early) indicating unfractured dry basement",
    readings: [
      { abHalfM: 2, rhoOhmM: 210 },
      { abHalfM: 5, rhoOhmM: 280 },
      { abHalfM: 10, rhoOhmM: 410 },
      { abHalfM: 20, rhoOhmM: 590 },
      { abHalfM: 40, rhoOhmM: 820 },
      { abHalfM: 70, rhoOhmM: 1150 },
      { abHalfM: 100, rhoOhmM: 1480 },
      { abHalfM: 150, rhoOhmM: 1920 },
    ],
  },
];

const VES_STORAGE_KEY = "aquaglobe.ves.v1";

export function vesPinKey(lat: number, lon: number): string {
  return `${lat.toFixed(5)},${lon.toFixed(5)}`;
}

export function loadSavedVesSurveys(): Record<string, SavedVesSurvey> {
  try {
    const raw = window.localStorage.getItem(VES_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, SavedVesSurvey>;
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

export function saveVesSurvey(record: SavedVesSurvey): Record<string, SavedVesSurvey> {
  const all = loadSavedVesSurveys();
  all[record.pinKey] = record;
  try {
    window.localStorage.setItem(VES_STORAGE_KEY, JSON.stringify(all));
  } catch {
    /* ignore quota errors */
  }
  return all;
}

export function deleteVesSurvey(pinKey: string): Record<string, SavedVesSurvey> {
  const all = loadSavedVesSurveys();
  delete all[pinKey];
  try {
    window.localStorage.setItem(VES_STORAGE_KEY, JSON.stringify(all));
  } catch {
    /* ignore storage errors */
  }
  return all;
}

/**
 * Classifies standard Indian hydrogeological Schlumberger sounding curves (A, Q, H, K, HA, HK, KH, KQ)
 * from smoothed turning trends in apparent resistivity.
 */
function classifyCurveType(sorted: VesReadingRow[]): string {
  if (sorted.length < 3) return "Insufficient data";
  const dirs: ("U" | "D")[] = [];
  for (let i = 1; i < sorted.length; i++) {
    const prev = sorted[i - 1].rhoOhmM;
    const curr = sorted[i].rhoOhmM;
    const relDiff = (curr - prev) / Math.max(1, prev);
    if (Math.abs(relDiff) < 0.06) continue;
    const d: "U" | "D" = relDiff > 0 ? "U" : "D";
    if (dirs.length === 0 || dirs[dirs.length - 1] !== d) {
      dirs.push(d);
    }
  }
  const sig = dirs.join("");
  if (sig === "U") return "A-type (Rising / Hard Basement)";
  if (sig === "D") return "Q-type (Continuously Decreasing)";
  if (sig === "DU") return "H-type (Weathered Bowl over Bedrock)";
  if (sig === "UD") return "K-type (Resistive Cap over Conductive Layer)";
  if (sig === "DUD") return "HK-type (Weathered + Deep Fracture Pocket)";
  if (sig === "DUDU") return "HKH-type (Multi-Zone Fractured Hard Rock)";
  if (sig === "UDU") return "KH-type (Shallow Hard Cap + Fractured Aquifer)";
  if (sig.startsWith("DU")) return "HA-type (Weathered Overburden + Rising Basement)";
  return "Complex Multi-Layer Curve";
}

/**
 * Interprets Schlumberger Vertical Electrical Sounding (VES) readings for Telangana hard-rock
 * and alluvial aquifers using effective investigation depth scaling (z ≈ 0.42 * AB/2).
 */
export function interpretVesSounding(
  rawReadings: VesReadingRow[],
  gisScore: number
): VesInterpretation | null {
  const sorted = rawReadings
    .filter((r) => Number.isFinite(r.abHalfM) && Number.isFinite(r.rhoOhmM) && r.abHalfM > 0 && r.rhoOhmM > 0)
    .sort((a, b) => a.abHalfM - b.abHalfM);

  if (sorted.length < 4) return null;

  const DEPTH_FACTOR = 0.42; // Standard Schlumberger median depth of investigation factor
  const curveType = classifyCurveType(sorted);
  const rhos = sorted.map((r) => r.rhoOhmM);
  const minApparentRho = Math.min(...rhos);
  const maxApparentRho = Math.max(...rhos);

  // Estimate weathered overburden thickness: deepest shallow point with rho <= 160 before rising > 200
  let weatheredDepthM = Math.round(sorted[0].abHalfM * DEPTH_FACTOR);
  for (let i = 0; i < sorted.length; i++) {
    const estDepth = sorted[i].abHalfM * DEPTH_FACTOR;
    if (estDepth <= 32 && sorted[i].rhoOhmM <= 165) {
      weatheredDepthM = Math.max(weatheredDepthM, Math.round(estDepth));
    }
    if (estDepth > 8 && sorted[i].rhoOhmM >= 260) {
      break;
    }
  }

  // Detect water-bearing / fracture anomaly windows across the sounding profile
  const anomalies: VesAnomalyWindow[] = [];
  let i = 0;
  while (i < sorted.length) {
    const r = sorted[i];
    const estDepth = r.abHalfM * DEPTH_FACTOR;
    const isDip =
      i > 0 &&
      i < sorted.length - 1 &&
      r.rhoOhmM < sorted[i - 1].rhoOhmM * 0.88 &&
      r.rhoOhmM <= sorted[i + 1].rhoOhmM * 1.05;
    const isLowBand = r.rhoOhmM <= 190 && estDepth >= 10;

    if (isLowBand || (isDip && r.rhoOhmM <= 240 && estDepth >= 12)) {
      let j = i;
      let localMin = r.rhoOhmM;
      while (j + 1 < sorted.length && (sorted[j + 1].rhoOhmM <= 210 || sorted[j + 1].rhoOhmM < sorted[j].rhoOhmM * 0.92)) {
        j++;
        if (sorted[j].rhoOhmM < localMin) localMin = sorted[j].rhoOhmM;
      }
      const dStart = Math.max(6, Math.round(sorted[i].abHalfM * 0.36));
      const dEnd = Math.max(dStart + 6, Math.round(sorted[j].abHalfM * 0.48));

      let quality: VesAnomalyWindow["quality"];
      let note: string;
      if (localMin < 18) {
        quality = "CLAY_SALINE_CAUTION";
        note = `Very low resistivity (${Math.round(localMin)} Ω·m) — possible clay lens or brackish/saline water; test water TDS.`;
      } else if (localMin <= 125) {
        quality = "PRIME_FRACTURE";
        note = `Prime saturated weathered/fractured hard-rock band (${Math.round(localMin)} Ω·m, ideal 20–125 Ω·m range).`;
      } else {
        quality = "MODERATE_FRACTURE";
        note = `Moderately fractured / semi-weathered zone (${Math.round(localMin)} Ω·m); fair yield potential.`;
      }

      anomalies.push({
        minDepthM: dStart,
        maxDepthM: dEnd,
        minRhoOhmM: Math.round(localMin),
        quality,
        note,
      });
      i = j + 1;
    } else {
      i++;
    }
  }

  // Pick strongest drilling target window (prefer deep prime fracture > shallow prime > moderate)
  const primeWindows = anomalies.filter((a) => a.quality === "PRIME_FRACTURE");
  const deepPrime = primeWindows.filter((a) => a.maxDepthM >= 28);
  const chosenWindow =
    (deepPrime.length > 0 ? deepPrime[deepPrime.length - 1] : null) ??
    (primeWindows.length > 0 ? primeWindows[primeWindows.length - 1] : null) ??
    anomalies.find((a) => a.quality === "MODERATE_FRACTURE") ??
    anomalies[0] ??
    null;

  // Compute transparent 0-100 VES geophysical score
  let vesScore = 30;
  if (chosenWindow?.quality === "PRIME_FRACTURE") {
    vesScore = 82;
    if (deepPrime.length > 0) vesScore += 9;
    if (weatheredDepthM >= 10) vesScore += 4;
  } else if (chosenWindow?.quality === "MODERATE_FRACTURE") {
    vesScore = 64;
    if (weatheredDepthM >= 10) vesScore += 5;
  } else if (chosenWindow?.quality === "CLAY_SALINE_CAUTION") {
    vesScore = 44;
  } else if (minApparentRho > 350) {
    vesScore = 18;
  } else {
    vesScore = 38;
  }

  if (curveType.startsWith("HK") || curveType.startsWith("KH")) {
    vesScore = Math.min(96, vesScore + 4);
  } else if (curveType.startsWith("A-type") && minApparentRho > 220) {
    vesScore = Math.min(vesScore, 28);
  }
  vesScore = Math.max(10, Math.min(96, Math.round(vesScore)));

  // Direct on-site geophysics carries 55% weight; GIS screening carries 45%
  const combinedScore = Math.round(gisScore * 0.45 + vesScore * 0.55);

  let verdict: VesInterpretation["verdict"];
  let verdictLabel: string;
  let summary: string;

  if (vesScore >= 72 && combinedScore >= 68 && chosenWindow?.quality !== "CLAY_SALINE_CAUTION") {
    verdict = "RECOMMENDED";
    verdictLabel = "Recommended for Drilling";
    summary =
      `VES confirms a favorable low-resistivity water-bearing zone (~${chosenWindow!.minDepthM}–${chosenWindow!.maxDepthM} m / ` +
      `${Math.round(chosenWindow!.minDepthM * 3.281)}–${Math.round(chosenWindow!.maxDepthM * 3.281)} ft) ` +
      `under a ~${weatheredDepthM} m weathered mantle (${curveType.split(" ")[0]}).`;
  } else if (vesScore >= 46 && chosenWindow) {
    verdict = "PROCEED_WITH_CAUTION";
    verdictLabel = "Proceed with Caution";
    summary =
      chosenWindow.quality === "CLAY_SALINE_CAUTION"
        ? `Resistivity dipped below 18 Ω·m near ${chosenWindow.minDepthM}–${chosenWindow.maxDepthM} m, which can indicate clay or high-TDS water. Cross-check Candidate #2 before drilling.`
        : `Moderate semi-fractured signature around ${chosenWindow.minDepthM}–${chosenWindow.maxDepthM} m. Compare VES soundings at the other candidate pins before finalizing.`;
  } else {
    verdict = "DO_NOT_DRILL";
    verdictLabel = "Not Recommended — Test Next Pin";
    summary =
      `High apparent resistivity (min ${Math.round(minApparentRho)} Ω·m, ${curveType.split(" ")[0]}) indicates tight, unfractured basement rock. Do not drill here—run a VES sounding at the next candidate pin.`;
  }

  return {
    curveType,
    weatheredDepthM,
    targetMinDepthM: chosenWindow?.minDepthM ?? null,
    targetMaxDepthM: chosenWindow?.maxDepthM ?? null,
    minApparentRho: Math.round(minApparentRho),
    maxApparentRho: Math.round(maxApparentRho),
    vesScore,
    combinedScore,
    verdict,
    verdictLabel,
    summary,
    anomalies,
  };
}
