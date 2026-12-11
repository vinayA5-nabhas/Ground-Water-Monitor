import { useEffect, useRef, useState } from "react";
import {
  cellSizeMeters,
  formatCoords,
  formatDistance,
  formatDms,
  googleDirectionsUrl,
  googleSearchUrl,
  GRADE_BANDS,
  nearestPoint,
} from "../domain";
import { createLogger } from "../logger";
import { soundFx } from "../soundFx";
import type { BoreAnalysisResponse, CandidateZone, VillageWell } from "../types";

const log = createLogger("zone-dialog");

interface ZoneDialogProps {
  zone: CandidateZone | null;
  analysis: BoreAnalysisResponse | null;
  villages: VillageWell[];
  onClose: () => void;
  onShowOnGlobe: (zone: CandidateZone) => void;
}

function zoneTier(score: number): "excellent" | "good" | "moderate" | "low" {
  if (score >= GRADE_BANDS.EXCELLENT) return "excellent";
  if (score >= GRADE_BANDS.GOOD) return "good";
  if (score >= GRADE_BANDS.MODERATE) return "moderate";
  return "low";
}

/** Popup with a candidate zone's coordinates, Google Maps links and the facts behind the score. */
export function ZoneDialog({ zone, analysis, villages, onClose, onShowOnGlobe }: ZoneDialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [copyState, setCopyState] = useState<"idle" | "copied" | "failed">("idle");

  // Keep the native modal in step with the selected zone.
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (zone && !dialog.open) {
      log.info(`opened zone #${zone.rank}`, { lat: zone.lat, lon: zone.lon, score: zone.suitabilityScore });
      dialog.showModal();
    } else if (!zone && dialog.open) {
      dialog.close();
    }
  }, [zone]);

  useEffect(() => {
    setCopyState("idle");
  }, [zone]);

  async function copyCoordinates(target: CandidateZone) {
    const text = formatCoords(target.lat, target.lon);
    try {
      await navigator.clipboard.writeText(text);
      soundFx.playPop();
      setCopyState("copied");
      log.info("coordinates copied", { zone: target.rank, text });
    } catch (err) {
      // Clipboard access is blocked on some non-HTTPS origins; the text stays selectable.
      setCopyState("failed");
      log.warn("clipboard write failed; the user can copy the text by hand", err);
    }
  }

  const cell = analysis && zone ? cellSizeMeters(analysis.cellLatStep, analysis.cellLonStep, zone.lat) : null;
  const nearby = zone ? nearestPoint(zone.lat, zone.lon, villages) : null;
  const tier = zone ? zoneTier(zone.suitabilityScore) : "low";

  return (
    <dialog
      ref={dialogRef}
      className="zone-dialog"
      aria-labelledby="zone-dialog-title"
      onClose={onClose}
      onClick={(e) => {
        // A click on the dialog itself (not its content) is a click on the backdrop.
        if (e.target === dialogRef.current) dialogRef.current?.close();
      }}
    >
      {zone && (
        <div className="zone-dialog-body">
          <header className="zone-dialog-head">
            <div>
              <div className="zone-dialog-badges">
                <span className="code-badge">Zone #{zone.rank}</span>
                <span className={`zone-score score-${tier}`}>{zone.suitabilityScore}/100</span>
              </div>
              <h3 id="zone-dialog-title">
                {zone.grade} · score {zone.suitabilityScore}/100
              </h3>
            </div>
            <button
              type="button"
              className="glass-btn mini-btn"
              aria-label="Close zone details"
              onClick={() => dialogRef.current?.close()}
            >
              <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round">
                <line x1="6" y1="6" x2="18" y2="18" />
                <line x1="18" y1="6" x2="6" y2="18" />
              </svg>
            </button>
          </header>

          <section className="zone-coords" aria-label="Coordinates">
            <div className="coord-row">
              <span>Decimal</span>
              <code>{formatCoords(zone.lat, zone.lon)}</code>
            </div>
            <div className="coord-row">
              <span>Degrees</span>
              <code>
                {formatDms(zone.lat, "N", "S")} {formatDms(zone.lon, "E", "W")}
              </code>
            </div>

            <div className="coord-actions">
              <button type="button" className="glass-btn action-sm" onClick={() => copyCoordinates(zone)}>
                Copy coordinates
              </button>
              <a
                className="glass-btn action-sm link-btn"
                href={googleSearchUrl(zone.lat, zone.lon)}
                target="_blank"
                rel="noopener noreferrer"
              >
                Open in Google Maps
              </a>
              <a
                className="glass-btn action-sm link-btn"
                href={googleDirectionsUrl(zone.lat, zone.lon)}
                target="_blank"
                rel="noopener noreferrer"
              >
                Directions
              </a>
            </div>
            <p className={`copy-status${copyState === "copied" ? " copy-ok" : ""}`} role="status">
              {copyState === "copied"
                ? "Copied to clipboard."
                : copyState === "failed"
                  ? "Copy failed. Select the coordinates above and copy them."
                  : ""}
            </p>
          </section>

          <dl className="zone-facts">
            <div>
              <dt>Depth to water (estimated)</dt>
              <dd>{zone.estimatedWaterDepthMeters != null ? `${zone.estimatedWaterDepthMeters} m` : "not available"}</dd>
            </div>
            <div>
              <dt>Ground elevation</dt>
              <dd>{zone.elevationMeters != null ? `${zone.elevationMeters} m` : "not available"}</dd>
            </div>
            <div>
              <dt>Suggested drilling radius</dt>
              <dd>about {zone.targetRadiusMeters} m</dd>
            </div>
            <div>
              <dt>Confidence</dt>
              <dd>{zone.confidence}</dd>
            </div>
            <div>
              <dt>Nearest telemetry station</dt>
              <dd>
                {zone.nearestStationCode ? `${zone.nearestStationCode}, ${zone.nearestStationKm} km` : "none nearby"}
              </dd>
            </div>
            <div>
              <dt>Nearest water body</dt>
              <dd>
                {zone.nearestWaterBody
                  ? `${zone.nearestWaterBody}, ${zone.nearestWaterKm} km`
                  : "none mapped in the box"}
              </dd>
            </div>
            <div className="zone-fact-wide">
              <dt>Nearest village well</dt>
              <dd>
                {nearby ? (
                  <>
                    {nearby.item.name}, {formatDistance(nearby.distanceM)}
                    <small>
                      {" "}
                      · {nearby.item.depthM} m deep · {nearby.item.yieldLps} LPS · unverified
                    </small>
                  </>
                ) : (
                  "none loaded"
                )}
              </dd>
            </div>
          </dl>

          <p className="zone-precision">
            The marked point is the centre of the best-scoring scan cell
            {cell ? ` (about ${cell.eastWestM} m east–west by ${cell.northSouthM} m north–south)` : ""}. The strongest
            ground can be anywhere inside that cell, so check it on site with a resistivity survey before drilling.
          </p>

          <div className="zone-dialog-foot">
            <button type="button" className="glass-btn action-sm primary-btn" onClick={() => onShowOnGlobe(zone)}>
              Show on globe
            </button>
          </div>
        </div>
      )}
    </dialog>
  );
}
