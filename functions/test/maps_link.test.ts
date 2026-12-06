import { describe, expect, it } from "vitest";
import { MAX_MAPS_URL_LENGTH } from "../src/config";
import { build_apple_maps_url, build_maps_url, place_text, type MapsLinkInput } from "../src/maps_link";

const BASE_INPUT: MapsLinkInput = {
  origin: { kind: "place", address: "2060 Crown Plaza Dr, Columbus, OH 43235, USA", place_id: "origin_id" },
  destination: { address: "Thims Ct, Hilliard, OH 43026, USA", place_id: "dest_id" },
  waypoints: [
    { name: "Target", address: "1 Target Way, Columbus, OH", place_id: "target_id" },
    { name: "Whole Foods Market", address: "2 Market St, Columbus, OH", place_id: "whole_foods_id" },
  ],
};

describe("build_maps_url", () => {
  it("sets every parameter", () => {
    const url = new URL(build_maps_url(BASE_INPUT));
    expect(`${url.origin}${url.pathname}`).toBe("https://www.google.com/maps/dir/");
    const params = url.searchParams;
    expect(params.get("api")).toBe("1");
    expect(params.get("origin")).toBe("2060 Crown Plaza Dr, Columbus, OH 43235, USA");
    expect(params.get("origin_place_id")).toBe("origin_id");
    expect(params.get("destination")).toBe("Thims Ct, Hilliard, OH 43026, USA");
    expect(params.get("destination_place_id")).toBe("dest_id");
    expect(params.get("waypoints")).toBe("Target, 1 Target Way, Columbus, OH|Whole Foods Market, 2 Market St, Columbus, OH");
    expect(params.get("travelmode")).toBe("driving");
  });

  it("encodes the pipe as %7C", () => {
    const url = build_maps_url(BASE_INPUT);
    expect(url).not.toContain("|");
    expect(url).toContain("waypoint_place_ids=target_id%7Cwhole_foods_id");
  });

  it("uses lat,lng for a coordinates origin with no origin_place_id", () => {
    const params = new URL(build_maps_url({ ...BASE_INPUT, origin: { kind: "coords", lat: 40.1, lng: -83.05 } }))
      .searchParams;
    expect(params.get("origin")).toBe("40.1,-83.05");
    expect(params.has("origin_place_id")).toBe(false);
  });

  it("aligns waypoint_place_ids with waypoints", () => {
    const params = new URL(build_maps_url(BASE_INPUT)).searchParams;
    const names = params.get("waypoints")!.split("|").map((text) => text.split(",")[0]);
    const ids = params.get("waypoint_place_ids")!.split("|");
    expect(names).toEqual(["Target", "Whole Foods Market"]);
    expect(ids).toEqual(["target_id", "whole_foods_id"]);
  });

  it("omits waypoint parameters when there are none", () => {
    const params = new URL(build_maps_url({ ...BASE_INPUT, waypoints: [] })).searchParams;
    expect(params.has("waypoints")).toBe(false);
    expect(params.has("waypoint_place_ids")).toBe(false);
  });

  it("stays under 2,048 characters with very long text", () => {
    const long = "ü".repeat(200);
    const url = build_maps_url({
      origin: { kind: "place", address: long, place_id: "o".repeat(100) },
      destination: { address: long, place_id: "d".repeat(100) },
      waypoints: [1, 2, 3].map((index) => ({ name: long, address: long, place_id: `${index}`.repeat(100) })),
    });
    expect(url.length).toBeLessThan(MAX_MAPS_URL_LENGTH);
    expect(new URL(url).searchParams.get("waypoint_place_ids")!.split("|")).toHaveLength(3);
  });
});

/** The same trip as a provider without Google place IDs (Geoapify) returns it. */
const NO_ID_INPUT: MapsLinkInput = {
  origin: { kind: "place", name: "2060 Crown Plaza Drive", address: "2060 Crown Plaza Drive, Columbus, OH 43235", place_id: null },
  destination: { name: "Thims Court", address: "Thims Court, Hilliard, OH 43026", place_id: null },
  waypoints: [
    { name: "Target", address: "3600 Park Mill Run Drive, Hilliard, OH 43026", place_id: null },
    { name: "Whole Foods Market", address: "3670 W Dublin Granville Rd, Columbus, OH 43235", place_id: null },
  ],
};

describe("place_text", () => {
  it("joins name and address", () => {
    expect(place_text("Target", "1 Main St")).toBe("Target, 1 Main St");
  });

  it("does not repeat a name the address already starts with", () => {
    expect(place_text("2060 Crown Plaza Drive", "2060 Crown Plaza Drive, Columbus, OH")).toBe(
      "2060 Crown Plaza Drive, Columbus, OH",
    );
  });

  it("falls back to whichever part is present", () => {
    expect(place_text(undefined, "1 Main St")).toBe("1 Main St");
    expect(place_text("Target", "")).toBe("Target");
  });
});

describe("build_maps_url without Google place IDs", () => {
  it("uses Name, formatted address for waypoints and destination and no place ID parameters", () => {
    const params = new URL(build_maps_url(NO_ID_INPUT)).searchParams;
    expect(params.get("origin")).toBe("2060 Crown Plaza Drive, Columbus, OH 43235");
    expect(params.get("destination")).toBe("Thims Court, Hilliard, OH 43026");
    expect(params.get("waypoints")).toBe(
      "Target, 3600 Park Mill Run Drive, Hilliard, OH 43026|Whole Foods Market, 3670 W Dublin Granville Rd, Columbus, OH 43235",
    );
    expect(params.has("origin_place_id")).toBe(false);
    expect(params.has("destination_place_id")).toBe(false);
    expect(params.has("waypoint_place_ids")).toBe(false);
  });

  it("uses lat,lng for a GPS start", () => {
    const params = new URL(build_maps_url({ ...NO_ID_INPUT, origin: { kind: "coords", lat: 40.03, lng: -83.16 } }))
      .searchParams;
    expect(params.get("origin")).toBe("40.03,-83.16");
  });

  it("adds the destination name when the destination is a store", () => {
    const params = new URL(
      build_maps_url({ ...NO_ID_INPUT, destination: { name: "Costco", address: "1 Rd, Columbus, OH", place_id: null } }),
    ).searchParams;
    expect(params.get("destination")).toBe("Costco, 1 Rd, Columbus, OH");
  });
});

describe("build_apple_maps_url", () => {
  for (const [label, input] of [
    ["Google", BASE_INPUT],
    ["Geoapify", NO_ID_INPUT],
  ] as const) {
    it(`builds source, destination, ordered waypoints and driving mode (${label})`, () => {
      const url = new URL(build_apple_maps_url(input));
      expect(`${url.origin}${url.pathname}`).toBe("https://maps.apple.com/directions");
      const params = url.searchParams;
      expect(params.get("mode")).toBe("driving");
      expect(params.getAll("waypoint")).toEqual(
        input.waypoints.map((waypoint) => place_text(waypoint.name, waypoint.address)),
      );
      expect(params.get("source")).toBe(
        input.origin.kind === "place" ? place_text(input.origin.name, input.origin.address) : null,
      );
      expect(params.get("destination")).toBe(place_text(input.destination.name, input.destination.address));
      for (const name of params.keys()) {
        expect(name).not.toContain("place-id");
      }
    });
  }

  it("uses lat,lng for a GPS start", () => {
    const params = new URL(build_apple_maps_url({ ...NO_ID_INPUT, origin: { kind: "coords", lat: 40.03, lng: -83.16 } }))
      .searchParams;
    expect(params.get("source")).toBe("40.03,-83.16");
  });

  it("repeats one waypoint parameter per stop", () => {
    const url = build_apple_maps_url(NO_ID_INPUT);
    expect(url.match(/[?&]waypoint=/g)).toHaveLength(2);
    expect(url.indexOf("Target")).toBeLessThan(url.indexOf("Whole+Foods"));
  });

  it("omits waypoints when there are none", () => {
    expect(new URL(build_apple_maps_url({ ...NO_ID_INPUT, waypoints: [] })).searchParams.has("waypoint")).toBe(false);
  });

  it("drops names first, then shortens text, to stay under 2,048 characters", () => {
    const medium = "a".repeat(150);
    const names_dropped = build_apple_maps_url({
      ...NO_ID_INPUT,
      waypoints: [1, 2, 3].map((index) => ({ name: `${"N".repeat(600)}${index}`, address: `${medium}${index}`, place_id: null })),
    });
    expect(names_dropped.length).toBeLessThan(MAX_MAPS_URL_LENGTH);
    expect(names_dropped).not.toContain("NNNN");
    expect(new URL(names_dropped).searchParams.getAll("waypoint")).toEqual([1, 2, 3].map((index) => `${medium}${index}`));

    const long = "ü".repeat(200);
    const shortened = build_apple_maps_url({
      origin: { kind: "place", name: long, address: long, place_id: null },
      destination: { name: long, address: long, place_id: null },
      waypoints: [1, 2, 3].map(() => ({ name: long, address: long, place_id: null })),
    });
    expect(shortened.length).toBeLessThan(MAX_MAPS_URL_LENGTH);
    expect(new URL(shortened).searchParams.getAll("waypoint")).toHaveLength(3);
  });
});
