import { useEffect, useMemo, useState, type FormEvent } from "react";
import { logStationReading } from "../api";
import { formatCoords, levelStatus, newestFirst, statusLabel } from "../domain";
import { soundFx } from "../soundFx";
import type { Reading, StationDetail } from "../types";

interface StationCardProps {
  detail: StationDetail;
  onClose: () => void;
  onRefresh: (stationId: number) => Promise<void>;
}

function formatDate(iso: string): string {
  const t = Date.parse(iso);
  return Number.isNaN(t)
    ? iso
    : new Date(t).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
}

function formatDateTime(iso: string): string {
  const t = Date.parse(iso);
  return Number.isNaN(t) ? iso : new Date(t).toLocaleString();
}

/** Compact SVG trend line of recent water-depth readings (oldest left, newest right). */
function DepthSparkline({
  readings,
  warningM,
  criticalM,
}: {
  readings: Reading[];
  warningM?: number;
  criticalM?: number;
}) {
  const chronological = useMemo(() => [...readings].slice(0, 12).reverse(), [readings]);
  if (chronological.length < 2) return null;

  const w = 280;
  const h = 64;
  const padX = 6;
  const padY = 8;

  const vals = chronological.map((r) => r.waterLevelMeters);
  const refs = [warningM, criticalM].filter((v): v is number => v != null && Number.isFinite(v));
  const minVal = Math.min(...vals) - 1;
  const maxVal = Math.max(...vals, ...refs.filter((r) => r <= Math.max(...vals) * 1.45)) + 1;
  const span = Math.max(0.5, maxVal - minVal);

  const xAt = (i: number) => padX + (i / (chronological.length - 1)) * (w - padX * 2);
  // Larger depth = deeper water table = plotted lower visually
  const yAt = (v: number) => padY + ((v - minVal) / span) * (h - padY * 2);

  const points = chronological.map((r, i) => `${xAt(i).toFixed(1)},${yAt(r.waterLevelMeters).toFixed(1)}`).join(" ");
  const firstX = xAt(0).toFixed(1);
  const lastX = xAt(chronological.length - 1).toFixed(1);
  const lastY = yAt(chronological[chronological.length - 1].waterLevelMeters).toFixed(1);
  const areaPoints = `${firstX},${h - padY} ${points} ${lastX},${h - padY}`;

  const warnY = warningM != null && warningM >= minVal && warningM <= maxVal ? yAt(warningM) : null;
  const critY = criticalM != null && criticalM >= minVal && criticalM <= maxVal ? yAt(criticalM) : null;

  return (
    <div className="sparkline-card" aria-label="Recent water level trend">
      <div className="sparkline-head">
        <span>Depth trend ({chronological.length} readings)</span>
        <span className="sparkline-scale">
          {Math.min(...vals).toFixed(1)}–{Math.max(...vals).toFixed(1)} m
        </span>
      </div>
      <svg className="sparkline-svg" viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" role="img" aria-hidden="true">
        <defs>
          <linearGradient id="gw-spark-fill" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#38e8ff" stopOpacity="0.32" />
            <stop offset="100%" stopColor="#38e8ff" stopOpacity="0.02" />
          </linearGradient>
        </defs>
        {warnY !== null && (
          <line
            x1={padX}
            y1={warnY}
            x2={w - padX}
            y2={warnY}
            stroke="#fbbf24"
            strokeOpacity="0.55"
            strokeWidth="1"
            strokeDasharray="3 3"
          />
        )}
        {critY !== null && (
          <line
            x1={padX}
            y1={critY}
            x2={w - padX}
            y2={critY}
            stroke="#fb7185"
            strokeOpacity="0.65"
            strokeWidth="1"
            strokeDasharray="3 3"
          />
        )}
        <polygon points={areaPoints} fill="url(#gw-spark-fill)" />
        <polyline points={points} fill="none" stroke="#38e8ff" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
        <circle cx={lastX} cy={lastY} r="3.5" fill="#00f5d4" stroke="#08121e" strokeWidth="1.5" />
      </svg>
    </div>
  );
}

export function StationCard({ detail, onClose, onRefresh }: StationCardProps) {
  const { station, readings } = detail;
  const [level, setLevel] = useState("");
  const [source, setSource] = useState("FIELD_CHECK");
  const [status, setStatus] = useState("");
  const [statusKind, setStatusKind] = useState<"idle" | "ok" | "error">("idle");
  const [submitting, setSubmitting] = useState(false);
  const [copiedCoords, setCopiedCoords] = useState(false);

  // Clear form & feedback when switching to a different monitoring station.
  useEffect(() => {
    setLevel("");
    setStatus("");
    setStatusKind("idle");
    setSubmitting(false);
    setCopiedCoords(false);
  }, [station.id]);

  // The API returns readings oldest-first. Sort explicitly so "latest" and "recent" never depend on that order.
  const history = useMemo(() => newestFirst(readings), [readings]);
  const newest = history[0];
  const latestLevel = newest?.waterLevelMeters ?? station.latestWaterLevelMeters ?? null;
  const latestAt = newest?.recordedAt ?? null;
  const levelState = levelStatus(
    latestLevel,
    station.warningThresholdMeters,
    station.criticalThresholdMeters
  );

  async function handleCopyCoords() {
    try {
      await navigator.clipboard.writeText(formatCoords(station.latitude, station.longitude));
      setCopiedCoords(true);
      soundFx.playPop();
      window.setTimeout(() => setCopiedCoords(false), 1800);
    } catch {
      /* clipboard unavailable */
    }
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (submitting) return;
    soundFx.playPop();
    setSubmitting(true);
    setStatus("");
    setStatusKind("idle");
    try {
      await logStationReading(station.id, Number(level), source.trim() || "FIELD_CHECK");
      soundFx.playChime();
      setStatus("Reading saved.");
      setStatusKind("ok");
      setLevel("");
      await onRefresh(station.id);
    } catch (err) {
      setStatus(`Save failed: ${err instanceof Error ? err.message : "unknown error"}`);
      setStatusKind("error");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <section className="glass-card station-card" aria-labelledby="station-card-title">
      <div className="card-header">
        <div className="card-title-group">
          <span className="code-badge">{station.stationCode}</span>
          <h3 id="station-card-title">{station.name}</h3>
          <div className="subtitle-row">
            <p className="subtitle">
              {station.basin} Basin · {station.latitude.toFixed(4)}, {station.longitude.toFixed(4)}
            </p>
            <button
              type="button"
              className="inline-copy-btn"
              title="Copy station coordinates"
              aria-label="Copy station coordinates"
              onClick={handleCopyCoords}
            >
              {copiedCoords ? "Copied" : "Copy"}
            </button>
          </div>
        </div>
        <button
          type="button"
          className="glass-btn mini-btn"
          aria-label="Close details"
          onClick={() => {
            soundFx.playPop();
            onClose();
          }}
        >
          <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round">
            <line x1="6" y1="6" x2="18" y2="18" />
            <line x1="18" y1="6" x2="6" y2="18" />
          </svg>
        </button>
      </div>

      <div className={`status-badge status-${levelState.toLowerCase()}`}>
        <span className={`status-dot dot-${levelState.toLowerCase()}`} aria-hidden="true" />
        {statusLabel(levelState)}
        {levelState !== "NO_DATA" && (
          <span className="status-hint">
            warning at {station.warningThresholdMeters ?? "—"} m · critical at {station.criticalThresholdMeters ?? "—"} m
          </span>
        )}
      </div>

      <div className="stat-row">
        <div className="stat-box stat-primary">
          <span>Latest</span>
          <strong>{latestLevel != null ? `${latestLevel} m` : "—"}</strong>
          {latestAt && <small>{formatDate(latestAt)}</small>}
        </div>
        <div className="stat-box">
          <span>Warning</span>
          <strong>{station.warningThresholdMeters != null ? `${station.warningThresholdMeters} m` : "—"}</strong>
        </div>
        <div className="stat-box">
          <span>Critical</span>
          <strong>{station.criticalThresholdMeters != null ? `${station.criticalThresholdMeters} m` : "—"}</strong>
        </div>
      </div>

      <DepthSparkline
        readings={history}
        warningM={station.warningThresholdMeters}
        criticalM={station.criticalThresholdMeters}
      />

      <form className="reading-form" onSubmit={handleSubmit}>
        <input
          type="number"
          step="0.01"
          min="0"
          max={station.wellDepthMeters}
          placeholder="Depth (m)"
          aria-label="Depth to water in metres"
          value={level}
          onChange={(e) => setLevel(e.target.value)}
          disabled={submitting}
          required
        />
        <input
          type="text"
          placeholder="Source"
          aria-label="Reading source"
          value={source}
          onChange={(e) => setSource(e.target.value)}
          disabled={submitting}
          required
        />
        <button type="submit" className="glass-btn mini-submit primary-btn" disabled={submitting}>
          {submitting ? "…" : "Log"}
        </button>
      </form>
      <p className={`status-msg${statusKind === "error" ? " status-msg-error" : ""}`} role="status">
        {status}
      </p>

      <div className="readings-wrap">
        <h4>Recent readings (newest first)</h4>
        {history.length === 0 ? (
          <p className="field-note">No historical readings recorded for this station yet.</p>
        ) : (
          <ul className="readings-list">
            {history.slice(0, 10).map((r, idx) => (
              <li key={r.id ?? idx}>
                <span className="reading-val">
                  {r.waterLevelMeters} m <small>({r.source || "SENSOR"})</small>
                </span>
                <span className="reading-time">{r.recordedAt ? formatDateTime(r.recordedAt) : ""}</span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}
