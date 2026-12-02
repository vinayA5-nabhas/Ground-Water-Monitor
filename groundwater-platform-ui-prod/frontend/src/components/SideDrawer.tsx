import { levelStatus, statusLabel } from "../domain";
import { soundFx } from "../soundFx";
import type { BasinSummary, Station } from "../types";

interface SideDrawerProps {
  open: boolean;
  basins: BasinSummary[];
  visibleStations: Station[];
  totalStations: number;
  activeBasin: string;
  onClose: () => void;
  onSelectBasin: (basin: string) => void;
  onSelectStation: (station: Station) => void;
}

export function SideDrawer({
  open,
  basins,
  visibleStations,
  totalStations,
  activeBasin,
  onClose,
  onSelectBasin,
  onSelectStation,
}: SideDrawerProps) {
  return (
    <>
      {open && <div className="drawer-scrim" aria-hidden="true" onClick={onClose} />}
      {/* `inert` removes the closed drawer from the tab order and the accessibility tree, not just from view. */}
      <aside className={`glass-drawer${open ? "" : " closed"}`} inert={!open} aria-label="Monitoring stations and river basins">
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
            <span className="count-pill">{visibleStations.length} stations</span>
          </div>
          <ul className="station-list">
            {visibleStations.map((s) => {
              const st = levelStatus(
                s.latestWaterLevelMeters,
                s.warningThresholdMeters,
                s.criticalThresholdMeters
              );
              const stKey = st.toLowerCase();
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
                        <strong className="mono-code">{s.stationCode}</strong>
                        <span className="search-tag">{s.basin}</span>
                        <span className={`station-status-chip chip-${stKey}`}>
                          <span className={`status-dot dot-${stKey}`} aria-hidden="true" />
                          {statusLabel(st)}
                        </span>
                      </span>
                      <span className="station-name">{s.name}</span>
                    </span>
                    <span className="station-depth-col">
                      <span className="station-depth-val">
                        {s.latestWaterLevelMeters != null ? `${s.latestWaterLevelMeters} m` : "—"}
                      </span>
                      <span className="station-depth-lbl">depth</span>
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
