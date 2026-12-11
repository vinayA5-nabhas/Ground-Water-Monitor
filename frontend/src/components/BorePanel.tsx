import { formatArea, formatCoords, formatDistance, googleSearchUrl, GRADE_BANDS } from "../domain";
import type { LatLon } from "../domain";
import { accuracyVerdict } from "../location";
import type { GpsFix } from "../location";
import { soundFx } from "../soundFx";
import type { BoreAnalysisResponse, CandidateZone, FactorScores, LocationPrecisionMeters } from "../types";
import { vesPinKey } from "../vesAnalysis";
import type { SavedVesSurvey } from "../vesAnalysis";

/** The village well nearest to the user's location. */
export interface NearbyVillage {
  name: string;
  distanceM: number;
  depthM: number;
  yieldLps: number;
}

const PRECISION_OPTIONS: LocationPrecisionMeters[] = [1, 5, 10];

interface BorePanelProps {
  detectMode: boolean;
  selectionCorners: number;
  liveAreaSqM: number | null;
  liveCenter: LatLon | null;
  precisionMeters: LocationPrecisionMeters;
  scanning: boolean;
  locating: boolean;
  error: string | null;
  analysis: BoreAnalysisResponse | null;
  panelOpen: boolean;
  scannedAreaSqM: number | null;
  scannedCenter: LatLon | null;
  fix: GpsFix | null;
  locateError: string | null;
  fixVillage: NearbyVillage | null;
  showVillages: boolean;
  onToggleDetectMode: () => void;
  onUndoPoint: () => void;
  onScanSelection: () => void;
  onCancelDetectMode: () => void;
  onChangePrecision: (precision: LocationPrecisionMeters) => void;
  onLocate: () => void;
  onScanHere: () => void;
  onToggleVillages: () => void;
  onClearScan: () => void;
  onCancelScan?: () => void;
  onOpenPanel: () => void;
  onClosePanel: () => void;
  vesSurveys?: Record<string, SavedVesSurvey>;
  onOpenZone: (zone: CandidateZone) => void;
  onFocusZone: (zone: CandidateZone) => void;
  onOpenVes?: (zone: CandidateZone) => void;
  onOpenValidation?: () => void;
  opsOpen?: boolean;
  openAlertCount?: number;
  wsConnected?: boolean;
  onToggleOps?: () => void;
}

const FACTOR_ROWS: { key: keyof FactorScores; label: string }[] = [
  { key: "telemetryScore", label: "Telemetry" },
  { key: "terrainScore", label: "Terrain" },
  { key: "surfaceWaterScore", label: "Surface water" },
  { key: "climateScore", label: "Rainfall & soil" },
];

function scoreTier(score: number): "excellent" | "good" | "moderate" | "low" {
  if (score >= GRADE_BANDS.EXCELLENT) return "excellent";
  if (score >= GRADE_BANDS.GOOD) return "good";
  if (score >= GRADE_BANDS.MODERATE) return "moderate";
  return "low";
}

function PrecisionPicker({
  value,
  disabled,
  onChange,
}: {
  value: LocationPrecisionMeters;
  disabled?: boolean;
  onChange: (p: LocationPrecisionMeters) => void;
}) {
  return (
    <div className="precision-picker" role="group" aria-label="Location precision">
      <span className="precision-label">Survey target radius</span>
      <div className="precision-group">
        {PRECISION_OPTIONS.map((m) => (
          <button
            key={m}
            type="button"
            disabled={disabled}
            aria-pressed={value === m}
            className={`precision-btn${value === m ? " active" : ""}`}
            onClick={() => {
              soundFx.playPop();
              onChange(m);
            }}
          >
            {m} m
          </button>
        ))}
      </div>
    </div>
  );
}

/** Per-factor breakdown so users can see what is driving a zone's score. */
function FactorBars({ factors }: { factors: FactorScores }) {
  return (
    <dl className="factor-bars">
      {FACTOR_ROWS.map(({ key, label }) => {
        const value = factors[key];
        return (
          <div className="factor-row" key={key}>
            <dt>{label}</dt>
            {value == null ? (
              <dd className="factor-na">no data</dd>
            ) : (
              <dd>
                <span className="factor-track" aria-hidden="true">
                  <span
                    className={`factor-fill tier-${scoreTier(value)}`}
                    style={{ width: `${Math.max(0, Math.min(100, value))}%` }}
                  />
                </span>
                <span className="factor-value">{Math.round(value)}</span>
              </dd>
            )}
          </div>
        );
      })}
    </dl>
  );
}

function ScoreLegend() {
  return (
    <div className="score-legend" role="img" aria-label="Suitability scale from low to excellent">
      <div className="legend-bar" />
      <div className="legend-labels">
        <span>Low, under {GRADE_BANDS.MODERATE}</span>
        <span>Moderate {GRADE_BANDS.MODERATE}+</span>
        <span>Good {GRADE_BANDS.GOOD}+</span>
        <span>Excellent {GRADE_BANDS.EXCELLENT}+</span>
      </div>
    </div>
  );
}

function subtitleFor(props: BorePanelProps): string {
  if (props.scanning) {
    return "Finding best bore points inside closed loop...";
  }
  if (props.error) return `Scan error: ${props.error}`;
  if (props.analysis) {
    return `${props.precisionMeters} m target radius · ${props.analysis.elapsedMs} ms · ${props.analysis.stationsEvaluated} stations`;
  }
  if (props.fix) return "Your location is marked on the map";
  return "Click points on the map to outline a closed area, or locate yourself";
}

function detectLoopStatus(corners: number, liveAreaSqM: number | null, liveCenter: LatLon | null): string {
  if (corners === 0) return "Click points on the map to draw a closed loop (min 3 points).";
  const locText = liveCenter ? ` · ${formatCoords(liveCenter[0], liveCenter[1])}` : "";
  if (corners < 3) {
    const remaining = 3 - corners;
    return `${corners} ${corners === 1 ? "point" : "points"} placed — add ${remaining} more to close loop${locText}`;
  }
  const areaText = liveAreaSqM !== null ? ` · ${formatArea(liveAreaSqM)}` : "";
  return `${corners} points · Closed loop${areaText}${locText}`;
}

export function BorePanel(props: BorePanelProps) {
  const {
    detectMode,
    selectionCorners,
    liveAreaSqM,
    liveCenter,
    precisionMeters,
    scanning,
    locating,
    error,
    analysis,
    panelOpen,
    scannedAreaSqM,
    scannedCenter,
    fix,
    locateError,
    fixVillage,
    showVillages,
  } = props;
  const verdict = fix ? accuracyVerdict(fix.accuracyM) : null;
  const hasResults = analysis !== null || fix !== null;
  const hasPanelContent = hasResults || scanning || error !== null || locateError !== null;

  return (
    <>
      {detectMode && (
        <section className="glass-card detect-loop-bar" aria-label="Detect Bore Zone closed loop controls">
          <div className="detect-loop-info">
            <div className="detect-loop-title-row">
              <span className="live-dot" aria-hidden="true" />
              <strong>Detect Bore Zone</strong>
            </div>
            <p className={selectionCorners >= 3 ? "detect-loop-stats" : ""}>
              {detectLoopStatus(selectionCorners, liveAreaSqM, liveCenter)}
            </p>
          </div>

          <div className="detect-loop-controls">
            <PrecisionPicker
              value={precisionMeters}
              disabled={scanning}
              onChange={props.onChangePrecision}
            />

            <div className="detect-loop-actions">
              <button
                type="button"
                className="glass-btn banner-btn primary-btn detect-scan-btn"
                disabled={selectionCorners < 3 || scanning}
                onClick={() => {
                  soundFx.playPop();
                  props.onScanSelection();
                }}
              >
                {scanning ? "Scanning…" : "Scan Bore Zone"}
              </button>
              <div className="detect-loop-secondary-actions">
                <button
                  type="button"
                  className="glass-btn banner-btn"
                  disabled={selectionCorners === 0 || scanning}
                  onClick={() => {
                    soundFx.playPop();
                    props.onUndoPoint();
                  }}
                >
                  Undo
                </button>
                <button
                  type="button"
                  className="glass-btn banner-btn"
                  onClick={() => {
                    soundFx.playPop();
                    props.onCancelDetectMode();
                  }}
                >
                  Cancel
                </button>
              </div>
            </div>
          </div>
        </section>
      )}

      <nav className="bore-toolbar" aria-label="Scan and map tools">
        <button
          type="button"
          className={`glass-btn bore-pill${detectMode ? " active" : ""}`}
          aria-pressed={detectMode}
          onClick={() => {
            soundFx.playPop();
            props.onToggleDetectMode();
          }}
        >
          <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <polygon points="5 6 19 4 21 17 8 20 3 13" />
            <circle cx="12" cy="12" r="2.2" />
          </svg>
          <span>{detectMode ? "Stop Selecting" : "Detect Bore Zone"}</span>
        </button>

        <button
          type="button"
          className={`glass-btn bore-pill${fix ? " has-fix" : ""}`}
          disabled={locating}
          onClick={() => {
            soundFx.playPop();
            props.onLocate();
          }}
        >
          <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <circle cx="12" cy="12" r="4" />
            <line x1="12" y1="2" x2="12" y2="5" />
            <line x1="12" y1="19" x2="12" y2="22" />
            <line x1="2" y1="12" x2="5" y2="12" />
            <line x1="19" y1="12" x2="22" y2="12" />
          </svg>
          <span>{locating ? "Locating…" : "Locate me"}</span>
        </button>

        <button
          type="button"
          className={`glass-btn bore-pill${showVillages ? " active-subtle" : ""}`}
          aria-pressed={showVillages}
          onClick={() => {
            soundFx.playPop();
            props.onToggleVillages();
          }}
        >
          <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M12 2.69l5.66 5.66a8 8 0 1 1-11.31 0z" />
          </svg>
          <span>{showVillages ? "Hide village wells" : "Show village wells"}</span>
        </button>

        {props.onToggleOps && (
          <button
            type="button"
            className={`glass-btn bore-pill${props.opsOpen ? " active" : ""}`}
            aria-pressed={Boolean(props.opsOpen)}
            onClick={() => {
              soundFx.playPop();
              props.onToggleOps?.();
            }}
          >
            <span className={`ops-live-dot${props.wsConnected ? " is-live" : ""}`} aria-hidden="true" />
            <span>Live Ops</span>
            {(props.openAlertCount ?? 0) > 0 && (
              <span className="ops-alert-badge">{props.openAlertCount}</span>
            )}
          </button>
        )}

        {!panelOpen && hasPanelContent && (
          <button type="button" className="glass-btn bore-pill primary-btn" onClick={props.onOpenPanel}>
            <span>Show results</span>
          </button>
        )}

        {(hasResults || error !== null || scannedAreaSqM !== null) && (
          <button
            type="button"
            className="glass-btn bore-pill clear-pill"
            onClick={() => {
              soundFx.playPop();
              props.onClearScan();
            }}
          >
            <span>Clear Scan</span>
          </button>
        )}
      </nav>

      {panelOpen && (
        <section className="glass-card bore-card" aria-labelledby="bore-card-title">
          <div className="card-header">
            <div className="card-title-group">
              <span className="code-badge">
                {scanning && <span className="live-dot" aria-hidden="true" />}
                GWPZ SCANNER
              </span>
              <h3 id="bore-card-title">Bore Scanner</h3>
              <p className={`subtitle${error ? " subtitle-error" : ""}`} role="status">
                {subtitleFor(props)}
              </p>
            </div>
            <button
              type="button"
              className="glass-btn mini-btn"
              aria-label="Close scan"
              onClick={() => {
                soundFx.playPop();
                props.onClosePanel();
              }}
            >
              <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round">
                <line x1="6" y1="6" x2="18" y2="18" />
                <line x1="18" y1="6" x2="6" y2="18" />
              </svg>
            </button>
          </div>

          <div className="panel-precision-row">
            <PrecisionPicker
              value={precisionMeters}
              disabled={scanning}
              onChange={props.onChangePrecision}
            />
          </div>

          {props.onOpenValidation && (
            <div className="panel-accuracy-strip">
              <span>GIS Screening · Backtested with LOOCV</span>
              <button
                type="button"
                className="zone-mini-btn"
                onClick={() => {
                  soundFx.playPop();
                  props.onOpenValidation?.();
                }}
              >
                Accuracy Proof
              </button>
            </div>
          )}

          {scanning && (
            <div className="scan-progress-box" aria-live="polite">
              <div className="scan-progress-bar">
                <span className="scan-progress-fill" />
              </div>
              <div className="scan-progress-foot">
                <span>Sampling terrain, waterways, climate &amp; piezometers inside loop…</span>
                {props.onCancelScan && (
                  <button
                    type="button"
                    className="inline-cancel-btn"
                    onClick={() => {
                      soundFx.playPop();
                      props.onCancelScan?.();
                    }}
                  >
                    Cancel
                  </button>
                )}
              </div>
            </div>
          )}

          {(fix || locating || locateError) && (
            <section className="field-section" aria-label="My location">
              <div className="field-section-head">
                <h4>My location</h4>
                {locating && <span className="btn-spinner" aria-hidden="true" />}
              </div>
              {locating && <p className="field-note">Waiting for a more accurate GPS fix…</p>}
              {locateError && <p className="field-error">{locateError}</p>}
              {fix && verdict && (
                <>
                  <p className={`acc-line acc-${verdict.level}`}>
                    Accuracy ±{Math.round(fix.accuracyM)} m · {verdict.label}
                  </p>
                  <p className="field-note">{verdict.advice}</p>
                  <code className="coord-inline">{formatCoords(fix.lat, fix.lon)}</code>
                  {fixVillage && (
                    <p className="field-note">
                      Nearest village well: <strong>{fixVillage.name}</strong>, {formatDistance(fixVillage.distanceM)}{" "}
                      away · {fixVillage.depthM} m deep · {fixVillage.yieldLps} LPS
                      <small> (unverified)</small>
                    </p>
                  )}
                  <div className="field-actions">
                    <button type="button" className="glass-btn action-sm primary-btn" disabled={locating} onClick={props.onScanHere}>
                      Scan 500 m area ({precisionMeters} m)
                    </button>
                    <a
                      className="glass-btn action-sm link-btn"
                      href={googleSearchUrl(fix.lat, fix.lon)}
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      Google Maps
                    </a>
                  </div>
                </>
              )}
            </section>
          )}

          {scannedAreaSqM !== null && (
            <div className="land-area">
              <div>
                Selected closed area: <strong>{formatArea(scannedAreaSqM)}</strong>
              </div>
              {scannedCenter && (
                <div className="land-area-loc">
                  Loop location: <code>{formatCoords(scannedCenter[0], scannedCenter[1])}</code>
                </div>
              )}
            </div>
          )}

          {analysis && (
            <>
              <div className="source-tags">
                {analysis.dataSourcesUsed.map((src) => (
                  <span key={src} className="source-pill">
                    {src}
                  </span>
                ))}
              </div>

              {analysis.recommendations.length === 0 ? (
                <p className="field-note">
                  No candidate points fit inside this closed loop. Try outlining a slightly larger area.
                </p>
              ) : (
                <>
                  <ScoreLegend />
                  <ol className="zone-list">
                    {analysis.recommendations.map((z) => {
                      const tier = scoreTier(z.suitabilityScore);
                      const ves = props.vesSurveys?.[vesPinKey(z.lat, z.lon)] ?? null;
                      const vesBadgeCls =
                        ves?.result.verdict === "RECOMMENDED"
                          ? "ves-chip-good"
                          : ves?.result.verdict === "PROCEED_WITH_CAUTION"
                            ? "ves-chip-warn"
                            : "ves-chip-bad";
                      return (
                        <li key={z.rank} className={`zone-item zone-tier-${tier}`}>
                          <button
                            type="button"
                            className="zone-select"
                            onClick={() => {
                              soundFx.playChime();
                              props.onOpenZone(z);
                            }}
                          >
                            <span className="zone-head">
                              <strong>
                                Bore Point #{z.rank} · {z.grade}
                              </strong>
                              <span className={`zone-score score-${tier}`}>{z.suitabilityScore}/100</span>
                            </span>
                            <span className="zone-meta">
                              {z.lat.toFixed(6)}, {z.lon.toFixed(6)} · {precisionMeters} m survey zone (~
                              {Math.round(Math.PI * precisionMeters * precisionMeters)} m²) · {z.confidence}
                            </span>
                          </button>

                          {ves && (
                            <div className={`ves-verified-chip ${vesBadgeCls}`}>
                              <strong>
                                VES {ves.result.verdict === "RECOMMENDED" ? "Verified" : ves.result.verdictLabel}
                              </strong>
                              <span>
                                Combined {ves.result.combinedScore}/100
                                {ves.result.targetMinDepthM !== null && ves.result.targetMaxDepthM !== null
                                  ? ` · Fracture ${ves.result.targetMinDepthM}–${ves.result.targetMaxDepthM} m`
                                  : ""}
                              </span>
                            </div>
                          )}

                          <div className="zone-card-actions">
                            <button
                              type="button"
                              className="zone-mini-btn zone-mini-btn-primary"
                              onClick={() => {
                                soundFx.playPop();
                                props.onFocusZone(z);
                              }}
                            >
                              Zoom to {precisionMeters} m
                            </button>
                            {props.onOpenVes && (
                              <button
                                type="button"
                                className={`zone-mini-btn${ves ? " zone-mini-btn-ves-done" : " zone-mini-btn-ves"}`}
                                onClick={() => {
                                  soundFx.playPop();
                                  props.onOpenVes?.(z);
                                }}
                              >
                                {ves ? "Edit VES" : "VES Survey"}
                              </button>
                            )}
                            <button
                              type="button"
                              className="zone-mini-btn"
                              onClick={() => {
                                soundFx.playChime();
                                props.onOpenZone(z);
                              }}
                            >
                              Details
                            </button>
                          </div>

                          {z.factors && <FactorBars factors={z.factors} />}

                          <ul className="zone-reasons">
                            {z.reasons.map((r, i) => (
                              <li key={i}>{r}</li>
                            ))}
                          </ul>
                        </li>
                      );
                    })}
                  </ol>
                </>
              )}

              {analysis.fieldAdvisory && <p className="advisory-note">{analysis.fieldAdvisory}</p>}
            </>
          )}
        </section>
      )}
    </>
  );
}
