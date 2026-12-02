import { formatArea } from "../domain";

interface BoundaryBannerProps {
  corners: number;
  areaSqM: number | null;
  scanning: boolean;
  onUndo: () => void;
  onAnalyse: () => void;
  onCancel: () => void;
}

/** Shown while the user taps the corners of their land. */
export function BoundaryBanner({ corners, areaSqM, scanning, onUndo, onAnalyse, onCancel }: BoundaryBannerProps) {
  const ready = corners >= 3 && !scanning;
  return (
    <section className="glass-card boundary-banner" aria-label="Land boundary">
      <div className="boundary-text">
        <div className="boundary-title-row">
          <span className="live-dot" aria-hidden="true" />
          <strong>Draw your land boundary</strong>
        </div>
        <p>Tap each corner in turn (at least three). Drag the map to move between corners.</p>
        <p className="boundary-stats" role="status">
          Corners: {corners}
          {areaSqM !== null ? ` · Area so far: ${formatArea(areaSqM)}` : ""}
        </p>
      </div>
      <div className="boundary-actions">
        <button type="button" className="glass-btn banner-btn" onClick={onUndo} disabled={corners === 0}>
          Undo
        </button>
        <button type="button" className="glass-btn banner-btn" onClick={onCancel}>
          Cancel
        </button>
        <button type="button" className="glass-btn banner-btn primary-btn" onClick={onAnalyse} disabled={!ready}>
          Analyse boundary
        </button>
      </div>
    </section>
  );
}
