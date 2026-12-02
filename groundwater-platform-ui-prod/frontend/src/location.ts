/*
 * Browser location with a "best fix" window. The first GPS reading is often rough, so this keeps
 * watching for a short time and reports the most accurate reading it has seen.
 */
import { createLogger } from "./logger";

const log = createLogger("location");

export interface GpsFix {
  lat: number;
  lon: number;
  /** Radius, in metres, within which the true position is expected to lie (68% confidence). */
  accuracyM: number;
  takenAt: number;
}

export interface AccuracyVerdict {
  level: "excellent" | "good" | "fair" | "poor";
  label: string;
  advice: string;
}

/** Plain-language rating of a fix's accuracy. */
export function accuracyVerdict(accuracyM: number): AccuracyVerdict {
  if (accuracyM <= 10) {
    return { level: "excellent", label: "Excellent", advice: "Good enough to mark a borewell site." };
  }
  if (accuracyM <= 30) {
    return { level: "good", label: "Good", advice: "Usable for a site visit. Confirm on the ground." };
  }
  if (accuracyM <= 100) {
    return { level: "fair", label: "Fair", advice: "Wait for a better fix, or move to open sky." };
  }
  return {
    level: "poor",
    label: "Poor",
    advice: "Do not rely on this position yet. Move outdoors and wait for a better fix.",
  };
}

/** Turns a geolocation error code into a message the user can act on. */
export function describeGeoError(err: { code: number }): string {
  switch (err.code) {
    case 1:
      return "Location permission is off for this site. Allow location in your browser's site settings, then try again.";
    case 2:
      return "Your position is unavailable. Turn on device location (GPS) and try again.";
    case 3:
      return "No position fix yet. Move outdoors or near a window and try again.";
    default:
      return "Could not get your location.";
  }
}

export interface BestFixRequest {
  /** Stop early once a fix at least this accurate arrives. */
  targetAccuracyM?: number;
  /** Stop waiting after this long and use the best fix so far. */
  maxWaitMs?: number;
  /** Called each time a more accurate fix arrives, so the UI can update while waiting. */
  onProgress?: (fix: GpsFix) => void;
}

/**
 * Watches the device position for a short window and resolves with the most accurate fix seen.
 * Rejects only when there is no fix at all (permission refused, GPS off, or timed out with nothing).
 */
export function acquireBestFix(request: BestFixRequest = {}): { result: Promise<GpsFix>; cancel: () => void } {
  const targetAccuracyM = request.targetAccuracyM ?? 15;
  const maxWaitMs = request.maxWaitMs ?? 20000;

  let best: GpsFix | null = null;
  let watchId: number | null = null;
  let timer: number | undefined;
  let finished = false;
  let resolveResult: (fix: GpsFix) => void = () => {};
  let rejectResult: (err: Error) => void = () => {};
  const result = new Promise<GpsFix>((resolve, reject) => {
    resolveResult = resolve;
    rejectResult = reject;
  });

  const stop = () => {
    finished = true;
    if (watchId !== null && "geolocation" in navigator) {
      navigator.geolocation.clearWatch(watchId);
    }
    window.clearTimeout(timer);
  };

  const finish = () => {
    if (finished) return;
    if (best) {
      log.info("best fix", { accuracyM: Math.round(best.accuracyM) });
      stop();
      resolveResult(best);
    } else {
      stop();
      rejectResult(new Error("No position fix yet. Move outdoors or near a window and try again."));
    }
  };

  if (!("geolocation" in navigator)) {
    log.warn("this browser has no geolocation support");
    finished = true;
    rejectResult(new Error("This browser cannot provide your location."));
    return { result, cancel: () => {} };
  }

  watchId = navigator.geolocation.watchPosition(
    (pos) => {
      if (finished) return;
      const fix: GpsFix = {
        lat: pos.coords.latitude,
        lon: pos.coords.longitude,
        accuracyM: pos.coords.accuracy,
        takenAt: pos.timestamp,
      };
      if (!best || fix.accuracyM < best.accuracyM) {
        best = fix;
        request.onProgress?.(fix);
      }
      if (best.accuracyM <= targetAccuracyM) {
        finish();
      }
    },
    (err) => {
      log.warn("geolocation error", { code: err.code, message: err.message });
      if (best) {
        finish();
      } else {
        stop();
        rejectResult(new Error(describeGeoError(err)));
      }
    },
    { enableHighAccuracy: true, maximumAge: 0, timeout: maxWaitMs }
  );

  timer = window.setTimeout(finish, maxWaitMs);

  return {
    result,
    cancel: () => {
      if (finished) return;
      stop();
      rejectResult(new Error("Cancelled"));
    },
  };
}
