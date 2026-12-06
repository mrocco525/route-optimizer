import { describe, expect, it } from "vitest";
import { day_key, month_key, resets_on } from "../src/usage_dates";

describe("usage_dates", () => {
  it("builds month and day keys in UTC", () => {
    const date = new Date("2026-03-07T12:00:00Z");
    expect(month_key(date)).toBe("2026-03");
    expect(day_key(date)).toBe("2026-03-07");
  });

  it("uses UTC, not local time, near midnight", () => {
    const date = new Date("2026-03-31T23:59:59Z");
    expect(month_key(date)).toBe("2026-03");
    expect(day_key(date)).toBe("2026-03-31");
    expect(month_key(new Date("2026-04-01T00:00:00Z"))).toBe("2026-04");
  });

  it("resets on the first day of the next month", () => {
    expect(resets_on(new Date("2026-03-15T08:00:00Z"))).toBe("2026-04-01");
    expect(resets_on(new Date("2026-02-28T23:00:00Z"))).toBe("2026-03-01");
  });

  it("rolls December over to January of the next year", () => {
    const date = new Date("2026-12-31T23:59:59Z");
    expect(month_key(date)).toBe("2026-12");
    expect(day_key(date)).toBe("2026-12-31");
    expect(resets_on(date)).toBe("2027-01-01");
    expect(month_key(new Date("2027-01-01T00:00:00Z"))).toBe("2027-01");
  });
});
