// When you leave, when you reach each stop and when you're done. Pure.

export const DWELL_CHOICES = [0, 5, 10, 15, 20, 30, 45, 60] as const;
export const DEFAULT_DWELL_MINUTES = 15;

/** A leave time more than this far in the past means the same time tomorrow. */
const PAST_GRACE_MS = 30 * 60_000;

/**
 * The departure instant: now for an empty field, otherwise today at "HH:MM" on the phone's
 * clock, or tomorrow if that time has already gone by.
 */
export function departure_ms(leave_value: string, now_ms: number): number {
  const match = /^(\d{1,2}):(\d{2})$/.exec(leave_value.trim());
  if (!match) {
    return now_ms;
  }
  const today = new Date(now_ms);
  today.setHours(Number(match[1]), Number(match[2]), 0, 0);
  const at = today.getTime();
  return at < now_ms - PAST_GRACE_MS ? at + 24 * 60 * 60_000 : at;
}

export interface TripTimes {
  departure_ms: number;
  /** Arrival at each stop, in visiting order. */
  arrive_ms: number[];
  /** Arrival at the end. */
  finish_ms: number;
}

/** legs[i] is the drive into stop i; the last leg drives to the end. Each stop takes dwell minutes. */
export function trip_times(departure: number, leg_minutes: readonly number[], stop_count: number, dwell_minutes: number): TripTimes {
  let clock = departure;
  const arrive_ms: number[] = [];
  for (let index = 0; index < stop_count; index += 1) {
    clock += (leg_minutes[index] ?? 0) * 60_000;
    arrive_ms.push(clock);
    clock += dwell_minutes * 60_000;
  }
  clock += (leg_minutes[stop_count] ?? 0) * 60_000;
  return { departure_ms: departure, arrive_ms, finish_ms: clock };
}

/** "2:14 PM" on the phone's clock. */
export function format_time(epoch_ms: number): string {
  return new Date(epoch_ms).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
}

/** "Back by 3:40 PM" for a round trip, else "Done by 3:40 PM"; "tomorrow" when it rolls over. */
export function finish_line(finish_ms: number, now_ms: number, round_trip: boolean): string {
  const tomorrow = new Date(finish_ms).toDateString() !== new Date(now_ms).toDateString();
  return `${round_trip ? "Back by" : "Done by"} ${format_time(finish_ms)}${tomorrow ? " tomorrow" : ""}`;
}

/** The phone's IANA time zone, for opening hours on the server. */
export function phone_time_zone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "America/New_York";
  } catch {
    return "America/New_York";
  }
}
