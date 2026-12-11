import { useCallback, useEffect, useRef, useState } from "react";
import type { FormEvent, KeyboardEvent as ReactKeyboardEvent } from "react";
import { searchGlobalPlaces } from "../api";
import { formatCoords, parseCoordinates } from "../domain";
import {
  createGoogleSessionToken,
  fetchGoogleAutocomplete,
  hasGoogleMapsKey,
  resolveGooglePrediction,
} from "../googleMapsLoader";
import type { GoogleAutocompleteItem } from "../googleMapsLoader";
import { soundFx } from "../soundFx";
import type { MapViewMode, NominatimPlace, Station } from "../types";

type SuggestionItem =
  | { kind: "coords"; key: string; lat: number; lon: number; title: string; subtitle: string; tag: string }
  | { kind: "station"; key: string; station: Station; title: string; subtitle: string; tag: string }
  | { kind: "google"; key: string; item: GoogleAutocompleteItem; title: string; subtitle: string; tag: string }
  | { kind: "place"; key: string; place: NominatimPlace; title: string; subtitle: string; tag: string };

interface TopHudProps {
  stations: Station[];
  soundOn: boolean;
  drawerOpen: boolean;
  viewMode: MapViewMode;
  detectMode?: boolean;
  baseLayer: "satellite" | "streets";
  showLabels: boolean;
  hasActiveSearchPin?: boolean;
  onToggleMenu: () => void;
  onToggleSound: () => void;
  onFocusTelangana: () => void;
  onResetGlobe: () => void;
  onToggleViewMode: () => void;
  onToggleBaseLayer: () => void;
  onToggleLabels: () => void;
  onSelectStation: (station: Station) => void;
  onSelectPlace: (place: NominatimPlace) => void;
  onSelectCoordinates?: (lat: number, lon: number, rawLabel?: string) => void;
  onClearSearch?: () => void;
}

export function TopHud({
  stations,
  soundOn,
  drawerOpen,
  viewMode,
  detectMode = false,
  baseLayer,
  showLabels,
  hasActiveSearchPin = false,
  onToggleMenu,
  onToggleSound,
  onFocusTelangana,
  onResetGlobe,
  onToggleViewMode,
  onToggleBaseLayer,
  onToggleLabels,
  onSelectStation,
  onSelectPlace,
  onSelectCoordinates,
  onClearSearch,
}: TopHudProps) {
  const [query, setQuery] = useState("");
  const [suggestions, setSuggestions] = useState<SuggestionItem[]>([]);
  const [dropdownOpen, setDropdownOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);
  const [searching, setSearching] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const shellRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const sessionTokenRef = useRef<unknown | null>(null);
  const reqSeqRef = useRef(0);
  const suppressNextEffectRef = useRef(false);

  const closeDropdown = useCallback(() => {
    setDropdownOpen(false);
    setActiveIndex(-1);
  }, []);

  const setCommittedQuery = useCallback((nextValue: string) => {
    reqSeqRef.current++;
    suppressNextEffectRef.current = true;
    setSuggestions([]);
    setDropdownOpen(false);
    setActiveIndex(-1);
    setQuery(nextValue);
  }, []);

  // Close dropdown on outside click
  useEffect(() => {
    const onPointerDown = (e: MouseEvent) => {
      if (shellRef.current && !shellRef.current.contains(e.target as Node)) {
        closeDropdown();
      }
    };
    document.addEventListener("mousedown", onPointerDown);
    return () => document.removeEventListener("mousedown", onPointerDown);
  }, [closeDropdown]);

  const matchLocalStations = useCallback(
    (q: string): SuggestionItem[] => {
      const norm = q.trim().toLowerCase();
      if (!norm) return [];
      return stations
        .filter(
          (st) =>
            st.stationCode.toLowerCase().includes(norm) ||
            st.name.toLowerCase().includes(norm) ||
            st.basin.toLowerCase().includes(norm)
        )
        .slice(0, 3)
        .map((st) => ({
          kind: "station" as const,
          key: `st-${st.id}`,
          station: st,
          title: `${st.stationCode} · ${st.name}`,
          subtitle: `${st.basin} basin`,
          tag: "STATION",
        }));
    },
    [stations]
  );

  // Live Google Maps-style type-ahead autocomplete while typing
  useEffect(() => {
    if (suppressNextEffectRef.current) {
      suppressNextEffectRef.current = false;
      return;
    }
    const trimmed = query.trim();
    setNotice(null);

    if (!trimmed) {
      setSuggestions([]);
      setDropdownOpen(false);
      setActiveIndex(-1);
      sessionTokenRef.current = null;
      return;
    }

    // If the user typed or pasted coordinates, show no distracting place-name dropdown —
    // just offer a single clean coordinate jump row (and Enter / > jumps immediately).
    const parsedCoords = parseCoordinates(trimmed);
    if (parsedCoords) {
      const formatted = formatCoords(parsedCoords.lat, parsedCoords.lon);
      setSuggestions([
        {
          kind: "coords",
          key: `coords-${formatted}`,
          lat: parsedCoords.lat,
          lon: parsedCoords.lon,
          title: formatted,
          subtitle: "Pin exact coordinates on map · Press Enter",
          tag: "PIN",
        },
      ]);
      setActiveIndex(0);
      setDropdownOpen(true);
      setSearching(false);
      return;
    }

    const localMatches = matchLocalStations(trimmed);
    if (trimmed.length < 2) {
      setSuggestions(localMatches);
      setDropdownOpen(localMatches.length > 0);
      setActiveIndex(-1);
      return;
    }

    // Show instant local matches immediately while remote autocomplete loads
    if (localMatches.length > 0) {
      setSuggestions(localMatches);
      setDropdownOpen(true);
    }

    const seq = ++reqSeqRef.current;
    const timer = window.setTimeout(async () => {
      setSearching(true);
      try {
        let remoteItems: SuggestionItem[] = [];

        if (hasGoogleMapsKey()) {
          if (!sessionTokenRef.current) {
            sessionTokenRef.current = await createGoogleSessionToken();
          }
          try {
            const googlePreds = await fetchGoogleAutocomplete(trimmed, sessionTokenRef.current);
            if (seq !== reqSeqRef.current) return;
            remoteItems = googlePreds.map((item) => ({
              kind: "google" as const,
              key: `g-${item.id}`,
              item,
              title: item.mainText,
              subtitle: item.secondaryText,
              tag: item.typeLabel.toUpperCase().slice(0, 12),
            }));
          } catch {
            // Fall through to searchGlobalPlaces fallback
          }
        }

        if (remoteItems.length === 0) {
          const fallbackPlaces = await searchGlobalPlaces(trimmed);
          if (seq !== reqSeqRef.current) return;
          remoteItems = fallbackPlaces.map((place, idx) => {
            const parts = place.display_name.split(",").map((p) => p.trim());
            return {
              kind: "place" as const,
              key: `p-${idx}-${place.lat}-${place.lon}`,
              place,
              title: parts[0] || place.display_name,
              subtitle: parts.slice(1).join(", "),
              tag: (place.type ?? "PLACE").toUpperCase().slice(0, 12),
            };
          });
        }

        if (seq !== reqSeqRef.current) return;
        const combined = [...localMatches, ...remoteItems].slice(0, 7);
        setSuggestions(combined);
        setDropdownOpen(combined.length > 0);
        setActiveIndex(-1);
      } catch {
        if (seq !== reqSeqRef.current) return;
        setSuggestions(localMatches);
        setDropdownOpen(localMatches.length > 0);
      } finally {
        if (seq === reqSeqRef.current) setSearching(false);
      }
    }, 240);

    return () => {
      window.clearTimeout(timer);
    };
  }, [query, matchLocalStations]);

  const jumpToCoordinates = useCallback(
    (lat: number, lon: number) => {
      const formatted = formatCoords(lat, lon);
      setNotice(null);
      setCommittedQuery(formatted);
      inputRef.current?.blur();
      soundFx.playChime();
      if (onSelectCoordinates) {
        onSelectCoordinates(lat, lon, formatted);
      } else {
        onSelectPlace({
          display_name: formatted,
          lat: String(lat),
          lon: String(lon),
          type: "coordinates",
        });
      }
    },
    [setCommittedQuery, onSelectCoordinates, onSelectPlace]
  );

  const commitSuggestion = useCallback(
    async (item: SuggestionItem) => {
      if (item.kind === "coords") {
        jumpToCoordinates(item.lat, item.lon);
        return;
      }

      if (item.kind === "station") {
        setNotice(null);
        setCommittedQuery(`${item.station.stationCode} · ${item.station.name}`);
        inputRef.current?.blur();
        soundFx.playChime();
        onSelectStation(item.station);
        return;
      }

      if (item.kind === "place") {
        setNotice(null);
        setCommittedQuery(item.place.display_name);
        inputRef.current?.blur();
        soundFx.playChime();
        onSelectPlace(item.place);
        return;
      }

      // Google PlacePrediction -> resolve geometry & conclude session token
      setSearching(true);
      closeDropdown();
      setNotice(null);
      try {
        const resolved = await resolveGooglePrediction(item.item);
        sessionTokenRef.current = null;
        if (resolved) {
          setCommittedQuery(resolved.display_name);
          inputRef.current?.blur();
          soundFx.playChime();
          onSelectPlace(resolved);
          return;
        }
        // Fallback if fetchFields returned no location
        const fallback = await searchGlobalPlaces(item.item.fullText);
        if (fallback.length > 0) {
          setCommittedQuery(fallback[0].display_name);
          inputRef.current?.blur();
          soundFx.playChime();
          onSelectPlace(fallback[0]);
        } else {
          setNotice("Could not resolve place coordinates.");
        }
      } catch {
        setNotice("Place lookup failed. Try again.");
      } finally {
        setSearching(false);
      }
    },
    [closeDropdown, setCommittedQuery, jumpToCoordinates, onSelectPlace, onSelectStation]
  );

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const trimmed = query.trim();
    if (!trimmed) return;

    // 1. Direct coordinates or pasted Google Maps URL -> jump & pin IMMEDIATELY (no dropdown!)
    const coords = parseCoordinates(trimmed);
    if (coords) {
      jumpToCoordinates(coords.lat, coords.lon);
      return;
    }

    // 2. If user highlighted a suggestion with arrow keys, commit it
    if (dropdownOpen && activeIndex >= 0 && activeIndex < suggestions.length) {
      await commitSuggestion(suggestions[activeIndex]);
      return;
    }

    // 3. Exact station code match (e.g., "ST-01")
    const exactStation = stations.find(
      (st) => st.stationCode.toLowerCase() === trimmed.toLowerCase()
    );
    if (exactStation) {
      setNotice(null);
      setCommittedQuery(`${exactStation.stationCode} · ${exactStation.name}`);
      inputRef.current?.blur();
      soundFx.playChime();
      onSelectStation(exactStation);
      return;
    }

    // 4. Commit top live autocomplete match immediately (just like hitting Enter in Google Maps)
    if (suggestions.length > 0) {
      await commitSuggestion(suggestions[0]);
      return;
    }

    // 5. Fast-Enter before debounce finished -> direct Google Places / Geocoder lookup & jump to #1 result
    const seq = ++reqSeqRef.current;
    setSearching(true);
    setNotice(null);
    closeDropdown();
    try {
      const results = await searchGlobalPlaces(trimmed);
      if (seq !== reqSeqRef.current) return;
      if (results.length > 0) {
        const best = results[0];
        setCommittedQuery(best.display_name);
        inputRef.current?.blur();
        soundFx.playChime();
        onSelectPlace(best);
      } else {
        setNotice(`No place found for "${trimmed}".`);
      }
    } catch {
      if (seq !== reqSeqRef.current) return;
      setNotice("Search unavailable right now.");
    } finally {
      if (seq === reqSeqRef.current) setSearching(false);
    }
  };

  const handleKeyDown = (e: ReactKeyboardEvent<HTMLInputElement>) => {
    if (!dropdownOpen || suggestions.length === 0) {
      if (e.key === "Escape") {
        setNotice(null);
        inputRef.current?.blur();
      }
      return;
    }
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setActiveIndex((prev) => (prev + 1) % suggestions.length);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActiveIndex((prev) => (prev <= 0 ? suggestions.length - 1 : prev - 1));
    } else if (e.key === "Escape") {
      e.preventDefault();
      closeDropdown();
    }
  };

  const handleClear = () => {
    reqSeqRef.current++;
    setQuery("");
    setSuggestions([]);
    setNotice(null);
    closeDropdown();
    sessionTokenRef.current = null;
    onClearSearch?.();
    inputRef.current?.focus();
  };

  return (
    <header className="top-hud">
      <div className="top-hud-left">
        <button
          type="button"
          className={`glass-btn icon-btn${drawerOpen ? " is-open" : ""}`}
          aria-label={drawerOpen ? "Close stations drawer" : "Open stations drawer"}
          aria-expanded={drawerOpen}
          onClick={onToggleMenu}
        >
          <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
            <line x1="4" y1="7" x2="20" y2="7" />
            <line x1="4" y1="12" x2="20" y2="12" />
            <line x1="4" y1="17" x2="20" y2="17" />
          </svg>
        </button>

        <button
          type="button"
          className="glass-btn top-action-btn"
          title="Focus Telangana"
          onClick={() => {
            soundFx.playPop();
            onFocusTelangana();
          }}
        >
          <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <circle cx="12" cy="12" r="4" />
            <line x1="12" y1="2" x2="12" y2="5" />
            <line x1="12" y1="19" x2="12" y2="22" />
            <line x1="2" y1="12" x2="5" y2="12" />
            <line x1="19" y1="12" x2="22" y2="12" />
          </svg>
          <span className="top-action-label">Focus Telangana</span>
        </button>
      </div>

      <div className="search-shell" ref={shellRef}>
        <form className="glass-search" onSubmit={handleSubmit} role="search">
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
            onChange={(e) => setQuery(e.target.value)}
            onFocus={() => {
              if (suggestions.length > 0) setDropdownOpen(true);
            }}
            onKeyDown={handleKeyDown}
            placeholder="Search place, village, ST-01, or lat, lng..."
            aria-label="Search place, station, or coordinates"
            autoComplete="off"
            spellCheck={false}
          />

          {(query || hasActiveSearchPin) && (
            <button
              type="button"
              className="search-clear-btn"
              aria-label="Clear search"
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
            disabled={searching}
            aria-label="Search"
          >
            {searching ? (
              <span className="btn-spinner" aria-hidden="true" />
            ) : (
              <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                <polyline points="9 18 15 12 9 6" />
              </svg>
            )}
          </button>
        </form>

        {dropdownOpen && suggestions.length > 0 && (
          <div className="glass-dropdown" role="listbox" aria-label="Search suggestions">
            {suggestions.map((item, idx) => (
              <button
                key={item.key}
                type="button"
                role="option"
                aria-selected={idx === activeIndex}
                className={`search-item${idx === activeIndex ? " is-active" : ""}`}
                onMouseDown={(ev) => {
                  // Prevent input blur before click fires
                  ev.preventDefault();
                }}
                onMouseEnter={() => setActiveIndex(idx)}
                onClick={() => {
                  void commitSuggestion(item);
                }}
              >
                <span className="search-item-text">
                  <span className="search-item-title">{item.title}</span>
                  {item.subtitle && <span className="search-item-sub">{item.subtitle}</span>}
                </span>
                <span className={`search-tag${item.kind === "coords" ? " search-tag-pin" : ""}`}>
                  {item.tag}
                </span>
              </button>
            ))}
          </div>
        )}

        {notice && !dropdownOpen && (
          <div className="glass-dropdown search-notice" role="status">
            {notice}
          </div>
        )}
      </div>

      <div className="top-hud-right">
        {baseLayer === "satellite" && (
          <button
            type="button"
            className={`glass-btn top-labels-btn${showLabels ? " is-on" : ""}`}
            aria-pressed={showLabels}
            onClick={() => {
              soundFx.playPop();
              onToggleLabels();
            }}
          >
            <span className="pill-key top-labels-key">Labels</span>
            <span className="pill-val">{showLabels ? "ON" : "OFF"}</span>
          </button>
        )}

        <button
          type="button"
          className={`glass-btn sound-btn${soundOn ? "" : " muted"}`}
          aria-pressed={soundOn}
          title={soundOn ? "Mute sound effects" : "Enable sound effects"}
          onClick={onToggleSound}
        >
          {soundOn ? (
            <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" />
              <path d="M15.54 8.46a5 5 0 0 1 0 7.07" />
              <path d="M19.07 4.93a10 10 0 0 1 0 14.14" />
            </svg>
          ) : (
            <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" />
              <line x1="23" y1="9" x2="17" y2="15" />
              <line x1="17" y1="9" x2="23" y2="15" />
            </svg>
          )}
          <span className="sound-label">{soundOn ? "SFX ON" : "SFX OFF"}</span>
        </button>
      </div>

      <div className="top-sub-controls">
        <button
          type="button"
          className="glass-btn sub-control-pill"
          onClick={() => {
            soundFx.playPop();
            onResetGlobe();
          }}
        >
          <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <circle cx="12" cy="12" r="10" />
            <line x1="2" y1="12" x2="22" y2="12" />
            <path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z" />
          </svg>
          <span>Full Globe</span>
        </button>

        <button
          type="button"
          className={`glass-btn sub-control-pill sub-view-pill${viewMode === "3d" ? " is-3d" : " is-2d"}`}
          disabled={detectMode && viewMode === "2d"}
          title={
            detectMode && viewMode === "2d"
              ? "Finish or cancel Detect Bore Zone to switch back to 3D Globe"
              : viewMode === "3d"
                ? "Switch to 2D Hybrid map for precision plotting"
                : "Switch back to 3D Earth Globe"
          }
          onClick={() => {
            soundFx.playPop();
            onToggleViewMode();
          }}
        >
          <span className="pill-key">View</span>
          <span className="pill-val">{viewMode === "3d" ? "3D Globe" : "2D Scan"}</span>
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
