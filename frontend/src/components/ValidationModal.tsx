import { useEffect, useMemo, useRef } from "react";
import type { Station, VillageWell } from "../types";
import { runAccuracyValidation } from "../validation";

interface ValidationModalProps {
  open: boolean;
  stations: Station[];
  villages: VillageWell[];
  onClose: () => void;
}

export function ValidationModal({ open, stations, villages, onClose }: ValidationModalProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open) {
      if (!dialog.open) dialog.showModal();
    } else if (dialog.open) {
      dialog.close();
    }
  }, [open]);

  const report = useMemo(
    () => (open ? runAccuracyValidation(stations, villages) : null),
    [open, stations, villages]
  );

  return (
    <dialog
      ref={dialogRef}
      className="zone-dialog validation-dialog"
      aria-labelledby="validation-dialog-title"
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
            <span className="code-badge">EMPIRICAL VALIDATION · LOOCV</span>
            <h3 id="validation-dialog-title">Model Accuracy &amp; Scientific Basis</h3>
            <p className="subtitle">
              Live leave-one-out cross-validation run directly against your active piezometers and Telangana well records.
            </p>
          </div>
          <button type="button" className="glass-btn mini-btn" aria-label="Close accuracy report" onClick={onClose}>
            <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round">
              <line x1="6" y1="6" x2="18" y2="18" />
              <line x1="18" y1="6" x2="6" y2="18" />
            </svg>
          </button>
        </div>

        {report?.telemetry ? (
          <section className="val-section">
            <h4>1. Telemetry Piezometer Interpolation (Leave-One-Out)</h4>
            <p className="field-note">
              Holds out each of the {report.telemetry.sampleCount} live Neon stations in turn and predicts water-table depth using 1/d² IDW from neighboring piezometers.
            </p>
            <div className="val-metric-grid">
              <div className="stat-box stat-primary">
                <span>Mean Abs Error</span>
                <strong>±{report.telemetry.maeMeters} m</strong>
              </div>
              <div className="stat-box">
                <span>RMSE</span>
                <strong>{report.telemetry.rmseMeters} m</strong>
              </div>
              <div className="stat-box">
                <span>Within ±5 m</span>
                <strong>{report.telemetry.within5mPct}%</strong>
              </div>
            </div>
            {report.telemetry.pearsonR !== null && (
              <p className="val-footnote">
                Pearson correlation r = <strong>{report.telemetry.pearsonR}</strong> · Within ±3 m: {report.telemetry.within3mPct}% · Max outlier error: {report.telemetry.worstErrorMeters} m
              </p>
            )}
          </section>
        ) : (
          <p className="field-note">Load at least 3 live telemetry stations to compute piezometer cross-validation.</p>
        )}

        {report?.villages && (
          <section className="val-section">
            <h4>2. Telangana Village Well Benchmark ({report.villages.sampleCount} wells)</h4>
            <p className="field-note">
              Compares observed yield &amp; depth of wells ranked in the top half vs. bottom half by out-of-sample screening score.
            </p>
            <div className="val-metric-grid">
              <div className="stat-box stat-primary">
                <span>Depth MAE</span>
                <strong>±{report.villages.depthMaeMeters} m</strong>
              </div>
              <div className="stat-box">
                <span>Top-Half Yield</span>
                <strong>{report.villages.topHalfMeanYieldLps} LPS</strong>
                <small>vs {report.villages.bottomHalfMeanYieldLps} LPS</small>
              </div>
              <div className="stat-box">
                <span>Top-Half Depth</span>
                <strong>{report.villages.topHalfMeanDepthM} m</strong>
                <small>vs {report.villages.bottomHalfMeanDepthM} m</small>
              </div>
            </div>
            <p className="val-footnote">
              Spearman rank correlation (score vs yield):{" "}
              <strong>{report.villages.spearmanYieldScore ?? "—"}</strong> · Top-half favorable well hit rate:{" "}
              <strong>{report.villages.shallowHitRatePct}%</strong>
            </p>
          </section>
        )}

        <section className="val-section">
          <h4>3. Data Resolution &amp; Field Accuracy Workflow</h4>
          <ul className="val-spec-list">
            <li>
              <strong>Catchment TWI &amp; D8 Flow (1.8 km buffer, SRTM 30 m):</strong> Maps true valley convergence, TPI depressions, and drainage axes—not just local plot slope.
            </li>
            <li>
              <strong>Telangana Lithology &amp; Recharge (OSM + Open-Meteo 365-day):</strong> Differentiates hard-rock Peninsular Gneiss, Deccan Basalt, and Godavari/Krishna corridors.
            </li>
            <li>
              <strong>Target Radius (1 m / 5 m / 10 m) + On-Site VES:</strong> GIS screening narrows your land to the top 3 survey zones; running a Schlumberger VES sounding on those pins confirms exact hard-rock fracture depth before drilling.
            </li>
          </ul>
        </section>

        <div className="zone-dialog-foot">
          <button type="button" className="glass-btn action-sm primary-btn" onClick={onClose}>
            Done
          </button>
        </div>
      </div>
    </dialog>
  );
}
