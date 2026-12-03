import { useState, type ChangeEvent, type FormEvent } from "react";
import {
  acknowledgeAlert,
  importReadingsCsv,
  resolveAlert,
  searchStationsSpatial,
  startSimulator,
  stopSimulator,
  syncAlerts,
  triggerSimulatorTick,
  updateSimulatorSpeed,
} from "../api";
import { soundFx } from "../soundFx";
import type { WsConnectionState } from "../stompClient";
import type {
  AlertStatus,
  AnomalyAlert,
  BulkImportResult,
  SimulatorStatus,
  StationSearchResult,
} from "../types";

export type OpsTab = "alerts" | "simulator" | "import" | "spatial";

interface OpsPanelProps {
  open: boolean;
  activeTab: OpsTab;
  wsState: WsConnectionState;
  alerts: AnomalyAlert[];
  simulator: SimulatorStatus | null;
  onChangeTab: (tab: OpsTab) => void;
  onClose: () => void;
  onAlertsUpdated: (next: AnomalyAlert[]) => void;
  onAlertSingleUpdated: (updated: AnomalyAlert) => void;
  onSimulatorUpdated: (status: SimulatorStatus) => void;
  onImportComplete: () => void;
  onSelectStationId: (stationId: number) => void;
}

const SAMPLE_CSV = `stationCode,waterLevelMeters,recordedAt,source
ST-01,11.45,2026-11-28T06:00:00Z,CSV_BATCH
ST-02,12.80,2026-11-28T06:00:00Z,CSV_BATCH
ST-03,18.90,2026-11-28T06:00:00Z,CSV_BATCH`;

function formatTime(iso?: string | null): string {
  if (!iso) return "—";
  const t = Date.parse(iso);
  return Number.isNaN(t) ? iso : new Date(t).toLocaleString();
}

export function OpsPanel({
  open,
  activeTab,
  wsState,
  alerts,
  simulator,
  onChangeTab,
  onClose,
  onAlertsUpdated,
  onAlertSingleUpdated,
  onSimulatorUpdated,
  onImportComplete,
  onSelectStationId,
}: OpsPanelProps) {
  // Alerts tab state
  const [statusFilter, setStatusFilter] = useState<AlertStatus | "ALL">("OPEN");
  const [operatorName, setOperatorName] = useState("operator");
  const [alertBusyId, setAlertBusyId] = useState<number | null>(null);
  const [syncingAlerts, setSyncingAlerts] = useState(false);
  const [opsError, setOpsError] = useState<string | null>(null);

  // Simulator tab state
  const [simIntervalMs, setSimIntervalMs] = useState(String(simulator?.intervalMs ?? 3000));
  const [simBatchSize, setSimBatchSize] = useState(String(simulator?.batchSize ?? 3));
  const [simSpikePct, setSimSpikePct] = useState(String(Math.round((simulator?.spikeProbability ?? 0.15) * 100)));
  const [simBusy, setSimBusy] = useState(false);

  // CSV Import tab state
  const [csvText, setCsvText] = useState(SAMPLE_CSV);
  const [dryRun, setDryRun] = useState(true);
  const [atomic, setAtomic] = useState(true);
  const [skipDuplicates, setSkipDuplicates] = useState(true);
  const [importing, setImporting] = useState(false);
  const [importResult, setImportResult] = useState<BulkImportResult | null>(null);

  // Spatial Search tab state
  const [searchMode, setSearchMode] = useState<"radius" | "box">("radius");
  const [centerLat, setCenterLat] = useState("17.44");
  const [centerLon, setCenterLon] = useState("78.498");
  const [radiusKm, setRadiusKm] = useState("45");
  const [minLat, setMinLat] = useState("17.0");
  const [maxLat, setMaxLat] = useState("18.2");
  const [minLon, setMinLon] = useState("78.0");
  const [maxLon, setMaxLon] = useState("79.5");
  const [searchingSpatial, setSearchingSpatial] = useState(false);
  const [spatialResults, setSpatialResults] = useState<StationSearchResult[] | null>(null);

  if (!open) return null;

  const filteredAlerts =
    statusFilter === "ALL" ? alerts : alerts.filter((a) => a.status === statusFilter);
  const openAlertCount = alerts.filter((a) => a.status === "OPEN").length;

  async function handleAck(id: number) {
    setOpsError(null);
    setAlertBusyId(id);
    try {
      const updated = await acknowledgeAlert(id, operatorName.trim() || "operator");
      onAlertSingleUpdated(updated);
      soundFx.playPop();
    } catch (err) {
      setOpsError(err instanceof Error ? err.message : "Failed to acknowledge alert");
    } finally {
      setAlertBusyId(null);
    }
  }

  async function handleResolve(id: number) {
    setOpsError(null);
    setAlertBusyId(id);
    try {
      const updated = await resolveAlert(id);
      onAlertSingleUpdated(updated);
      soundFx.playChime();
    } catch (err) {
      setOpsError(err instanceof Error ? err.message : "Failed to resolve alert");
    } finally {
      setAlertBusyId(null);
    }
  }

  async function handleSyncAlerts() {
    setOpsError(null);
    setSyncingAlerts(true);
    try {
      await syncAlerts();
      const refreshed = await import("../api").then((m) => m.fetchAlerts());
      onAlertsUpdated(refreshed);
      soundFx.playChime();
    } catch (err) {
      setOpsError(err instanceof Error ? err.message : "Alert sync failed");
    } finally {
      setSyncingAlerts(false);
    }
  }

  function currentSimConfig() {
    const interval = Number(simIntervalMs);
    const batch = Number(simBatchSize);
    const spike = Math.max(0, Math.min(100, Number(simSpikePct))) / 100;
    return {
      intervalMs: Number.isFinite(interval) ? interval : 3000,
      batchSize: Number.isFinite(batch) ? batch : 3,
      spikeProbability: Number.isFinite(spike) ? spike : 0.15,
    };
  }

  async function handleStartStopSimulator() {
    setOpsError(null);
    setSimBusy(true);
    try {
      const next = simulator?.running
        ? await stopSimulator()
        : await startSimulator(currentSimConfig());
      onSimulatorUpdated(next);
      soundFx.playChime();
    } catch (err) {
      setOpsError(err instanceof Error ? err.message : "Simulator action failed");
    } finally {
      setSimBusy(false);
    }
  }

  async function handleApplySimSpeed() {
    setOpsError(null);
    setSimBusy(true);
    try {
      const next = await updateSimulatorSpeed(currentSimConfig());
      onSimulatorUpdated(next);
      soundFx.playPop();
    } catch (err) {
      setOpsError(err instanceof Error ? err.message : "Failed to update simulator speed");
    } finally {
      setSimBusy(false);
    }
  }

  async function handleSingleTick() {
    setOpsError(null);
    setSimBusy(true);
    try {
      const next = await triggerSimulatorTick();
      onSimulatorUpdated(next);
      soundFx.playPop();
    } catch (err) {
      setOpsError(err instanceof Error ? err.message : "Simulator tick failed");
    } finally {
      setSimBusy(false);
    }
  }

  function handleCsvFilePick(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    file.text().then((text) => {
      setCsvText(text);
      setImportResult(null);
    });
  }

  async function handleImportSubmit(e: FormEvent) {
    e.preventDefault();
    setOpsError(null);
    setImporting(true);
    setImportResult(null);
    try {
      const result = await importReadingsCsv(csvText, { dryRun, atomic, skipDuplicates });
      setImportResult(result);
      soundFx.playChime();
      if (!result.dryRun && !result.rolledBack && result.insertedCount > 0) {
        onImportComplete();
      }
    } catch (err) {
      setOpsError(err instanceof Error ? err.message : "CSV import failed");
    } finally {
      setImporting(false);
    }
  }

  async function handleSpatialSubmit(e: FormEvent) {
    e.preventDefault();
    setOpsError(null);
    setSearchingSpatial(true);
    try {
      const rows =
        searchMode === "radius"
          ? await searchStationsSpatial({
              lat: Number(centerLat),
              lon: Number(centerLon),
              radiusKm: Number(radiusKm),
            })
          : await searchStationsSpatial({
              minLat: Number(minLat),
              maxLat: Number(maxLat),
              minLon: Number(minLon),
              maxLon: Number(maxLon),
            });
      setSpatialResults(rows);
      soundFx.playPop();
    } catch (err) {
      setOpsError(err instanceof Error ? err.message : "Spatial search failed");
    } finally {
      setSearchingSpatial(false);
    }
  }

  return (
    <section className="glass-card ops-card" aria-label="Live Telemetry Operations">
      <div className="card-header">
        <div className="card-title-group">
          <div className="ops-head-badges">
            <span className="code-badge">TELEMETRY OPS</span>
            <span className={`ws-pill ws-${wsState}`}>
              <span className="ws-dot" aria-hidden="true" />
              {wsState === "connected" ? "STOMP LIVE" : wsState === "connecting" ? "CONNECTING" : "OFFLINE"}
            </span>
          </div>
          <h3>Live Operations</h3>
          <p className="subtitle">
            {openAlertCount} open alert{openAlertCount === 1 ? "" : "s"} ·{" "}
            {simulator?.running ? `Simulator ON (${simulator.intervalMs} ms)` : "Simulator idle"}
          </p>
        </div>
        <button
          type="button"
          className="glass-btn mini-btn"
          aria-label="Close telemetry operations"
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

      <div className="ops-tabs" role="tablist" aria-label="Operations tabs">
        {(
          [
            ["alerts", `Alerts (${openAlertCount})`],
            ["simulator", "Simulator"],
            ["import", "CSV Import"],
            ["spatial", "PostGIS"],
          ] as [OpsTab, string][]
        ).map(([key, label]) => (
          <button
            key={key}
            type="button"
            role="tab"
            aria-selected={activeTab === key}
            className={`ops-tab${activeTab === key ? " active" : ""}`}
            onClick={() => {
              setOpsError(null);
              onChangeTab(key);
            }}
          >
            {label}
          </button>
        ))}
      </div>

      {opsError && <p className="ops-error" role="alert">{opsError}</p>}

      {activeTab === "alerts" && (
        <div className="ops-body">
          <div className="ops-filter-row">
            {(["OPEN", "ACKNOWLEDGED", "RESOLVED", "ALL"] as const).map((st) => (
              <button
                key={st}
                type="button"
                className={`ops-chip${statusFilter === st ? " active" : ""}`}
                onClick={() => setStatusFilter(st)}
              >
                {st}
              </button>
            ))}
            <button
              type="button"
              className="ops-chip ops-sync-btn"
              disabled={syncingAlerts}
              onClick={handleSyncAlerts}
            >
              {syncingAlerts ? "Syncing…" : "Sync"}
            </button>
          </div>

          <label className="ops-inline-field">
            <span>Operator</span>
            <input
              type="text"
              value={operatorName}
              onChange={(e) => setOperatorName(e.target.value)}
              placeholder="operator"
            />
          </label>

          {filteredAlerts.length === 0 ? (
            <p className="field-note">No alerts matching {statusFilter}.</p>
          ) : (
            <ul className="ops-alert-list">
              {filteredAlerts.map((a) => (
                <li key={a.id} className={`ops-alert-item sev-${a.severity.toLowerCase()}`}>
                  <div className="ops-alert-top">
                    <button
                      type="button"
                      className="ops-station-link"
                      onClick={() => onSelectStationId(a.stationId)}
                    >
                      <strong className="mono-code">{a.stationCode}</strong>
                      <span>{a.stationName}</span>
                    </button>
                    <span className={`ops-sev-badge sev-${a.severity.toLowerCase()}`}>{a.severity}</span>
                  </div>
                  <div className="ops-alert-meta">
                    <span className="search-tag">{a.anomalyType.replaceAll("_", " ")}</span>
                    <span className={`ops-status-pill st-${a.status.toLowerCase()}`}>{a.status}</span>
                  </div>
                  <p className="ops-alert-msg">{a.message}</p>
                  <div className="ops-alert-foot">
                    <small>{formatTime(a.detectedAt)}</small>
                    <div className="ops-alert-actions">
                      {a.status === "OPEN" && (
                        <button
                          type="button"
                          className="ops-mini-action"
                          disabled={alertBusyId === a.id}
                          onClick={() => handleAck(a.id)}
                        >
                          Ack
                        </button>
                      )}
                      {a.status !== "RESOLVED" && (
                        <button
                          type="button"
                          className="ops-mini-action ops-mini-resolve"
                          disabled={alertBusyId === a.id}
                          onClick={() => handleResolve(a.id)}
                        >
                          Resolve
                        </button>
                      )}
                    </div>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {activeTab === "simulator" && (
        <div className="ops-body">
          <div className="ops-stat-grid">
            <div className="stat-box stat-primary">
              <span>Status</span>
              <strong>{simulator?.running ? "RUNNING" : "STOPPED"}</strong>
            </div>
            <div className="stat-box">
              <span>Emitted</span>
              <strong>{simulator?.emittedReadings ?? 0}</strong>
            </div>
            <div className="stat-box">
              <span>Spikes</span>
              <strong>{simulator?.simulatedSpikes ?? 0}</strong>
            </div>
          </div>

          <div className="ops-form-grid">
            <label className="ops-field">
              <span>Interval (ms)</span>
              <input
                type="number"
                min="500"
                max="60000"
                step="500"
                value={simIntervalMs}
                onChange={(e) => setSimIntervalMs(e.target.value)}
              />
            </label>
            <label className="ops-field">
              <span>Batch / tick</span>
              <input
                type="number"
                min="1"
                max="25"
                value={simBatchSize}
                onChange={(e) => setSimBatchSize(e.target.value)}
              />
            </label>
            <label className="ops-field">
              <span>Spike chance (%)</span>
              <input
                type="number"
                min="0"
                max="100"
                value={simSpikePct}
                onChange={(e) => setSimSpikePct(e.target.value)}
              />
            </label>
          </div>

          <div className="ops-btn-row">
            <button
              type="button"
              className="glass-btn action-sm primary-btn"
              disabled={simBusy}
              onClick={handleStartStopSimulator}
            >
              {simulator?.running ? "Stop Simulator" : "Start Simulator"}
            </button>
            <button
              type="button"
              className="glass-btn action-sm"
              disabled={simBusy}
              onClick={handleSingleTick}
            >
              Single Tick
            </button>
            <button
              type="button"
              className="glass-btn action-sm"
              disabled={simBusy}
              onClick={handleApplySimSpeed}
            >
              Apply Speed
            </button>
          </div>

          <p className="field-note">
            Spawns Java 21 virtual threads per station tick and pushes live readings to <code>/topic/readings</code> and alerts to{" "}
            <code>/topic/alerts</code>.
          </p>
          {simulator?.lastTickAt && (
            <p className="field-note">Last tick: {formatTime(simulator.lastTickAt)}</p>
          )}
        </div>
      )}

      {activeTab === "import" && (
        <form className="ops-body" onSubmit={handleImportSubmit}>
          <div className="ops-file-row">
            <label className="glass-btn action-sm ops-file-label">
              <span>Choose .csv file</span>
              <input type="file" accept=".csv,text/csv,text/plain" onChange={handleCsvFilePick} hidden />
            </label>
            <button
              type="button"
              className="glass-btn action-sm"
              onClick={() => {
                setCsvText(SAMPLE_CSV);
                setImportResult(null);
              }}
            >
              Load Sample
            </button>
          </div>

          <textarea
            className="ops-csv-textarea"
            rows={6}
            value={csvText}
            onChange={(e) => setCsvText(e.target.value)}
            placeholder="stationCode,waterLevelMeters,recordedAt,source"
            aria-label="CSV readings payload"
            required
          />

          <div className="ops-checks">
            <label>
              <input type="checkbox" checked={dryRun} onChange={(e) => setDryRun(e.target.checked)} />
              <span>Dry run (validate only)</span>
            </label>
            <label>
              <input type="checkbox" checked={atomic} onChange={(e) => setAtomic(e.target.checked)} />
              <span>Atomic rollback on error</span>
            </label>
            <label>
              <input
                type="checkbox"
                checked={skipDuplicates}
                onChange={(e) => setSkipDuplicates(e.target.checked)}
              />
              <span>Skip duplicate timestamps</span>
            </label>
          </div>

          <button type="submit" className="glass-btn action-sm primary-btn" disabled={importing}>
            {importing ? "Processing CSV…" : dryRun ? "Validate CSV (Dry Run)" : "Import CSV Readings"}
          </button>

          {importResult && (
            <div className="ops-import-summary">
              <div className="ops-stat-grid">
                <div className="stat-box">
                  <span>Inserted</span>
                  <strong>{importResult.insertedCount}</strong>
                </div>
                <div className="stat-box">
                  <span>Skipped</span>
                  <strong>{importResult.skippedDuplicates}</strong>
                </div>
                <div className="stat-box">
                  <span>Errors</span>
                  <strong>{importResult.errorCount}</strong>
                </div>
              </div>
              <p className="field-note">
                {importResult.dryRun
                  ? "Dry run complete — database unchanged."
                  : importResult.rolledBack
                    ? "Atomic transaction rolled back due to row errors."
                    : "Batch committed successfully."}
              </p>
              {importResult.errors.length > 0 && (
                <ul className="ops-error-list">
                  {importResult.errors.slice(0, 8).map((err, i) => (
                    <li key={`${err.rowNumber}-${i}`}>
                      <strong>Row {err.rowNumber}:</strong> {err.reason}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </form>
      )}

      {activeTab === "spatial" && (
        <form className="ops-body" onSubmit={handleSpatialSubmit}>
          <div className="ops-filter-row">
            <button
              type="button"
              className={`ops-chip${searchMode === "radius" ? " active" : ""}`}
              onClick={() => setSearchMode("radius")}
            >
              Radius (ST_DWithin)
            </button>
            <button
              type="button"
              className={`ops-chip${searchMode === "box" ? " active" : ""}`}
              onClick={() => setSearchMode("box")}
            >
              Bounding Box
            </button>
          </div>

          {searchMode === "radius" ? (
            <div className="ops-form-grid">
              <label className="ops-field">
                <span>Lat</span>
                <input type="number" step="any" value={centerLat} onChange={(e) => setCenterLat(e.target.value)} required />
              </label>
              <label className="ops-field">
                <span>Lon</span>
                <input type="number" step="any" value={centerLon} onChange={(e) => setCenterLon(e.target.value)} required />
              </label>
              <label className="ops-field">
                <span>Radius (km)</span>
                <input type="number" step="any" min="0.1" value={radiusKm} onChange={(e) => setRadiusKm(e.target.value)} required />
              </label>
            </div>
          ) : (
            <div className="ops-form-grid ops-form-grid-2">
              <label className="ops-field">
                <span>Min Lat</span>
                <input type="number" step="any" value={minLat} onChange={(e) => setMinLat(e.target.value)} required />
              </label>
              <label className="ops-field">
                <span>Max Lat</span>
                <input type="number" step="any" value={maxLat} onChange={(e) => setMaxLat(e.target.value)} required />
              </label>
              <label className="ops-field">
                <span>Min Lon</span>
                <input type="number" step="any" value={minLon} onChange={(e) => setMinLon(e.target.value)} required />
              </label>
              <label className="ops-field">
                <span>Max Lon</span>
                <input type="number" step="any" value={maxLon} onChange={(e) => setMaxLon(e.target.value)} required />
              </label>
            </div>
          )}

          <button type="submit" className="glass-btn action-sm primary-btn" disabled={searchingSpatial}>
            {searchingSpatial ? "Querying PostGIS…" : "Search Stations"}
          </button>

          {spatialResults && (
            <ul className="ops-spatial-list">
              {spatialResults.length === 0 ? (
                <li className="field-note">No monitoring stations inside this spatial query.</li>
              ) : (
                spatialResults.map((st) => (
                  <li key={st.id}>
                    <button
                      type="button"
                      className="station-row"
                      onClick={() => onSelectStationId(st.id)}
                    >
                      <span className="station-row-main">
                        <span className="station-row-top">
                          <strong className="mono-code">{st.stationCode}</strong>
                          <span className="search-tag">{st.basin}</span>
                        </span>
                        <span className="station-name">{st.name}</span>
                      </span>
                      <span className="station-depth-col">
                        <span className="station-depth-val">
                          {st.distanceKm != null ? `${st.distanceKm.toFixed(1)} km` : `${st.latestWaterLevelMeters ?? "—"} m`}
                        </span>
                        <span className="station-depth-lbl">{st.distanceKm != null ? "dist" : "depth"}</span>
                      </span>
                    </button>
                  </li>
                ))
              )}
            </ul>
          )}
        </form>
      )}
    </section>
  );
}
