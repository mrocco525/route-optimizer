import { describe, expect, it } from "vitest";
import { friendly_error, strip_status_suffix } from "../src/ui";

describe("strip_status_suffix", () => {
  it("removes the HTTP status the Firebase SDK appends", () => {
    expect(strip_status_suffix("Couldn't find Targit near your route. Check the spelling and try again. [404]")).toBe(
      "Couldn't find Targit near your route. Check the spelling and try again.",
    );
    expect(strip_status_suffix("internal [0]")).toBe("internal");
    expect(strip_status_suffix("Keep stop 1 under 60 characters.")).toBe("Keep stop 1 under 60 characters.");
  });
});

describe("friendly_error", () => {
  it("shows the server's not-found and invalid-argument text without the status", () => {
    expect(friendly_error({ code: "functions/not-found", message: "Couldn't find zzzz near your route. Check the spelling and try again. [404]" }).text).toBe(
      "Couldn't find zzzz near your route. Check the spelling and try again.",
    );
    expect(friendly_error({ code: "functions/invalid-argument", message: "You can add up to 3 stops. [400]" }).text).toBe(
      "You can add up to 3 stops.",
    );
  });

  it("treats an unreachable function (internal [0]) as a connection problem", () => {
    expect(friendly_error({ code: "functions/internal", message: "internal [0]" }).text).toBe(
      "Couldn't reach Route Optimizer. Check your connection and try again.",
    );
  });

  it("shows the reset date when the monthly searches are used up", () => {
    const result = friendly_error({
      code: "functions/resource-exhausted",
      message: "No free searches left this month. [429]",
      details: { searches_left: 0, resets_on: "2027-01-01", free_searches_per_month: 20 },
    });
    expect(result.text).toBe("You've used all 20 free searches this month. They reset on January 1, 2027.");
  });

  it("shows the busy message for the daily cap, and the sign-in button for unauthenticated", () => {
    expect(friendly_error({ code: "functions/resource-exhausted", message: "Route Optimizer is busy today. Please try again tomorrow. [429]" }).text).toBe(
      "Route Optimizer is busy today. Please try again tomorrow.",
    );
    expect(friendly_error({ code: "functions/unauthenticated", message: "Sign in with Google to search [401]" })).toEqual({
      text: "Sign in with Google to search.",
      show_sign_in: true,
    });
    expect(friendly_error({ code: "functions/unavailable", message: "x [503]" }).text).toBe("The maps service had a problem, try again.");
  });
});
