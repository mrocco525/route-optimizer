import { describe, expect, it } from "vitest";
import { MAX_MAPS_URL_LENGTH } from "../src/config";
import { build_maps_url, type MapsLinkInput } from "../src/maps_link";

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
