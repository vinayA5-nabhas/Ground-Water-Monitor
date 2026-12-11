import { createLogger } from "./logger";
import type { NominatimPlace } from "./types";

const log = createLogger("google-maps");

export interface GMapLatLng {
  lat(): number;
  lng(): number;
}

export interface GMapLatLngLiteral {
  lat: number;
  lng: number;
}

export interface GMapLatLngBounds {
  getSouthWest(): GMapLatLng;
  getNorthEast(): GMapLatLng;
  extend(point: GMapLatLng | GMapLatLngLiteral): GMapLatLngBounds;
}

export interface GMapPoint {
  x: number;
  y: number;
}

export interface GMapProjection {
  fromLatLngToContainerPixel(latLng: GMapLatLng | GMapLatLngLiteral): GMapPoint | null;
}

export interface GMapListener {
  remove(): void;
}

export interface GMapMouseEvent {
  latLng?: GMapLatLng | null;
}

export interface GMapInstance {
  setMapTypeId(mapTypeId: string): void;
  setOptions(options: Record<string, unknown>): void;
  setCenter(latLng: GMapLatLngLiteral): void;
  panTo(latLng: GMapLatLngLiteral): void;
  setZoom(zoom: number): void;
  getZoom(): number | undefined;
  getCenter(): GMapLatLng | undefined;
  fitBounds(bounds: GMapLatLngBounds | { north: number; south: number; east: number; west: number }, padding?: number): void;
  addListener(eventName: string, handler: (...args: unknown[]) => void): GMapListener;
}

export interface GMapOverlayView {
  setMap(map: GMapInstance | null): void;
  getProjection(): GMapProjection | null | undefined;
  onAdd?: () => void;
  draw?: () => void;
  onRemove?: () => void;
}

export interface GMapPolygon {
  setMap(map: GMapInstance | null): void;
}

export interface GMapCircle {
  setMap(map: GMapInstance | null): void;
  setCenter(center: GMapLatLngLiteral): void;
  setRadius(radius: number): void;
}

interface GPlaceResult {
  displayName?: string | null;
  formattedAddress?: string | null;
  location?: GMapLatLng | null;
  viewport?: GMapLatLngBounds | null;
  types?: string[] | null;
}

interface GGeocodeResult {
  formatted_address?: string;
  types?: string[];
  geometry?: {
    location?: GMapLatLng;
    viewport?: GMapLatLngBounds;
  };
}

export interface GoogleMapsNamespace {
  importLibrary: (name: string) => Promise<Record<string, unknown>>;
  Map: new (el: HTMLElement, opts: Record<string, unknown>) => GMapInstance;
  LatLng: new (lat: number, lng: number) => GMapLatLng;
  LatLngBounds: new (sw?: GMapLatLngLiteral, ne?: GMapLatLngLiteral) => GMapLatLngBounds;
  OverlayView: new () => GMapOverlayView;
  Polygon: new (opts: Record<string, unknown>) => GMapPolygon;
  Circle: new (opts: Record<string, unknown>) => GMapCircle;
  event?: {
    removeListener(listener: GMapListener): void;
  };
}

interface GoogleWindow extends Window {
  google?: {
    maps?: GoogleMapsNamespace;
  };
  __aquaglobeGoogleMapsInit?: () => void;
  gm_authFailure?: () => void;
}

const GOOGLE_MAPS_API_KEY = (import.meta.env.VITE_GOOGLE_MAPS_API_KEY ?? "").trim();

export function getGoogleMapsApiKey(): string {
  return GOOGLE_MAPS_API_KEY;
}

export function hasGoogleMapsKey(): boolean {
  return GOOGLE_MAPS_API_KEY.length > 0;
}

let loadPromise: Promise<GoogleMapsNamespace> | null = null;
const authFailureListeners = new Set<() => void>();

export function onGoogleMapsAuthFailure(cb: () => void): () => void {
  authFailureListeners.add(cb);
  return () => {
    authFailureListeners.delete(cb);
  };
}

/**
 * Dynamically loads the official Google Maps JavaScript API using VITE_GOOGLE_MAPS_API_KEY.
 * Supports both the no-card Maps Demo Key (developers.google.com/maps/demo-key) and standard keys.
 */
export function loadGoogleMaps(): Promise<GoogleMapsNamespace> {
  if (!GOOGLE_MAPS_API_KEY) {
    return Promise.reject(
      new Error("Missing VITE_GOOGLE_MAPS_API_KEY. Add your Google Maps API key or Maps Demo Key in frontend/.env.local.")
    );
  }

  const win = window as GoogleWindow;
  if (win.google?.maps?.importLibrary) {
    return Promise.resolve(win.google.maps);
  }

  if (loadPromise) return loadPromise;

  win.gm_authFailure = () => {
    log.error("Google Maps authentication failed — check API key restrictions or daily demo quota.");
    authFailureListeners.forEach((fn) => fn());
  };

  loadPromise = new Promise<GoogleMapsNamespace>((resolve, reject) => {
    const existing = document.querySelector<HTMLScriptElement>('script[data-aquaglobe-gmaps="1"]');
    if (existing) {
      existing.addEventListener("load", () => {
        if (win.google?.maps) resolve(win.google.maps);
        else reject(new Error("Google Maps script loaded without google.maps namespace."));
      });
      existing.addEventListener("error", () => reject(new Error("Failed to load Google Maps JavaScript API.")));
      return;
    }

    const callbackName = "__aquaglobeGoogleMapsInit";
    win[callbackName] = () => {
      delete win[callbackName];
      if (win.google?.maps) {
        log.info("Google Maps JavaScript API loaded");
        resolve(win.google.maps);
      } else {
        loadPromise = null;
        reject(new Error("Google Maps JavaScript API initialized without google.maps."));
      }
    };

    const script = document.createElement("script");
    script.dataset.aquaglobeGmaps = "1";
    script.async = true;
    script.defer = true;
    const params = new URLSearchParams({
      key: GOOGLE_MAPS_API_KEY,
      v: "weekly",
      loading: "async",
      callback: callbackName,
    });
    script.src = `https://maps.googleapis.com/maps/api/js?${params.toString()}`;
    script.onerror = () => {
      delete win[callbackName];
      loadPromise = null;
      reject(new Error("Failed to load Google Maps JavaScript API. Check your network or API key."));
    };
    document.head.appendChild(script);
  });

  return loadPromise;
}

function viewportToBoundingBox(viewport?: GMapLatLngBounds | null): [string, string, string, string] | undefined {
  if (!viewport) return undefined;
  try {
    const sw = viewport.getSouthWest();
    const ne = viewport.getNorthEast();
    const south = sw.lat();
    const west = sw.lng();
    const north = ne.lat();
    const east = ne.lng();
    if ([south, north, west, east].every(Number.isFinite)) {
      return [String(south), String(north), String(west), String(east)];
    }
  } catch {
    /* ignore viewport conversion errors */
  }
  return undefined;
}

/**
 * Searches Google Places (New) biased toward Telangana/India, falling back to Google Geocoder.
 * Returns results normalized to NominatimPlace so TopHud and App work without changes.
 */
export async function searchGooglePlaces(query: string): Promise<NominatimPlace[]> {
  const q = query.trim();
  if (!q || !hasGoogleMapsKey()) return [];

  const gmaps = await loadGoogleMaps();

  // 1. Prefer Places API (New) Place.searchByText — supported by Maps Demo Key and standard keys
  try {
    const placesLib = (await gmaps.importLibrary("places")) as {
      Place?: {
        searchByText?: (req: Record<string, unknown>) => Promise<{ places?: GPlaceResult[] }>;
      };
    };

    if (placesLib.Place?.searchByText) {
      const { places } = await placesLib.Place.searchByText({
        textQuery: q,
        fields: ["displayName", "formattedAddress", "location", "viewport", "types"],
        locationBias: { south: 15.8, west: 77.2, north: 19.9, east: 81.3 },
        region: "in",
        language: "en",
        maxResultCount: 6,
      });

      if (Array.isArray(places) && places.length > 0) {
        const mapped: NominatimPlace[] = [];
        for (const p of places) {
          if (!p.location) continue;
          const lat = p.location.lat();
          const lon = p.location.lng();
          if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
          const name = (p.displayName ?? "").trim();
          const addr = (p.formattedAddress ?? "").trim();
          const displayName =
            name && addr && !addr.toLowerCase().startsWith(name.toLowerCase())
              ? `${name}, ${addr}`
              : addr || name;
          if (!displayName) continue;
          mapped.push({
            display_name: displayName,
            lat: String(lat),
            lon: String(lon),
            type: p.types?.[0]?.replace(/_/g, " ") ?? "place",
            boundingbox: viewportToBoundingBox(p.viewport),
          });
        }
        if (mapped.length > 0) return mapped;
      }
    }
  } catch (err) {
    log.warn("Google Places searchByText unavailable; trying Google Geocoder", err);
  }

  // 2. Fallback to Google Geocoding API
  try {
    const geoLib = (await gmaps.importLibrary("geocoding")) as {
      Geocoder?: new () => {
        geocode: (req: Record<string, unknown>) => Promise<{ results?: GGeocodeResult[] }>;
      };
    };
    if (geoLib.Geocoder) {
      const geocoder = new geoLib.Geocoder();
      const res = await geocoder.geocode({ address: q, region: "in" });
      const results = res.results ?? [];
      return results
        .map((r): NominatimPlace | null => {
          const loc = r.geometry?.location;
          if (!loc || !r.formatted_address) return null;
          return {
            display_name: r.formatted_address,
            lat: String(loc.lat()),
            lon: String(loc.lng()),
            type: r.types?.[0]?.replace(/_/g, " ") ?? "place",
            boundingbox: viewportToBoundingBox(r.geometry?.viewport),
          };
        })
        .filter((x): x is NominatimPlace => x !== null)
        .slice(0, 6);
    }
  } catch (err) {
    log.warn("Google Geocoder unavailable", err);
  }

  return [];
}

export interface GPlacePrediction {
  placeId?: string;
  text?: { text?: string };
  mainText?: { text?: string };
  secondaryText?: { text?: string };
  types?: string[];
  toPlace: () => {
    displayName?: string | null;
    formattedAddress?: string | null;
    location?: GMapLatLng | null;
    viewport?: GMapLatLngBounds | null;
    types?: string[] | null;
    fetchFields: (req: { fields: string[] }) => Promise<unknown>;
  };
}

export interface GoogleAutocompleteItem {
  id: string;
  mainText: string;
  secondaryText: string;
  fullText: string;
  typeLabel: string;
  prediction: GPlacePrediction;
}

/**
 * Creates a fresh Places AutocompleteSessionToken so all keystrokes + final Place selection
 * are grouped into a single billing/quota session (per Google Maps Places API New best practices).
 */
export async function createGoogleSessionToken(): Promise<unknown | null> {
  if (!hasGoogleMapsKey()) return null;
  try {
    const gmaps = await loadGoogleMaps();
    const placesLib = (await gmaps.importLibrary("places")) as {
      AutocompleteSessionToken?: new () => unknown;
    };
    return placesLib.AutocompleteSessionToken ? new placesLib.AutocompleteSessionToken() : null;
  } catch {
    return null;
  }
}

/**
 * Real-time type-ahead predictions powered by Google Places API (New) AutocompleteSuggestion.
 */
export async function fetchGoogleAutocomplete(
  input: string,
  sessionToken?: unknown
): Promise<GoogleAutocompleteItem[]> {
  const q = input.trim();
  if (q.length < 2 || !hasGoogleMapsKey()) return [];

  const gmaps = await loadGoogleMaps();
  const placesLib = (await gmaps.importLibrary("places")) as {
    AutocompleteSuggestion?: {
      fetchAutocompleteSuggestions?: (req: Record<string, unknown>) => Promise<{
        suggestions?: Array<{ placePrediction?: GPlacePrediction }>;
      }>;
    };
  };

  const fetchFn = placesLib.AutocompleteSuggestion?.fetchAutocompleteSuggestions;
  if (!fetchFn) return [];

  const req: Record<string, unknown> = {
    input: q,
    locationBias: { south: 15.8, west: 77.2, north: 19.9, east: 81.3 },
    language: "en",
    region: "in",
  };
  if (sessionToken) {
    req.sessionToken = sessionToken;
  }

  const { suggestions } = await fetchFn(req);
  if (!Array.isArray(suggestions)) return [];

  const items: GoogleAutocompleteItem[] = [];
  for (const s of suggestions) {
    const pred = s.placePrediction;
    if (!pred) continue;
    const fullText = (pred.text?.text ?? "").trim();
    const mainText = (pred.mainText?.text ?? fullText.split(",")[0] ?? "").trim();
    const secondaryText = (pred.secondaryText?.text ?? "").trim();
    if (!mainText && !fullText) continue;
    const rawType = pred.types?.find((t) => t !== "point_of_interest" && t !== "establishment" && t !== "geocode")
      ?? pred.types?.[0]
      ?? "place";
    items.push({
      id: pred.placeId ?? fullText,
      mainText: mainText || fullText,
      secondaryText,
      fullText: fullText || [mainText, secondaryText].filter(Boolean).join(", "),
      typeLabel: rawType.replace(/_/g, " "),
      prediction: pred,
    });
  }
  return items.slice(0, 6);
}

/**
 * Resolves a clicked Google PlacePrediction into exact coordinates + viewport bounds,
 * automatically concluding the active AutocompleteSessionToken.
 */
export async function resolveGooglePrediction(
  item: GoogleAutocompleteItem
): Promise<NominatimPlace | null> {
  const place = item.prediction.toPlace();
  await place.fetchFields({
    fields: ["displayName", "formattedAddress", "location", "viewport", "types"],
  });
  if (!place.location) return null;
  const lat = place.location.lat();
  const lon = place.location.lng();
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;

  const name = (place.displayName ?? item.mainText ?? "").trim();
  const addr = (place.formattedAddress ?? item.fullText ?? "").trim();
  const displayName =
    name && addr && !addr.toLowerCase().startsWith(name.toLowerCase())
      ? `${name}, ${addr}`
      : addr || name;

  return {
    display_name: displayName,
    lat: String(lat),
    lon: String(lon),
    type: place.types?.[0]?.replace(/_/g, " ") ?? item.typeLabel,
    boundingbox: viewportToBoundingBox(place.viewport),
  };
}

/**
 * Reverse-geocodes exact coordinates via Google Geocoding API so searching lat/lng shows the
 * real nearby village, road, or locality name just like Google Maps.
 */
export async function reverseGeocodeGoogle(lat: number, lon: number): Promise<string | null> {
  if (!hasGoogleMapsKey()) return null;
  try {
    const gmaps = await loadGoogleMaps();
    const geoLib = (await gmaps.importLibrary("geocoding")) as {
      Geocoder?: new () => {
        geocode: (req: Record<string, unknown>) => Promise<{ results?: GGeocodeResult[] }>;
      };
    };
    if (!geoLib.Geocoder) return null;
    const geocoder = new geoLib.Geocoder();
    const res = await geocoder.geocode({ location: { lat, lng: lon } });
    const best = res.results?.[0]?.formatted_address?.trim();
    return best || null;
  } catch (err) {
    log.debug("reverse geocode unavailable", err);
    return null;
  }
}

export interface GMap3DCenter {
  lat: number;
  lng: number;
  altitude?: number;
}

export interface GMap3DCamera {
  center: GMap3DCenter;
  range?: number;
  tilt?: number;
  heading?: number;
  roll?: number;
}

export interface GMap3DElement extends HTMLElement {
  center?: GMap3DCenter;
  range?: number;
  tilt?: number;
  heading?: number;
  roll?: number;
  mode?: string;
  defaultUIHidden?: boolean;
  defaultUIDisabled?: boolean;
  gestureHandling?: string;
  flyCameraTo?: (options: { endCamera: GMap3DCamera; durationMillis?: number }) => void;
  stopCameraAnimation?: () => void;
}

export interface GMarker3DInteractiveElement extends HTMLElement {
  position?: GMap3DCenter;
  altitudeMode?: string;
  title: string;
  label?: string;
  extruded?: boolean;
  sizePreserved?: boolean;
  zIndex?: number;
}

export interface GPolygon3DElement extends HTMLElement {
  outerCoordinates?: GMap3DCenter[];
  altitudeMode?: string;
  fillColor?: string;
  strokeColor?: string;
  strokeWidth?: number;
  drawsOccludedSegments?: boolean;
}

export interface GPinElement {
  element?: HTMLElement;
}

export interface GMaps3DLibrary {
  Map3DElement?: new (opts?: Record<string, unknown>) => GMap3DElement;
  Marker3DInteractiveElement?: new (opts?: Record<string, unknown>) => GMarker3DInteractiveElement;
  Marker3DElement?: new (opts?: Record<string, unknown>) => GMarker3DInteractiveElement;
  Polygon3DElement?: new (opts?: Record<string, unknown>) => GPolygon3DElement;
  MapMode?: {
    HYBRID?: string;
    SATELLITE?: string;
    ROADMAP?: string;
  };
  AltitudeMode?: {
    CLAMP_TO_GROUND?: string;
    RELATIVE_TO_GROUND?: string;
    ABSOLUTE?: string;
  };
}

export interface GMarkerLibrary {
  PinElement?: new (opts?: Record<string, unknown>) => GPinElement;
}
