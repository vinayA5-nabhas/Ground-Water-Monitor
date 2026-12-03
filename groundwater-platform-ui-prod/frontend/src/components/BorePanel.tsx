import { formatArea, formatCoords, formatDistance, googleSearchUrl, GRADE_BANDS } from "../domain";
import { accuracyVerdict } from "../location";
import type { GpsFix } from "../location";
import { soundFx } from "../soundFx";
import type { BoreAnalysisResponse, CandidateZone, FactorScores } from "../types";

/** The village well nearest to the user's location. */
export interface NearbyVillage {
  name: string;
  distanceM: number;
  depthM: number;
  yieldLps: number;
}

interface BorePanelProps {
  detectMode: boolean;
  boundaryMode: boolean;
  scanning: boolean;
  locating: boolean;
  error: string | null;
  analysis: BoreAnalysisResponse | null;
  panelOpen: boolean;
  boundaryAreaSqM: number | null;
  fix: GpsFix | null;
  locateError: string | null;
  fixVillage: NearbyVillage | null;
  showVillages: boolean;
  onToggleDetectMode: () => void;
  onToggleBoundary: () => void;
  onLocate: () => void;
  onScanHere: () => void;
  onToggleVillages: () => void;
  onClearScan: () => void;
  onCancelScan?: () => void;
  onOpenPanel: () => void;
  onClosePanel: () => void;
  onOpenZone: (zone: CandidateZone) => void;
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
  if (props.scanning) return "Scanning terrain, rainfall, waterways & telemetry...";
  if (props.error) return `Scan error: ${props.error}`;
  if (props.analysis) {
    return `${props.analysis.elapsedMs} ms · ${props.analysis.stationsEvaluated} telemetry stations with readings`;
  }
  if (props.fix) return "Your location is marked on the map";
  return "Draw a box, draw a land boundary, or locate yourself";
}

export function BorePanel(props: BorePanelProps) {
  const {
    detectMode,
    boundaryMode,
    scanning,
    locating,
    error,
    analysis,
    panelOpen,
    boundaryAreaSqM,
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
            <rect x="4" y="4" width="16" height="16" rx="2" strokeDasharray="4 2" />
            <circle cx="12" cy="12" r="2.5" />
          </svg>
          <span>{detectMode ? "Drag Box on Map (Cancel)" : "Detect Bore Zone"}</span>
        </button>

        <button
          type="button"
          className={`glass-btn bore-pill${boundaryMode ? " active" : ""}`}
          aria-pressed={boundaryMode}
          onClick={() => {
            soundFx.playPop();
            props.onToggleBoundary();
          }}
        >
          <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <polygon points="5 6 19 4 21 17 8 20 3 13" />
          </svg>
          <span>{boundaryMode ? "Stop drawing" : "Draw land boundary"}</span>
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

        {(hasResults || error !== null) && (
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

          {scanning && (
            <div className="scan-progress-box" aria-live="polite">
              <div className="scan-progress-bar">
                <span className="scan-progress-fill" />
              </div>
              <div className="scan-progress-foot">
                <span>Sampling elevation, waterways, climate &amp; piezometers…</span>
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
                      Scan 500 m box around me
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

          {boundaryAreaSqM !== null && (
            <p className="land-area">
              Land area: <strong>{formatArea(boundaryAreaSqM)}</strong>
            </p>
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
                <p className="field-note">No candidate zones inside this area. Try a larger box or boundary.</p>
              ) : (
                <>
                  <ScoreLegend />
                  <ol className="zone-list">
                    {analysis.recommendations.map((z) => {
                      const tier = scoreTier(z.suitabilityScore);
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
                                Zone #{z.rank} · {z.grade}
                              </strong>
                              <span className={`zone-score score-${tier}`}>{z.suitabilityScore}/100</span>
                            </span>
                            <span className="zone-meta">
                              {z.lat.toFixed(4)}, {z.lon.toFixed(4)} · ~{z.targetRadiusMeters} m radius · Confidence:{" "}
                              {z.confidence}
                            </span>
                          </button>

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
