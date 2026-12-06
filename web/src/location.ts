// Finds the most precise current position the browser will give. No DOM or Firebase here.
//
// One high-accuracy fix with maximumAge 0 (no cached position). If it is worse than
// GOOD_ENOUGH_ACCURACY_M, keep listening with watchPosition for up to WATCH_DURATION_MS and
// use the best fix seen, then clear the watch.

export const GEOLOCATION_TIMEOUT_MS = 10_000;
export const GOOD_ENOUGH_ACCURACY_M = 100;
export const WATCH_DURATION_MS = 8_000;
/** Fixes worse than this get the "looks rough" warning. */
export const ROUGH_ACCURACY_M = 500;

export const ROUGH_LOCATION_WARNING =
  "Your location looks rough. Type your address or turn on Precise Location for this browser.";

export const POSITION_OPTIONS: PositionOptions = {
  enableHighAccuracy: true,
  maximumAge: 0,
  timeout: GEOLOCATION_TIMEOUT_MS,
};

export interface Fix {
  lat: number;
  lng: number;
  /** Meters, 95% confidence radius as the browser reports it. */
  accuracy: number;
}

/** The parts of navigator.geolocation we use, so tests can pass a fake. */
export interface GeolocationLike {
  getCurrentPosition(success: PositionCallback, error?: PositionErrorCallback | null, options?: PositionOptions): void;
  watchPosition(success: PositionCallback, error?: PositionErrorCallback | null, options?: PositionOptions): number;
  clearWatch(watch_id: number): void;
}

export interface TimerLike {
  set(callback: () => void, ms: number): unknown;
  clear(handle: unknown): void;
}

const DEFAULT_TIMERS: TimerLike = {
  set: (callback, ms) => setTimeout(callback, ms),
  clear: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

export type LocationFailureKind = "denied" | "unavailable" | "timeout" | "unsupported";

export class LocationFailure extends Error {
  constructor(readonly kind: LocationFailureKind) {
    super(`Location failed: ${kind}`);
    this.name = "LocationFailure";
  }
}

export function to_fix(position: GeolocationPosition): Fix {
  return { lat: position.coords.latitude, lng: position.coords.longitude, accuracy: position.coords.accuracy };
}

/** The fix with the smallest accuracy radius, ignoring fixes without a usable one. */
export function best_fix(fixes: readonly Fix[]): Fix | null {
  let best: Fix | null = null;
  for (const fix of fixes) {
    if (!Number.isFinite(fix.accuracy) || fix.accuracy < 0) {
      continue;
    }
    if (best === null || fix.accuracy < best.accuracy) {
      best = fix;
    }
  }
  return best;
}

/** "Accurate to about 12 m", plus the rough-location warning above ROUGH_ACCURACY_M. */
export function accuracy_message(accuracy_m: number): { text: string; warning: string | null } {
  const rounded = accuracy_m < 100 ? Math.max(1, Math.round(accuracy_m)) : Math.round(accuracy_m / 10) * 10;
  return {
    text: `Accurate to about ${rounded.toLocaleString("en-US")} m`,
    warning: accuracy_m > ROUGH_ACCURACY_M ? ROUGH_LOCATION_WARNING : null,
  };
}

function failure_kind(error: GeolocationPositionError): LocationFailureKind {
  if (error.code === 1) {
    return "denied";
  }
  return error.code === 3 ? "timeout" : "unavailable";
}

/**
 * Resolves with the best fix, or rejects with a LocationFailure. A failing first request
 * rejects; errors while watching are ignored and the best fix so far is used.
 */
export function get_precise_fix(geolocation: GeolocationLike | undefined, timers: TimerLike = DEFAULT_TIMERS): Promise<Fix> {
  return new Promise((resolve, reject) => {
    if (!geolocation) {
      reject(new LocationFailure("unsupported"));
      return;
    }
    geolocation.getCurrentPosition(
      (position) => {
        const first = to_fix(position);
        if (first.accuracy <= GOOD_ENOUGH_ACCURACY_M) {
          resolve(first);
          return;
        }
        const fixes: Fix[] = [first];
        let done = false;
        let watch_id: number | null = null;
        let timer: unknown = null;
        const finish = (): void => {
          if (done) {
            return;
          }
          done = true;
          if (watch_id !== null) {
            geolocation.clearWatch(watch_id);
          }
          if (timer !== null) {
            timers.clear(timer);
          }
          resolve(best_fix(fixes) ?? first);
        };
        timer = timers.set(finish, WATCH_DURATION_MS);
        watch_id = geolocation.watchPosition(
          (next) => {
            const fix = to_fix(next);
            fixes.push(fix);
            if (fix.accuracy <= GOOD_ENOUGH_ACCURACY_M) {
              finish();
            }
          },
          () => {
            // Keep the best fix so far; the timer still ends the watch.
          },
          POSITION_OPTIONS,
        );
        // A fake or synchronous watch may have finished before watch_id was assigned.
        if (done) {
          geolocation.clearWatch(watch_id);
        }
      },
      (error) => reject(new LocationFailure(failure_kind(error))),
      POSITION_OPTIONS,
    );
  });
}
