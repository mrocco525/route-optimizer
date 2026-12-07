// Is a store open when you get there? Reads OpenStreetMap opening_hours ("Mo-Sa 08:00-22:00").
//
// The opening_hours library reads a Date's local fields (getHours and friends). Cloud Functions
// run in UTC, so arrival times are turned into "wall clock" Dates: a Date whose local fields
// show the time on the shopper's clock in their time zone. Results are read back the same way.

import OpeningHours from "opening_hours";

export type HoursStatus = "open" | "closes_soon" | "closed" | "unknown";

export interface StopHours {
  status: HoursStatus;
  /** "Open until 10 PM", "Closes 9:30 PM", "Closed when you arrive (opens 9 AM)". */
  note: string;
}

/** A store closing within this many minutes after you'd leave it is flagged. */
export const CLOSES_SOON_MINUTES = 15;

const NOMINATIM_US = { lat: "39.96", lon: "-83.0", address: { country_code: "us", state: "Ohio" } };

/** A Date whose local fields equal the wall-clock time at `epoch_ms` in `time_zone`. */
export function wall_clock(epoch_ms: number, time_zone: string): Date {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: time_zone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).formatToParts(new Date(epoch_ms));
  const get = (type: string) => Number(parts.find((part) => part.type === type)?.value ?? 0);
  return new Date(get("year"), get("month") - 1, get("day"), get("hour"), get("minute"), get("second"));
}

/** "10 PM", "9:30 PM" from a wall-clock Date. */
export function format_clock(date: Date): string {
  const hours = date.getHours();
  const minutes = date.getMinutes();
  const hour12 = hours % 12 === 0 ? 12 : hours % 12;
  const suffix = hours < 12 ? "AM" : "PM";
  return minutes === 0 ? `${hour12} ${suffix}` : `${hour12}:${String(minutes).padStart(2, "0")} ${suffix}`;
}

function same_day(a: Date, b: Date): boolean {
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
}

/**
 * Whether a place with `opening_hours` is open from `arrive` until `leave` (both wall-clock
 * Dates). Unparsable or missing hours give "unknown" with an empty note, so nothing is shown.
 */
export function check_hours(opening_hours: string | null | undefined, arrive: Date, leave: Date): StopHours {
  if (!opening_hours || !opening_hours.trim()) {
    return { status: "unknown", note: "" };
  }
  let hours: OpeningHours;
  try {
    hours = new OpeningHours(opening_hours, NOMINATIM_US);
  } catch {
    return { status: "unknown", note: "" };
  }
  try {
    if (hours.getUnknown(arrive)) {
      return { status: "unknown", note: "" };
    }
    const next = hours.getNextChange(arrive) as Date | undefined;
    if (!hours.getState(arrive)) {
      if (!next) {
        return { status: "closed", note: "Closed when you arrive" };
      }
      const when = same_day(next, arrive) ? format_clock(next) : `${format_clock(next)} tomorrow`;
      return { status: "closed", note: `Closed when you arrive (opens ${when})` };
    }
    if (!next) {
      return { status: "open", note: "Open 24 hours" };
    }
    const soon = new Date(leave.getTime() + CLOSES_SOON_MINUTES * 60_000);
    if (next.getTime() <= soon.getTime()) {
      return { status: "closes_soon", note: `Closes ${format_clock(next)}` };
    }
    return { status: "open", note: same_day(next, arrive) ? `Open until ${format_clock(next)}` : "Open" };
  } catch {
    return { status: "unknown", note: "" };
  }
}
