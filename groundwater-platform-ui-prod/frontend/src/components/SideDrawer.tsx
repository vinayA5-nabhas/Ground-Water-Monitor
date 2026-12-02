import { levelStatus, statusLabel } from "../domain";
import { soundFx } from "../soundFx";
import type { BasinSummary, Station } from "../types";

interface SideDrawerProps {
  open: boolean;
  basins: BasinSummary[];
  visibleStations: Station[];
  totalStations: number;
  activeBasin: string;
  baseLayer: "satellite" | "streets";
  showLabels: boolean;
  onClose: () => void;
  onSelectBasin: (basin: string) => void;
  onSelectStation: (station: Station) => void;
  onFocusTelangana: () => void;
  onResetGlobe: () => void;
  onToggleBaseLayer: () => void;
  onToggleLabels: () => void;
}

export function SideDrawer({
  open,
  basins,
  visibleStations,
  totalStations,
  activeBasin,
  baseLayer,
  showLabels,
  onClose,
  onSelectBasin,
  onSelectStation,
  onFocusTelangana,
  onResetGlobe,
  onToggleBaseLayer,
  onToggleLabels,
}: SideDrawerProps) {
  return (
    <>
      {open && <div className="drawer-scrim" aria-hidden="true" onClick={onClose} />}
      {/* `inert` removes the closed drawer from the tab order and the accessibility tree, not just from view. */}
      <aside className={`glass-drawer${open ? "" : " closed"}`} inert={!open} aria-label="Map controls and stations">
        <div className="drawer-header">
          <div className="brand-lockup">
            <span className="brand-mark" aria-hidden="true">
              <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M12 2.69l5.66 5.66a8 8 0 1 1-11.31 0z" />
              </svg>
            </span>
            <div>
              <h1>AquaGlobe</h1>
              <p className="subtitle">Telangana Groundwater Intelligence</p>
            </div>
          </div>
          <button type="button" className="glass-btn mini-btn" aria-label="Close menu" onClick={onClose}>
            <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round">
              <line x1="6" y1="6" x2="18" y2="18" />
              <line x1="18" y1="6" x2="6" y2="18" />
            </svg>
          </button>
        </div>

        <div className="drawer-controls">
          <div className="control-grid">
            <button
              type="button"
              className="glass-btn action-pill"
              onClick={() => {
                soundFx.playChime();
                onFocusTelangana();
              }}
            >
              <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <circle cx="12" cy="12" r="3" />
                <path d="M12 2v3M12 19v3M2 12h3M19 12h3" />
              </svg>
              <span>Focus Telangana</span>
            </button>
            <button
              type="button"
              className="glass-btn action-pill"
              onClick={() => {
                soundFx.playPop();
                onResetGlobe();
              }}
            >
              <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <circle cx="12" cy="12" r="9" />
                <line x1="3" y1="12" x2="21" y2="12" />
                <path d="M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18" />
              </svg>
              <span>Full Globe</span>
            </button>
          </div>

          <div className="layer-row">
            <button
              type="button"
              className="glass-btn action-pill layer-btn"
              onClick={() => {
                soundFx.playPop();
                onToggleBaseLayer();
              }}
            >
              <span className="pill-key">Base map</span>
              <span className="pill-val">{baseLayer === "satellite" ? "Satellite" : "Streets"}</span>
            </button>
            <button
              type="button"
              className={`glass-btn action-pill layer-btn${baseLayer === "satellite" && showLabels ? " is-on" : ""}`}
              disabled={baseLayer !== "satellite"}
              title={baseLayer !== "satellite" ? "Labels overlay applies to Satellite layer" : "Toggle place labels and borders"}
              onClick={() => {
                soundFx.playPop();
                onToggleLabels();
              }}
            >
              <span className="pill-key">Labels</span>
              <span className="pill-val">{baseLayer === "satellite" ? (showLabels ? "ON" : "OFF") : "Auto"}</span>
            </button>
          </div>
        </div>

        <section className="drawer-section">
          <h2>River Basins</h2>
          <div className="basin-grid">
            <button
              type="button"
              className={`basin-chip${activeBasin === "ALL" ? " active" : ""}`}
              onClick={() => {
                soundFx.playPop();
                onSelectBasin("ALL");
              }}
            >
              <strong>All Basins</strong>
              <span>{totalStations} wells</span>
            </button>

            {basins.map((b) => (
              <button
                key={b.basin}
                type="button"
                className={`basin-chip${activeBasin === b.basin ? " active" : ""}`}
                onClick={() => {
                  soundFx.playPop();
                  onSelectBasin(b.basin);
                }}
              >
                <strong>{b.basin}</strong>
                <span>
                  {b.stationCount} wells · {b.averageWellDepthMeters}m avg
                </span>
              </button>
            ))}
          </div>
        </section>

        <section className="drawer-section stations-section">
          <div className="section-head">
            <h2>Monitoring Stations</h2>
            <span className="count-pill">{visibleStations.length}</span>
          </div>
          <ul className="station-list">
            {visibleStations.map((s) => {
              const st = levelStatus(
                s.latestWaterLevelMeters,
                s.warningThresholdMeters,
                s.criticalThresholdMeters
              );
              return (
                <li key={s.id}>
                  <button
                    type="button"
                    className="station-row"
                    onClick={() => {
                      soundFx.playChime();
                      onSelectStation(s);
                    }}
                  >
                    <span className="station-row-main">
                      <span className="station-row-top">
                        <span
                          className={`status-dot dot-${st.toLowerCase()}`}
                          title={statusLabel(st)}
                          aria-hidden="true"
                        />
                        <strong className="mono-code">{s.stationCode}</strong>
                        <span className="search-tag">{s.basin}</span>
                      </span>
                      <small>{s.name}</small>
                    </span>
                    <span className="station-depth-col">
                      {s.latestWaterLevelMeters != null ? `${s.latestWaterLevelMeters} m` : "—"}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        </section>
      </aside>
    </>
  );
}
