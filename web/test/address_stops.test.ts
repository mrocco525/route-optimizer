import { describe, expect, it } from "vitest";
import { looks_like_address } from "../src/address_detection";
import { choose_bias, clean_picked, pick_still_matches, suggestion_label, to_picked, type AddressSuggestion } from "../src/address_lookup";
import {
  clean_form,
  empty_form,
  is_form_empty,
  new_stop_detail,
  pick_stop_address,
  set_stop_kind,
  stop_after_typing,
  stop_places_for,
  unpicked_address_stops,
  type FormSnapshot,
} from "../src/planner_state";
import { clean_saved_trips } from "../src/saved_trips";
import { is_known_store } from "../src/store_suggestions";

describe("looks_like_address", () => {
  it.each([
    "5123 Main St",
    "5123 Main Street, Hilliard",
    "12 N High St",
    "4500 Hickory Chase Way",
    "4500 Hickory Chase",
    "Hilliard, OH 43026",
    "43026",
    "Main St, Hilliard",
    "Cemetery Rd, Hilliard",
    "Hilliard, OH",
  ])("%s is an address", (text) => {
    expect(looks_like_address(text, is_known_store)).toBe(true);
  });

  it.each(["Target", "7 Brew", "7-Eleven", "ALDI", "Kohl's", "Any gas station", "Whole Foods", "24 Hour Fitness", "Kroger, Hilliard"])(
    "%s is a store",
    (text) => {
      expect(looks_like_address(text, is_known_store)).toBe(false);
    },
  );

  it("never treats a known store as an address", () => {
    expect(looks_like_address("1234 Main St", () => true)).toBe(false);
  });
});

const SUGGESTION: AddressSuggestion = {
  place_id: "p1",
  name: "Hilliard Branch Library",
  address: "4500 Hickory Chase Way, Hilliard, OH 43026",
  lat: 40.0331,
  lng: -83.1512,
  confidence: 0.9,
};
const HOUSE: AddressSuggestion = { ...SUGGESTION, place_id: "p2", name: null, address: "5123 Main Street, Hilliard, OH 43026" };

describe("picked addresses", () => {
  it("labels a suggestion with its name, or its address when it has none", () => {
    expect(suggestion_label(SUGGESTION)).toBe("Hilliard Branch Library");
    expect(suggestion_label(HOUSE)).toBe("5123 Main Street, Hilliard, OH 43026");
    expect(to_picked(SUGGESTION)).toEqual({
      lat: 40.0331,
      lng: -83.1512,
      label: "Hilliard Branch Library",
      address: "4500 Hickory Chase Way, Hilliard, OH 43026",
    });
  });

  it("keeps a pick only while the field still shows it", () => {
    const picked = to_picked(SUGGESTION);
    expect(pick_still_matches(picked, " Hilliard Branch Library ")).toBe(true);
    expect(pick_still_matches(picked, "Hilliard Branch Lib")).toBe(false);
    expect(pick_still_matches(null, "")).toBe(false);
  });

  it("cleans saved picks", () => {
    expect(clean_picked({ lat: 40, lng: -83, label: "Home", address: "" })).toEqual({ lat: 40, lng: -83, label: "Home", address: "Home" });
    expect(clean_picked({ lat: 400, lng: -83, label: "Home", address: "" })).toBeNull();
    expect(clean_picked({ lat: 40, lng: -83, label: " ", address: "x" })).toBeNull();
    expect(clean_picked("nope")).toBeNull();
  });

  it("centers suggestions on the start, then the device, else nowhere", () => {
    const device = { lat: 1, lng: 2 };
    expect(choose_bias(to_picked(SUGGESTION), { lat: 5, lng: 6 }, device)).toEqual({ lat: 40.0331, lng: -83.1512 });
    expect(choose_bias(null, { lat: 5, lng: 6 }, device)).toEqual({ lat: 5, lng: 6 });
    expect(choose_bias(null, null, device)).toEqual(device);
    expect(choose_bias(null, null, null)).toBeNull();
  });
});

describe("stop types", () => {
  it("switches a Store stop that looks like an address, with a note", () => {
    const detail = stop_after_typing(new_stop_detail(), "5123 Main St", is_known_store);
    expect(detail).toMatchObject({ kind: "address", auto_switched: true, picked: null });
  });

  it("stays a store after the user switched it back by hand", () => {
    const back = set_stop_kind(stop_after_typing(new_stop_detail(), "5123 Main St", is_known_store), "store");
    expect(back).toMatchObject({ kind: "store", kind_chosen: true, auto_switched: false });
    expect(stop_after_typing(back, "5123 Main Street", is_known_store).kind).toBe("store");
  });

  it("drops a pick when the text is typed over, and clears choices and errors", () => {
    const picked = pick_stop_address({ ...new_stop_detail(), error: "Couldn't find that address." }, to_picked(HOUSE));
    expect(picked).toMatchObject({ kind: "address", error: null });
    expect(stop_after_typing(picked, HOUSE.address, is_known_store).picked).not.toBeNull();
    const typed_over = stop_after_typing({ ...picked, choices: [SUGGESTION] }, "5123 Main", is_known_store);
    expect(typed_over).toMatchObject({ picked: null, choices: [], kind: "address" });
  });

  it("sends picks for Address stops only and finds the typed, unpicked ones", () => {
    const stops = ["7 Brew", "ALDI", "5123 Main Street, Hilliard, OH 43026", "100 Friend Ln"];
    const details = [
      new_stop_detail(),
      new_stop_detail(),
      pick_stop_address(new_stop_detail(), to_picked(HOUSE)),
      set_stop_kind(new_stop_detail(), "address"),
    ];
    expect(stop_places_for(details)).toEqual([null, null, to_picked(HOUSE), null]);
    expect(unpicked_address_stops(stops, details)).toEqual([3]);
    // A switch back to Store drops the pick.
    expect(set_stop_kind(details[2], "store").picked).toBeNull();
  });
});

describe("Clear all", () => {
  const busy_form = (): FormSnapshot => ({
    start_text: "4000 Home Ct, Hilliard, OH",
    start_coords: { lat: 40, lng: -83, accuracy: 12 },
    start_pick: to_picked(HOUSE),
    stops: ["7 Brew", "ALDI", "Hilliard Branch Library"],
    stop_positions: ["first", "any", "last"],
    stop_details: [new_stop_detail(), set_stop_kind(new_stop_detail(), "store"), pick_stop_address(new_stop_detail(), to_picked(SUGGESTION))],
    keep_order: true,
    end_text: "Work",
    end_pick: to_picked(SUGGESTION),
    use_home: true,
    save_home: true,
    round_trip: true,
    leave: "30",
    leave_time: "09:30",
    dwell: "45",
  });

  it("resets every field, type, pick and lock to a fresh page", () => {
    const fresh = empty_form();
    expect(fresh).toEqual({
      start_text: "",
      start_coords: null,
      start_pick: null,
      stops: [""],
      stop_positions: ["any"],
      stop_details: [new_stop_detail()],
      keep_order: false,
      end_text: "",
      end_pick: null,
      use_home: false,
      save_home: false,
      round_trip: false,
      leave: "now",
      leave_time: "",
      dwell: "15",
    });
    expect(is_form_empty(fresh, { result: false, message: false })).toBe(true);
    expect(is_form_empty(busy_form(), { result: false, message: false })).toBe(false);
  });

  it("holds nothing about sign-in or usage", () => {
    const keys = Object.keys(empty_form());
    expect(keys.some((key) => /user|usage|search|sign|uid|plan/.test(key))).toBe(false);
  });

  it("asks first whenever anything is filled in or on screen", () => {
    const fresh = empty_form();
    expect(is_form_empty(fresh, { result: true, message: false })).toBe(false);
    expect(is_form_empty(fresh, { result: false, message: true })).toBe(false);
    expect(is_form_empty({ ...fresh, stops: ["", ""], stop_positions: ["any", "any"] }, { result: false, message: false })).toBe(false);
    expect(is_form_empty({ ...fresh, stop_details: [set_stop_kind(new_stop_detail(), "address")] }, { result: false, message: false })).toBe(false);
    expect(is_form_empty({ ...fresh, dwell: "30" }, { result: false, message: false })).toBe(false);
  });

  it("restores a saved snapshot and fills gaps from the fresh form", () => {
    const restored = clean_form(busy_form(), 3);
    expect(restored.stop_details[2].picked).toEqual(to_picked(SUGGESTION));
    expect(restored.stop_details[2].choices).toEqual([]);
    expect(clean_form(null, 3)).toEqual(empty_form());
    expect(clean_form({ stops: ["Target"], stop_details: "junk" }, 3).stop_details).toEqual([new_stop_detail()]);
  });
});

describe("saved trips with Address stops", () => {
  it("keeps the picks aligned with the stops", () => {
    const [trip] = clean_saved_trips([
      {
        name: "Errands",
        stops: ["7 Brew", "Hilliard Branch Library"],
        stop_positions: ["any", "last"],
        keep_order: false,
        end: { kind: "start" },
        stop_places: [null, to_picked(SUGGESTION)],
      },
    ]);
    expect(trip.stop_places).toEqual([null, to_picked(SUGGESTION)]);
    const [old_trip] = clean_saved_trips([{ name: "Old", stops: ["Target"], end: { kind: "start" } }]);
    expect(old_trip).not.toHaveProperty("stop_places");
  });
});
