import { useEffect, useRef, useState, type FormEvent } from "react";
import { searchGlobalPlaces } from "../api";
import { soundFx } from "../soundFx";
import type { NominatimPlace, Station } from "../types";

interface SearchResultItem {
  id: string;
  title: string;
  tag: string;
  onSelect: () => void;
}

interface TopHudProps {
  stations: Station[];
  soundOn: boolean;
  drawerOpen?: boolean;
  baseLayer: "satellite" | "streets";
  showLabels: boolean;
  onToggleMenu: () => void;
  onToggleSound: () => void;
  onFocusTelangana: () => void;
  onResetGlobe: () => void;
  onToggleBaseLayer: () => void;
  onToggleLabels: () => void;
  onSelectStation: (station: Station) => void;
  onSelectPlace: (place: NominatimPlace) => void;
}

export function TopHud({
  stations,
  soundOn,
  drawerOpen = false,
  baseLayer,
  showLabels,
  onToggleMenu,
  onToggleSound,
  onFocusTelangana,
  onResetGlobe,
  onToggleBaseLayer,
  onToggleLabels,
  onSelectStation,
  onSelectPlace,
}: TopHudProps) {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<SearchResultItem[]>([]);
  const [open, setOpen] = useState(false);
  const [searching, setSearching] = useState(false);
  const shellRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const searchSeqRef = useRef(0);

  useEffect(() => {
    function handleOutsideClick(e: MouseEvent) {
      if (shellRef.current && !shellRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    }
    document.addEventListener("click", handleOutsideClick);
    return () => document.removeEventListener("click", handleOutsideClick);
  }, []);

  function buildStationMatches(raw: string): SearchResultItem[] {
    const q = raw.trim().toLowerCase();
    if (!q) return [];
    return stations
      .filter(
        (s) =>
          s.stationCode.toLowerCase().includes(q) ||
          s.name.toLowerCase().includes(q) ||
          s.basin.toLowerCase().includes(q)
      )
      .slice(0, 6)
      .map((s) => ({
        id: `st-${s.id}`,
        title: `${s.stationCode} — ${s.name}`,
        tag: s.basin,
        onSelect: () => {
          soundFx.playChime();
          setOpen(false);
          onSelectStation(s);
        },
      }));
  }

  function handleInputChange(value: string) {
    setQuery(value);
    const matches = buildStationMatches(value);
    setResults(matches);
    setOpen(matches.length > 0);
  }

  function handleClear() {
    searchSeqRef.current++;
    setQuery("");
    setResults([]);
    setOpen(false);
    setSearching(false);
    inputRef.current?.focus();
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    soundFx.playPop();
    const q = query.trim();
    if (!q) return;

    const local = stations.find(
      (s) =>
        s.stationCode.toLowerCase() === q.toLowerCase() ||
        s.name.toLowerCase().includes(q.toLowerCase())
    );
    if (local) {
      soundFx.playChime();
      setOpen(false);
      onSelectStation(local);
      return;
    }

    const seq = ++searchSeqRef.current;
    setSearching(true);
    try {
      const places = await searchGlobalPlaces(q);
      if (seq !== searchSeqRef.current) return;
      if (!places.length) {
        setResults([
          {
            id: "empty",
            title: `No match found for "${q}"`,
            tag: "No match",
            onSelect: () => setOpen(false),
          },
        ]);
        setOpen(true);
        return;
      }

      setResults(
        places.map((p, idx) => ({
          id: `place-${idx}`,
          title: p.display_name,
          tag: p.type ? p.type.replaceAll("_", " ") : "Place",
          onSelect: () => {
            soundFx.playChime();
            setOpen(false);
            onSelectPlace(p);
          },
        }))
      );
      setOpen(true);
    } catch (err) {
      if (seq !== searchSeqRef.current) return;
      console.error("Geocoding failed:", err);
      // Say something visible; a silent failure looks like the search is broken.
      setResults([
        {
          id: "error",
          title: "Place search is unavailable right now. Please try again.",
          tag: "Error",
          onSelect: () => setOpen(false),
        },
      ]);
      setOpen(true);
    } finally {
      if (seq === searchSeqRef.current) {
        setSearching(false);
      }
    }
  }

  return (
    <header className="top-hud">
      {/* Left: Menu Toggle + Focus Telangana */}
      <div className="top-hud-left">
        <button
          type="button"
          className={`glass-btn icon-btn${drawerOpen ? " is-open" : ""}`}
          aria-label={drawerOpen ? "Close menu" : "Open menu"}
          aria-expanded={drawerOpen}
          title={drawerOpen ? "Close menu" : "Open menu"}
          onClick={onToggleMenu}
        >
          {drawerOpen ? (
            <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
              <line x1="6" y1="6" x2="18" y2="18" />
              <line x1="18" y1="6" x2="6" y2="18" />
            </svg>
          ) : (
            <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
              <line x1="4" y1="7" x2="20" y2="7" />
              <line x1="4" y1="12" x2="16" y2="12" />
              <line x1="4" y1="17" x2="20" y2="17" />
            </svg>
          )}
        </button>

        <button
          type="button"
          className="glass-btn top-action-btn"
          aria-label="Focus Telangana"
          title="Focus Telangana"
          onClick={() => {
            soundFx.playChime();
            onFocusTelangana();
          }}
        >
          <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <circle cx="12" cy="12" r="3" />
            <path d="M12 2v3M12 19v3M2 12h3M19 12h3" />
          </svg>
          <span className="top-action-label">Focus Telangana</span>
        </button>
      </div>

      {/* Center: Command Search Bar */}
      <div className="search-shell" ref={shellRef}>
        <form className="glass-search" autoComplete="off" onSubmit={handleSubmit}>
          <span className="search-lead-icon" aria-hidden="true">
            <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <circle cx="11" cy="11" r="7" />
              <line x1="21" y1="21" x2="16.65" y2="16.65" />
            </svg>
          </span>
          <input
            ref={inputRef}
            type="text"
            value={query}
            onFocus={() => {
              if (results.length > 0) setOpen(true);
            }}
            onChange={(e) => handleInputChange(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                setOpen(false);
                inputRef.current?.blur();
              }
            }}
            placeholder="Search station (ST-01), basin, or place..."
            aria-label="Search globe"
          />
          {query && (
            <button
              type="button"
              className="search-clear-btn"
              aria-label="Clear search"
              title="Clear"
              onClick={handleClear}
            >
              <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round">
                <line x1="6" y1="6" x2="18" y2="18" />
                <line x1="18" y1="6" x2="6" y2="18" />
              </svg>
            </button>
          )}
          <button
            type="submit"
            className="glass-search-btn"
            aria-label="Search"
            title="Search"
            disabled={searching}
          >
            {searching ? (
              <span className="btn-spinner" aria-hidden="true" />
            ) : (
              <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                <polyline points="9 6 15 12 9 18" />
              </svg>
            )}
          </button>
        </form>

        {open && results.length > 0 && (
          <div className="glass-dropdown" role="listbox" aria-label="Search results">
            {results.map((item) => (
              <button key={item.id} type="button" className="search-item" onClick={item.onSelect}>
                <span className="search-item-title">{item.title}</span>
                <span className="search-tag">{item.tag}</span>
              </button>
            ))}
          </div>
        )}
      </div>

      {/* Right: Labels Toggle + Sound Toggle */}
      <div className="top-hud-right">
        <button
          type="button"
          className={`glass-btn top-labels-btn${baseLayer === "satellite" && showLabels ? " is-on" : ""}`}
          disabled={baseLayer !== "satellite"}
          aria-pressed={baseLayer === "satellite" ? showLabels : undefined}
          title={baseLayer !== "satellite" ? "Labels overlay applies to Satellite layer" : "Toggle place labels and borders"}
          onClick={() => {
            soundFx.playPop();
            onToggleLabels();
          }}
        >
          <span className="pill-key top-labels-key">Labels</span>
          <span className="pill-val">{baseLayer === "satellite" ? (showLabels ? "ON" : "OFF") : "Auto"}</span>
        </button>

        <button
          type="button"
          className={`glass-btn sound-btn${soundOn ? "" : " muted"}`}
          aria-pressed={soundOn}
          title="Toggle UI Sounds"
          onClick={onToggleSound}
        >
          <span className="sound-icon" aria-hidden="true">
            {soundOn ? (
              <svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" />
                <path d="M15.54 8.46a5 5 0 0 1 0 7.07" />
                <path d="M19.07 4.93a10 10 0 0 1 0 14.14" />
              </svg>
            ) : (
              <svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" />
                <line x1="23" y1="9" x2="17" y2="15" />
                <line x1="17" y1="9" x2="23" y2="15" />
              </svg>
            )}
          </span>
          <span className="sound-label">{soundOn ? "SFX ON" : "MUTED"}</span>
        </button>
      </div>

      {/* Below Search (Centered): Full Globe + Base Map */}
      <div className="top-sub-controls" role="group" aria-label="Globe and map controls">
        <button
          type="button"
          className="glass-btn sub-control-pill"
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

        <button
          type="button"
          className="glass-btn sub-control-pill sub-layer-pill"
          onClick={() => {
            soundFx.playPop();
            onToggleBaseLayer();
          }}
        >
          <span className="pill-key">Base map</span>
          <span className="pill-val">{baseLayer === "satellite" ? "Satellite" : "Streets"}</span>
        </button>
      </div>
    </header>
  );
}
