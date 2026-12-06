import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  accuracy_message,
  best_fix,
  get_precise_fix,
  LocationFailure,
  POSITION_OPTIONS,
  ROUGH_LOCATION_WARNING,
  WATCH_DURATION_MS,
  type GeolocationLike,
} from "../src/location";

function position(accuracy: number, lat = 40.1, lng = -83.05): GeolocationPosition {
  return { coords: { latitude: lat, longitude: lng, accuracy }, timestamp: Date.now() } as GeolocationPosition;
}

/** A controllable navigator.geolocation. */
function fake_geolocation() {
  const state = {
    current: null as { success: PositionCallback; error?: PositionErrorCallback | null; options?: PositionOptions } | null,
    watch: null as { success: PositionCallback; options?: PositionOptions } | null,
    cleared: [] as number[],
    watch_calls: 0,
  };
  const geolocation: GeolocationLike = {
    getCurrentPosition(success, error, options) {
      state.current = { success, error, options };
    },
    watchPosition(success, _error, options) {
      state.watch_calls += 1;
      state.watch = { success, options };
      return 7;
    },
    clearWatch(id) {
      state.cleared.push(id);
    },
  };
  return { geolocation, state };
}

describe("best_fix", () => {
  it("picks the smallest accuracy radius from several positions", () => {
    const fixes = [
      { lat: 1, lng: 1, accuracy: 850 },
      { lat: 2, lng: 2, accuracy: 35 },
      { lat: 3, lng: 3, accuracy: 120 },
      { lat: 4, lng: 4, accuracy: Number.NaN },
    ];
    expect(best_fix(fixes)).toEqual({ lat: 2, lng: 2, accuracy: 35 });
    expect(best_fix([])).toBeNull();
  });
});

describe("accuracy_message", () => {
  it("shows the accuracy without a warning up to 500 m", () => {
    expect(accuracy_message(12.4)).toEqual({ text: "Accurate to about 12 m", warning: null });
    expect(accuracy_message(500)).toEqual({ text: "Accurate to about 500 m", warning: null });
  });

  it("adds the rough-location message above 500 m", () => {
    expect(accuracy_message(1834)).toEqual({ text: "Accurate to about 1,830 m", warning: ROUGH_LOCATION_WARNING });
    expect(ROUGH_LOCATION_WARNING).toBe(
      "Your location looks rough. Type your address or turn on Precise Location for this browser.",
    );
  });
});

describe("get_precise_fix", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("asks for high accuracy, no cached position and a 10 second timeout", () => {
    expect(POSITION_OPTIONS).toEqual({ enableHighAccuracy: true, maximumAge: 0, timeout: 10_000 });
    const { geolocation, state } = fake_geolocation();
    void get_precise_fix(geolocation);
    expect(state.current?.options).toEqual(POSITION_OPTIONS);
  });

  it("uses a first fix within 100 m right away without watching", async () => {
    const { geolocation, state } = fake_geolocation();
    const pending = get_precise_fix(geolocation);
    state.current!.success(position(40));
    expect(await pending).toEqual({ lat: 40.1, lng: -83.05, accuracy: 40 });
    expect(state.watch_calls).toBe(0);
  });

  it("watches for up to 8 seconds after a rough first fix and uses the best fix, then clears the watch", async () => {
    const { geolocation, state } = fake_geolocation();
    const pending = get_precise_fix(geolocation);
    state.current!.success(position(900, 1, 1));
    expect(state.watch?.options).toEqual(POSITION_OPTIONS);
    state.watch!.success(position(400, 2, 2));
    state.watch!.success(position(150, 3, 3));
    state.watch!.success(position(600, 4, 4));
    vi.advanceTimersByTime(WATCH_DURATION_MS - 1);
    expect(state.cleared).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(await pending).toEqual({ lat: 3, lng: 3, accuracy: 150 });
    expect(state.cleared).toEqual([7]);
  });

  it("stops watching early once a fix is within 100 m", async () => {
    const { geolocation, state } = fake_geolocation();
    const pending = get_precise_fix(geolocation);
    state.current!.success(position(300, 1, 1));
    state.watch!.success(position(80, 2, 2));
    expect(await pending).toEqual({ lat: 2, lng: 2, accuracy: 80 });
    expect(state.cleared).toEqual([7]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("keeps the first fix when watching finds nothing better", async () => {
    const { geolocation, state } = fake_geolocation();
    const pending = get_precise_fix(geolocation);
    state.current!.success(position(700, 1, 1));
    vi.advanceTimersByTime(WATCH_DURATION_MS);
    expect(await pending).toEqual({ lat: 1, lng: 1, accuracy: 700 });
  });

  it("rejects with denied when permission is refused", async () => {
    const { geolocation, state } = fake_geolocation();
    const pending = get_precise_fix(geolocation);
    state.current!.error!({ code: 1, message: "denied" } as GeolocationPositionError);
    await expect(pending).rejects.toEqual(new LocationFailure("denied"));
    await expect(pending).rejects.toMatchObject({ kind: "denied" });
  });

  it("rejects with timeout and unsupported", async () => {
    const { geolocation, state } = fake_geolocation();
    const pending = get_precise_fix(geolocation);
    state.current!.error!({ code: 3, message: "timeout" } as GeolocationPositionError);
    await expect(pending).rejects.toMatchObject({ kind: "timeout" });
    await expect(get_precise_fix(undefined)).rejects.toMatchObject({ kind: "unsupported" });
  });
});
