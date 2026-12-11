import { useEffect, useMemo, useRef, useState } from "react";
import { formatCoords } from "../domain";
import { soundFx } from "../soundFx";
import type { CandidateZone } from "../types";
import { interpretVesSounding, VES_PRESETS, vesPinKey } from "../vesAnalysis";
import type { SavedVesSurvey, VesReadingRow } from "../vesAnalysis";

interface VesSurveyModalProps {
  zone: CandidateZone | null;
  existingSurvey: SavedVesSurvey | null;
  onSave: (survey: SavedVesSurvey) => void;
  onDelete: (pinKey: string) => void;
  onClose: () => void;
}

function SoundingChart({
  readings,
  targetMinDepthM,
  targetMaxDepthM,
}: {
  readings: VesReadingRow[];
  targetMinDepthM: number | null;
  targetMaxDepthM: number | null;
}) {
  const valid = readings
    .filter((r) => r.abHalfM > 0 && r.rhoOhmM > 0)
    .sort((a, b) => a.abHalfM - b.abHalfM);

  if (valid.length < 2) {
    return <p className="field-note">Enter at least 4 valid AB/2 and Ω·m rows to plot the sounding curve.</p>;
  }

  const W = 400;
  const H = 164;
  const padL = 42;
  const padR = 14;
  const padT = 14;
  const padB = 26;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;

  const logXs = valid.map((r) => Math.log10(r.abHalfM));
  const logYs = valid.map((r) => Math.log10(r.rhoOhmM));
  const minX = Math.min(...logXs, Math.log10(2));
  const maxX = Math.max(...logXs, Math.log10(150));
  const minY = Math.min(...logYs, Math.log10(15));
  const maxY = Math.max(...logYs, Math.log10(600));

  const toX = (ab: number) => padL + ((Math.log10(ab) - minX) / Math.max(0.1, maxX - minX)) * plotW;
  const toY = (rho: number) => padT + (1 - (Math.log10(rho) - minY) / Math.max(0.1, maxY - minY)) * plotH;

  const pathD = valid
    .map((r, i) => `${i === 0 ? "M" : "L"}${toX(r.abHalfM).toFixed(1)},${toY(r.rhoOhmM).toFixed(1)}`)
    .join(" ");

  // Prime hard-rock fracture resistivity band: 20 - 125 Ohm-m
  const bandTop = Math.max(padT, toY(125));
  const bandBot = Math.min(padT + plotH, toY(20));

  // Target depth window converted back to AB/2 (~depth / 0.42)
  const hasTarget = targetMinDepthM !== null && targetMaxDepthM !== null;
  const tX0 = hasTarget ? Math.max(padL, toX(targetMinDepthM / 0.42)) : 0;
  const tX1 = hasTarget ? Math.min(padL + plotW, toX(targetMaxDepthM / 0.42)) : 0;

  return (
    <div className="ves-chart-card">
      <div className="ves-chart-head">
        <span>Log-Log Apparent Resistivity Curve</span>
        <span className="ves-band-legend">Shaded = Prime 20–125 Ω·m aquifer band</span>
      </div>
      <svg viewBox={`0 0 ${W} ${H}`} className="ves-chart-svg" role="img" aria-label="VES apparent resistivity curve">
        {/* Prime aquifer resistivity band */}
        {bandBot > bandTop && (
          <rect
            x={padL}
            y={bandTop}
            width={plotW}
            height={bandBot - bandTop}
            fill="rgba(0, 245, 212, 0.14)"
          />
        )}

        {/* Detected fracture depth column */}
        {hasTarget && tX1 > tX0 && (
          <rect
            x={tX0}
            y={padT}
            width={tX1 - tX0}
            height={plotH}
            fill="rgba(56, 232, 255, 0.14)"
            stroke="rgba(56, 232, 255, 0.45)"
            strokeDasharray="3 3"
          />
        )}

        {/* Horizontal resistivity guides */}
        {[20, 100, 500].map((val) => {
          const y = toY(val);
          if (y < padT || y > padT + plotH) return null;
          return (
            <g key={val}>
              <line x1={padL} y1={y} x2={padL + plotW} y2={y} stroke="rgba(255,255,255,0.12)" strokeDasharray="3 3" />
              <text x={padL - 5} y={y + 3} textAnchor="end" className="ves-axis-lbl">
                {val}Ω
              </text>
            </g>
          );
        })}

        {/* Vertical AB/2 guides */}
        {[5, 20, 50, 100].map((ab) => {
          const x = toX(ab);
          if (x < padL || x > padL + plotW) return null;
          return (
            <g key={ab}>
              <line x1={x} y1={padT} x2={x} y2={padT + plotH} stroke="rgba(255,255,255,0.08)" />
              <text x={x} y={H - 6} textAnchor="middle" className="ves-axis-lbl">
                {ab}m
              </text>
            </g>
          );
        })}

        {/* Sounding curve + measured points */}
        <path d={pathD} fill="none" stroke="#00f5d4" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
        {valid.map((r, idx) => (
          <circle
            key={`${r.abHalfM}-${idx}`}
            cx={toX(r.abHalfM)}
            cy={toY(r.rhoOhmM)}
            r="3.2"
            fill="#ffffff"
            stroke="#00f5d4"
            strokeWidth="1.6"
          />
        ))}
      </svg>
    </div>
  );
}

export function VesSurveyModal({
  zone,
  existingSurvey,
  onSave,
  onDelete,
  onClose,
}: VesSurveyModalProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [rows, setRows] = useState<VesReadingRow[]>(VES_PRESETS[0].readings);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (zone) {
      setRows(
        existingSurvey?.readings?.length
          ? existingSurvey.readings.map((r) => ({ ...r }))
          : VES_PRESETS[0].readings.map((r) => ({ ...r }))
      );
      if (!dialog.open) dialog.showModal();
    } else if (dialog.open) {
      dialog.close();
    }
  }, [zone, existingSurvey]);

  const interpretation = useMemo(
    () => (zone ? interpretVesSounding(rows, zone.suitabilityScore) : null),
    [rows, zone]
  );

  if (!zone) {
    return <dialog ref={dialogRef} className="zone-dialog" />;
  }

  const pinKey = vesPinKey(zone.lat, zone.lon);

  const updateRow = (idx: number, field: keyof VesReadingRow, raw: string) => {
    const num = Number(raw);
    setRows((prev) =>
      prev.map((r, i) => (i === idx ? { ...r, [field]: Number.isFinite(num) ? num : 0 } : r))
    );
  };

  const handleAddRow = () => {
    const lastAb = rows.length > 0 ? rows[rows.length - 1].abHalfM : 10;
    setRows((prev) => [...prev, { abHalfM: Math.round(lastAb + 20), rhoOhmM: 120 }]);
  };

  const handleSave = () => {
    if (!interpretation) return;
    soundFx.playChime();
    onSave({
      pinKey,
      lat: zone.lat,
      lon: zone.lon,
      rank: zone.rank,
      gisScore: zone.suitabilityScore,
      updatedAt: new Date().toISOString(),
      readings: rows,
      result: interpretation,
    });
    onClose();
  };

  const verdictCls =
    interpretation?.verdict === "RECOMMENDED"
      ? "ves-verdict-good"
      : interpretation?.verdict === "PROCEED_WITH_CAUTION"
        ? "ves-verdict-warn"
        : "ves-verdict-bad";

  return (
    <dialog
      ref={dialogRef}
      className="zone-dialog ves-dialog"
      aria-labelledby="ves-dialog-title"
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onClick={(e) => {
        if (e.target === dialogRef.current) onClose();
      }}
    >
      <div className="zone-dialog-body">
        <div className="zone-dialog-head">
          <div>
            <div className="zone-dialog-badges">
              <span className="code-badge">ON-SITE VES VERIFICATION</span>
              <span className="search-tag">GIS {zone.suitabilityScore}/100</span>
            </div>
            <h3 id="ves-dialog-title">Bore Point #{zone.rank} · Schlumberger VES</h3>
            <p className="subtitle">
              {formatCoords(zone.lat, zone.lon)} · Confirm subsurface fracture depth before drilling
            </p>
          </div>
          <button type="button" className="glass-btn mini-btn" aria-label="Close VES survey" onClick={onClose}>
            <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round">
              <line x1="6" y1="6" x2="18" y2="18" />
              <line x1="18" y1="6" x2="6" y2="18" />
            </svg>
          </button>
        </div>

        <div className="ves-presets-row">
          <span className="precision-label">Load curve preset</span>
          <div className="ves-preset-btns">
            {VES_PRESETS.map((p) => (
              <button
                key={p.id}
                type="button"
                className="zone-mini-btn"
                title={p.description}
                onClick={() => {
                  soundFx.playPop();
                  setRows(p.readings.map((r) => ({ ...r })));
                }}
              >
                {p.label.split(" (")[0]}
              </button>
            ))}
          </div>
        </div>

        <SoundingChart
          readings={rows}
          targetMinDepthM={interpretation?.targetMinDepthM ?? null}
          targetMaxDepthM={interpretation?.targetMaxDepthM ?? null}
        />

        {interpretation && (
          <div className={`ves-verdict-box ${verdictCls}`}>
            <div className="ves-verdict-top">
              <strong>{interpretation.verdictLabel}</strong>
              <span className="ves-combined-pill">
                Combined {interpretation.combinedScore}/100 (VES {interpretation.vesScore})
              </span>
            </div>
            <p>{interpretation.summary}</p>
            <div className="ves-metrics-grid">
              <div>
                <span>Curve type</span>
                <strong>{interpretation.curveType.split(" ")[0]}</strong>
              </div>
              <div>
                <span>Weathered zone</span>
                <strong>~{interpretation.weatheredDepthM} m</strong>
              </div>
              <div>
                <span>Target fracture</span>
                <strong>
                  {interpretation.targetMinDepthM !== null && interpretation.targetMaxDepthM !== null
                    ? `${interpretation.targetMinDepthM}–${interpretation.targetMaxDepthM} m`
                    : "None detected"}
                </strong>
              </div>
            </div>
          </div>
        )}

        <div className="ves-table-wrap">
          <div className="ves-table-head">
            <span>AB/2 (m)</span>
            <span>Apparent ρa (Ω·m)</span>
            <span>Est. depth</span>
            <span />
          </div>
          <div className="ves-table-body">
            {rows.map((r, idx) => (
              <div className="ves-table-row" key={idx}>
                <input
                  type="number"
                  step="any"
                  min="1"
                  value={r.abHalfM}
                  aria-label={`Row ${idx + 1} AB/2 in meters`}
                  onChange={(e) => updateRow(idx, "abHalfM", e.target.value)}
                />
                <input
                  type="number"
                  step="any"
                  min="1"
                  value={r.rhoOhmM}
                  aria-label={`Row ${idx + 1} apparent resistivity in Ohm-meters`}
                  onChange={(e) => updateRow(idx, "rhoOhmM", e.target.value)}
                />
                <span className="ves-est-depth">~{Math.round(r.abHalfM * 0.42)} m</span>
                <button
                  type="button"
                  className="ves-row-del"
                  aria-label={`Remove row ${idx + 1}`}
                  disabled={rows.length <= 4}
                  onClick={() => setRows((prev) => prev.filter((_, i) => i !== idx))}
                >
                  ×
                </button>
              </div>
            ))}
          </div>
          <button type="button" className="zone-mini-btn ves-add-row-btn" onClick={handleAddRow}>
            + Add AB/2 Reading
          </button>
        </div>

        <div className="zone-dialog-foot ves-dialog-foot">
          {existingSurvey && (
            <button
              type="button"
              className="glass-btn action-sm clear-pill"
              onClick={() => {
                soundFx.playPop();
                onDelete(pinKey);
                onClose();
              }}
            >
              Remove VES
            </button>
          )}
          <button type="button" className="glass-btn action-sm" onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className="glass-btn action-sm primary-btn"
            disabled={!interpretation}
            onClick={handleSave}
          >
            Save VES Verification
          </button>
        </div>
      </div>
    </dialog>
  );
}
