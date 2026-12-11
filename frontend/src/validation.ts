import { haversineM } from "./domain";
import type { Station, VillageWell } from "./types";

export interface TelemetryLoocvResult {
  sampleCount: number;
  maeMeters: number;
  rmseMeters: number;
  pearsonR: number | null;
  within3mPct: number;
  within5mPct: number;
  worstErrorMeters: number;
}

export interface VillageLoocvResult {
  sampleCount: number;
  depthMaeMeters: number;
  depthRmseMeters: number;
  spearmanYieldScore: number | null;
  topHalfMeanYieldLps: number;
  bottomHalfMeanYieldLps: number;
  topHalfMeanDepthM: number;
  bottomHalfMeanDepthM: number;
  shallowHitRatePct: number;
}

export interface AccuracyValidationReport {
  telemetry: TelemetryLoocvResult | null;
  villages: VillageLoocvResult | null;
}

function pearsonCorrelation(xs: number[], ys: number[]): number | null {
  const n = xs.length;
  if (n < 3) return null;
  const meanX = xs.reduce((s, v) => s + v, 0) / n;
  const meanY = ys.reduce((s, v) => s + v, 0) / n;
  let num = 0;
  let denX = 0;
  let denY = 0;
  for (let i = 0; i < n; i++) {
    const dx = xs[i] - meanX;
    const dy = ys[i] - meanY;
    num += dx * dy;
    denX += dx * dx;
    denY += dy * dy;
  }
  const den = Math.sqrt(denX * denY);
  if (den < 1e-9) return null;
  return Math.round((num / den) * 100) / 100;
}

function rankArray(vals: number[]): number[] {
  const indexed = vals.map((v, idx) => ({ v, idx })).sort((a, b) => a.v - b.v);
  const ranks = new Array<number>(vals.length);
  for (let i = 0; i < indexed.length; ) {
    let j = i;
    while (j + 1 < indexed.length && indexed[j + 1].v === indexed[i].v) j++;
    const avgRank = (i + j) / 2 + 1;
    for (let k = i; k <= j; k++) ranks[indexed[k].idx] = avgRank;
    i = j + 1;
  }
  return ranks;
}

function spearmanCorrelation(xs: number[], ys: number[]): number | null {
  if (xs.length < 3) return null;
  return pearsonCorrelation(rankArray(xs), rankArray(ys));
}

/**
 * Runs genuine Leave-One-Out Cross-Validation (LOOCV) using the exact 1/d² IDW formula
 * from BoreAnalysisService across live piezometer stations and Telangana village wells.
 */
export function runAccuracyValidation(
  stations: Station[],
  villages: VillageWell[]
): AccuracyValidationReport {
  // 1. Live telemetry station depth LOOCV (up to 6 nearest neighbors within 80 km)
  const validStations = stations.filter(
    (s) =>
      typeof s.latestWaterLevelMeters === "number" &&
      Number.isFinite(s.latestWaterLevelMeters) &&
      Number.isFinite(s.latitude) &&
      Number.isFinite(s.longitude)
  );

  let telemetry: TelemetryLoocvResult | null = null;
  if (validStations.length >= 3) {
    const actuals: number[] = [];
    const preds: number[] = [];
    let absSum = 0;
    let sqSum = 0;
    let within3 = 0;
    let within5 = 0;
    let worst = 0;

    for (let i = 0; i < validStations.length; i++) {
      const target = validStations[i];
      const neighbors = validStations
        .filter((_, j) => j !== i)
        .map((nb) => ({
          nb,
          distKm: haversineM(target.latitude, target.longitude, nb.latitude, nb.longitude) / 1000,
        }))
        .filter((x) => x.distKm <= 120)
        .sort((a, b) => a.distKm - b.distKm)
        .slice(0, 6);

      if (neighbors.length === 0) continue;

      let wNum = 0;
      let wDen = 0;
      for (const { nb, distKm } of neighbors) {
        const d = Math.max(0.25, distKm);
        const w = 1 / (d * d);
        wNum += w * (nb.latestWaterLevelMeters as number);
        wDen += w;
      }
      const pred = wNum / wDen;
      const actual = target.latestWaterLevelMeters as number;
      const err = Math.abs(pred - actual);

      actuals.push(actual);
      preds.push(pred);
      absSum += err;
      sqSum += err * err;
      if (err <= 3.0) within3++;
      if (err <= 5.0) within5++;
      if (err > worst) worst = err;
    }

    const n = actuals.length;
    if (n >= 2) {
      telemetry = {
        sampleCount: n,
        maeMeters: Math.round((absSum / n) * 10) / 10,
        rmseMeters: Math.round(Math.sqrt(sqSum / n) * 10) / 10,
        pearsonR: pearsonCorrelation(actuals, preds),
        within3mPct: Math.round((within3 / n) * 100),
        within5mPct: Math.round((within5 / n) * 100),
        worstErrorMeters: Math.round(worst * 10) / 10,
      };
    }
  }

  // 2. Telangana village well LOOCV (depth prediction + score vs. observed yield alignment)
  const validWells = villages.filter(
    (v) => Number.isFinite(v.lat) && Number.isFinite(v.lon) && Number.isFinite(v.depthM) && Number.isFinite(v.yieldLps)
  );

  let villageReport: VillageLoocvResult | null = null;
  if (validWells.length >= 6) {
    const rows: { predScore: number; actualDepth: number; actualYield: number; depthErr: number }[] = [];
    for (let i = 0; i < validWells.length; i++) {
      const target = validWells[i];
      const neighbors = validWells
        .filter((_, j) => j !== i)
        .map((nb) => ({
          nb,
          distKm: haversineM(target.lat, target.lon, nb.lat, nb.lon) / 1000,
        }))
        .sort((a, b) => a.distKm - b.distKm)
        .slice(0, 6);

      let wDepth = 0;
      let wYield = 0;
      let wDen = 0;
      for (const { nb, distKm } of neighbors) {
        const d = Math.max(0.25, distKm);
        const w = 1 / (d * d);
        wDepth += w * nb.depthM;
        wYield += w * nb.yieldLps;
        wDen += w;
      }
      const predDepth = wDepth / wDen;
      const predYield = wYield / wDen;
      // Same depthPart formula as BoreAnalysisService.scoreCell + local yield proxy
      const depthScore = Math.max(15, Math.min(98, 100 - predDepth * 2.2));
      const predScore = depthScore * 0.7 + Math.min(98, predYield * 18) * 0.3;
      rows.push({
        predScore,
        actualDepth: target.depthM,
        actualYield: target.yieldLps,
        depthErr: Math.abs(predDepth - target.depthM),
      });
    }

    const n = rows.length;
    const mae = rows.reduce((s, r) => s + r.depthErr, 0) / n;
    const rmse = Math.sqrt(rows.reduce((s, r) => s + r.depthErr * r.depthErr, 0) / n);

    const byScore = [...rows].sort((a, b) => b.predScore - a.predScore);
    const mid = Math.floor(n / 2);
    const topHalf = byScore.slice(0, mid);
    const botHalf = byScore.slice(mid);

    const avg = (arr: typeof rows, fn: (r: (typeof rows)[number]) => number) =>
      arr.reduce((s, r) => s + fn(r), 0) / Math.max(1, arr.length);

    const shallowHits = topHalf.filter((r) => r.actualDepth <= 15 || r.actualYield >= 2.0).length;

    villageReport = {
      sampleCount: n,
      depthMaeMeters: Math.round(mae * 10) / 10,
      depthRmseMeters: Math.round(rmse * 10) / 10,
      spearmanYieldScore: spearmanCorrelation(
        rows.map((r) => r.predScore),
        rows.map((r) => r.actualYield)
      ),
      topHalfMeanYieldLps: Math.round(avg(topHalf, (r) => r.actualYield) * 100) / 100,
      bottomHalfMeanYieldLps: Math.round(avg(botHalf, (r) => r.actualYield) * 100) / 100,
      topHalfMeanDepthM: Math.round(avg(topHalf, (r) => r.actualDepth) * 10) / 10,
      bottomHalfMeanDepthM: Math.round(avg(botHalf, (r) => r.actualDepth) * 10) / 10,
      shallowHitRatePct: Math.round((shallowHits / Math.max(1, topHalf.length)) * 100),
    };
  }

  return { telemetry, villages: villageReport };
}
