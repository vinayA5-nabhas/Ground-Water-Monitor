#!/usr/bin/env node
/**
 * AquaGlobe Leave-One-Out Cross-Validation (LOOCV) Accuracy Backtest Script.
 *
 * Usage:
 *   node scripts/validate_bore_accuracy.mjs
 *
 * Automatically pulls live stations from http://127.0.0.1:8081/api/stations if telemetry-service
 * is running, and evaluates frontend/public/data/village-wells.json offline.
 */
import fs from "node:fs";
import path from "node:path";

const TELEMETRY_URL = process.env.TELEMETRY_URL ?? "http://127.0.0.1:8081/api/stations";
const VILLAGE_JSON = path.resolve("frontend/public/data/village-wells.json");

function haversineKm(lat1, lon1, lat2, lon2) {
  const toRad = (d) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 6371 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function pearson(xs, ys) {
  const n = xs.length;
  if (n < 3) return null;
  const mx = xs.reduce((s, v) => s + v, 0) / n;
  const my = ys.reduce((s, v) => s + v, 0) / n;
  let num = 0, dx2 = 0, dy2 = 0;
  for (let i = 0; i < n; i++) {
    const dx = xs[i] - mx;
    const dy = ys[i] - my;
    num += dx * dy;
    dx2 += dx * dx;
    dy2 += dy * dy;
  }
  const den = Math.sqrt(dx2 * dy2);
  return den < 1e-9 ? null : Number((num / den).toFixed(3));
}

function rank(vals) {
  const idx = vals.map((v, i) => ({ v, i })).sort((a, b) => a.v - b.v);
  const out = new Array(vals.length);
  for (let i = 0; i < idx.length; ) {
    let j = i;
    while (j + 1 < idx.length && idx[j + 1].v === idx[i].v) j++;
    const avg = (i + j) / 2 + 1;
    for (let k = i; k <= j; k++) out[idx[k].i] = avg;
    i = j + 1;
  }
  return out;
}

async function run() {
  console.log("# AquaGlobe Groundwater Accuracy Validation Report\n");

  // 1. Live telemetry piezometer LOOCV
  try {
    const res = await fetch(TELEMETRY_URL);
    if (res.ok) {
      const stations = (await res.json()).filter(
        (s) => typeof s.latestWaterLevelMeters === "number" && Number.isFinite(s.latestWaterLevelMeters)
      );
      const actuals = [];
      const preds = [];
      let absSum = 0, sqSum = 0, within3 = 0, within5 = 0;

      for (let i = 0; i < stations.length; i++) {
        const t = stations[i];
        const nbs = stations
          .filter((_, j) => j !== i)
          .map((nb) => ({ nb, d: haversineKm(t.latitude, t.longitude, nb.latitude, nb.longitude) }))
          .filter((x) => x.d <= 120)
          .sort((a, b) => a.d - b.d)
          .slice(0, 6);
        if (nbs.length === 0) continue;
        let wn = 0, wd = 0;
        for (const { nb, d } of nbs) {
          const w = 1 / (Math.max(0.25, d) ** 2);
          wn += w * nb.latestWaterLevelMeters;
          wd += w;
        }
        const pred = wn / wd;
        const err = Math.abs(pred - t.latestWaterLevelMeters);
        actuals.push(t.latestWaterLevelMeters);
        preds.push(pred);
        absSum += err;
        sqSum += err * err;
        if (err <= 3) within3++;
        if (err <= 5) within5++;
      }

      if (actuals.length >= 2) {
        const n = actuals.length;
        console.log("## 1. Live Telemetry Piezometer LOOCV");
        console.log(`- Stations evaluated: **${n}**`);
        console.log(`- Depth MAE: **±${(absSum / n).toFixed(2)} m**`);
        console.log(`- Depth RMSE: **${Math.sqrt(sqSum / n).toFixed(2)} m**`);
        console.log(`- Pearson r: **${pearson(actuals, preds)}**`);
        console.log(`- Within ±3 m: **${Math.round((within3 / n) * 100)}%** | Within ±5 m: **${Math.round((within5 / n) * 100)}%**\n`);
      }
    }
  } catch {
    console.log("## 1. Live Telemetry Piezometer LOOCV");
    console.log("- Skipped (telemetry-service not reachable at " + TELEMETRY_URL + ")\n");
  }

  // 2. Telangana village wells LOOCV
  if (fs.existsSync(VILLAGE_JSON)) {
    const doc = JSON.parse(fs.readFileSync(VILLAGE_JSON, "utf-8"));
    const wells = (doc.wells ?? []).filter(
      (w) => Number.isFinite(w.lat) && Number.isFinite(w.lon) && Number.isFinite(w.depthM) && Number.isFinite(w.yieldLps)
    );
    const rows = [];
    for (let i = 0; i < wells.length; i++) {
      const t = wells[i];
      const nbs = wells
        .filter((_, j) => j !== i)
        .map((nb) => ({ nb, d: haversineKm(t.lat, t.lon, nb.lat, nb.lon) }))
        .sort((a, b) => a.d - b.d)
        .slice(0, 6);
      let wd = 0, wy = 0, den = 0;
      for (const { nb, d } of nbs) {
        const w = 1 / (Math.max(0.25, d) ** 2);
        wd += w * nb.depthM;
        wy += w * nb.yieldLps;
        den += w;
      }
      const predDepth = wd / den;
      const predYield = wy / den;
      const depthScore = Math.max(15, Math.min(98, 100 - predDepth * 2.2));
      const score = depthScore * 0.7 + Math.min(98, predYield * 18) * 0.3;
      rows.push({ score, depth: t.depthM, yieldLps: t.yieldLps, err: Math.abs(predDepth - t.depthM) });
    }

    const n = rows.length;
    const mae = rows.reduce((s, r) => s + r.err, 0) / n;
    const rmse = Math.sqrt(rows.reduce((s, r) => s + r.err * r.err, 0) / n);
    const sorted = [...rows].sort((a, b) => b.score - a.score);
    const mid = Math.floor(n / 2);
    const top = sorted.slice(0, mid);
    const bot = sorted.slice(mid);
    const avg = (arr, fn) => arr.reduce((s, x) => s + fn(x), 0) / arr.length;
    const spearman = pearson(rank(rows.map((r) => r.score)), rank(rows.map((r) => r.yieldLps)));

    console.log("## 2. Telangana Village Well Benchmark LOOCV");
    console.log(`- Wells evaluated: **${n}**`);
    console.log(`- Depth MAE: **±${mae.toFixed(2)} m** | RMSE: **${rmse.toFixed(2)} m**`);
    console.log(`- Top-half predicted mean yield: **${avg(top, (r) => r.yieldLps).toFixed(2)} LPS** vs bottom-half **${avg(bot, (r) => r.yieldLps).toFixed(2)} LPS**`);
    console.log(`- Top-half predicted mean depth: **${avg(top, (r) => r.depth).toFixed(1)} m** vs bottom-half **${avg(bot, (r) => r.depth).toFixed(1)} m**`);
    console.log(`- Spearman rank correlation (score vs yield): **${spearman}**\n`);
  } else {
    console.log("Could not find " + VILLAGE_JSON);
  }
}

run();
