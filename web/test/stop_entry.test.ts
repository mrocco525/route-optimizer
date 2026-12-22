// @vitest-environment happy-dom
// One field per stop: the mixed dropdown, picking a store vs an address, unpicked text decided at
// search time, the Store / Address label, and saved trips from the old Store / Address toggle.
import { afterEach, describe, expect, it, vi } from "vitest";
import { ADDRESS_DEBOUNCE_MS, to_picked, type AddressSuggestion } from "../src/address_lookup";
import { attach_autocomplete, mix_stop_options, MIXED_STORE_LIMIT } from "../src/autocomplete";
import {
  clean_form,
  clean_stop_details,
  details_for_trip,
  guess_stop_kind,
  new_stop_detail,
  pick_stop_address,
  pick_stop_store,
  set_stop_kind,
  settle_stop_kinds,
  stop_after_typing,
  stop_places_for,
  unpicked_address_stops,
} from "../src/planner_state";
import { clean_saved_trips } from "../src/saved_trips";
import { is_known_store, suggest_stops, type Suggestion } from "../src/store_suggestions";
import { render_stops, type StopHandlers } from "../src/ui";

const ALDI_PLACE: AddressSuggestion = {
  place_id: "a1",
  name: "ALDI",
  address: "3900 Main St, Hilliard, OH 43026",
  lat: 40.03,
  lng: -83.15,
  confidence: 0.8,
};
const HOUSE: AddressSuggestion = { ...ALDI_PLACE, place_id: "h1", name: null, address: "5123 Main Street, Hilliard, OH 43026" };

afterEach(() => {
  vi.useRealTimers();
  document.body.replaceChildren();
});

function field(): HTMLInputElement {
  const holder = document.createElement("div");
  const input = document.createElement("input");
  input.id = "stop_input_0";
  holder.append(input);
  document.body.append(holder);
  return input;
}

function type_into(input: HTMLInputElement, text: string): void {
  input.focus();
  input.value = text;
  input.dispatchEvent(new Event("input"));
}

const rows = () => [...document.querySelectorAll<HTMLLIElement>('#stop_input_0_suggestions [role="option"]')];

describe("the mixed dropdown", () => {
  it("puts store matches first, then addresses and places", () => {
    const stores: Suggestion[] = [{ label: "Aldi", kind: "chain" }];
    expect(mix_stop_options(stores, [ALDI_PLACE, HOUSE]).map((option) => option.type)).toEqual(["store", "address", "address"]);
  });

  it("keeps addresses in view by cutting the store rows", () => {
    const stores: Suggestion[] = Array.from({ length: 6 }, (_, index) => ({ label: `Store ${index}`, kind: "chain" }));
    expect(mix_stop_options(stores, [HOUSE]).filter((option) => option.type === "store")).toHaveLength(MIXED_STORE_LIMIT);
    expect(mix_stop_options(stores, [])).toHaveLength(6);
  });

  it("shows stores at once, then adds addresses below after the wait", async () => {
    vi.useFakeTimers();
    const input = field();
    const fetch = vi.fn(async () => ({ suggestions: [ALDI_PLACE, HOUSE], note: null }));
    attach_autocomplete(input, { suggest: (typed) => suggest_stops(typed, []), fetch, on_pick_store: () => undefined, on_pick_address: () => undefined });
    type_into(input, "ald");
    expect(rows()[0].dataset.type).toBe("store");
    expect(rows()[0].textContent).toContain("Aldi");
    expect(rows()[0].querySelector(".suggestion_hint")?.textContent).toBe("Store · nearest branch");
    expect(fetch).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(ADDRESS_DEBOUNCE_MS);
    expect(fetch).toHaveBeenCalledWith("ald");
    const types = rows().map((row) => row.dataset.type);
    expect(types[0]).toBe("store");
    expect(types.slice(-2)).toEqual(["address", "address"]);
    expect(rows().at(-2)?.querySelector(".suggestion_hint")?.textContent).toBe("Place");
    expect(rows().at(-1)?.querySelector(".suggestion_hint")?.textContent).toBe("Address");
  });

  it("waits for 3 characters before looking up addresses", async () => {
    vi.useFakeTimers();
    const input = field();
    const fetch = vi.fn(async () => ({ suggestions: [HOUSE], note: null }));
    attach_autocomplete(input, { suggest: () => [], fetch, on_pick_store: () => undefined, on_pick_address: () => undefined });
    type_into(input, "51");
    await vi.advanceTimersByTimeAsync(ADDRESS_DEBOUNCE_MS * 2);
    expect(fetch).not.toHaveBeenCalled();
    type_into(input, "512");
    await vi.advanceTimersByTimeAsync(ADDRESS_DEBOUNCE_MS);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("retries a failed address lookup once", async () => {
    vi.useFakeTimers();
    const input = field();
    const fetch = vi.fn().mockRejectedValueOnce(new Error("cold start")).mockResolvedValueOnce({ suggestions: [HOUSE], note: null });
    attach_autocomplete(input, { suggest: () => [], fetch, on_pick_store: () => undefined, on_pick_address: () => undefined });
    type_into(input, "5123 Main");
    await vi.advanceTimersByTimeAsync(ADDRESS_DEBOUNCE_MS + 1000);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(rows().map((row) => row.dataset.type)).toEqual(["address"]);
  });

  it("shows the cap note under the stores", async () => {
    vi.useFakeTimers();
    const input = field();
    attach_autocomplete(input, {
      suggest: (typed) => suggest_stops(typed, []),
      fetch: async () => ({ suggestions: [], note: "Address suggestions are used up for today." }),
      on_pick_store: () => undefined,
      on_pick_address: () => undefined,
    });
    type_into(input, "target");
    await vi.advanceTimersByTimeAsync(ADDRESS_DEBOUNCE_MS);
    expect(rows()[0].textContent).toContain("Target");
    expect(document.querySelector(".suggestion_note")?.textContent).toBe("Address suggestions are used up for today.");
  });

  it("moves through stores and addresses with the arrow keys and picks with Enter", async () => {
    vi.useFakeTimers();
    const input = field();
    const picked: string[] = [];
    attach_autocomplete(input, {
      suggest: () => [{ label: "Aldi", kind: "chain" }],
      fetch: async () => ({ suggestions: [HOUSE], note: null }),
      on_pick_store: (label) => picked.push(`store:${label}`),
      on_pick_address: (suggestion) => picked.push(`address:${suggestion.place_id}`),
    });
    type_into(input, "ald");
    await vi.advanceTimersByTimeAsync(ADDRESS_DEBOUNCE_MS);
    const key = (name: string) => input.dispatchEvent(new KeyboardEvent("keydown", { key: name, cancelable: true }));
    key("ArrowDown");
    key("ArrowDown");
    expect(input.getAttribute("aria-activedescendant")).toBe("stop_input_0_suggestions_1");
    key("Enter");
    expect(picked).toEqual(["address:h1"]);
    expect(input.value).toBe(HOUSE.address);
  });
});

describe("picking a store or an address", () => {
  it("makes a picked store a store stop and a picked address a fixed stop", () => {
    const store = pick_stop_store(new_stop_detail(), "ALDI");
    const fixed = pick_stop_address(new_stop_detail(), to_picked(ALDI_PLACE));
    expect(store).toMatchObject({ kind: "store", store_pick: "ALDI", picked: null });
    expect(fixed).toMatchObject({ kind: "address", picked: to_picked(ALDI_PLACE), store_pick: null });
    expect(stop_places_for([store, fixed])).toEqual([null, to_picked(ALDI_PLACE)]);
  });

  it("taps and touches pick the same as clicks, once", () => {
    const input = field();
    const picked: string[] = [];
    attach_autocomplete(input, {
      suggest: () => [{ label: "Aldi", kind: "chain" }],
      fetch: async () => ({ suggestions: [], note: null }),
      on_pick_store: (label) => picked.push(label),
      on_pick_address: () => undefined,
    });
    type_into(input, "al");
    const row = rows()[0];
    row.dispatchEvent(new PointerEvent("pointerdown", { clientX: 5, clientY: 5, cancelable: true }));
    row.dispatchEvent(new PointerEvent("pointerup", { clientX: 6, clientY: 5 }));
    row.click();
    expect(picked).toEqual(["Aldi"]);
  });

  it("keeps a picked store a store even when its name looks like an address", () => {
    const store = pick_stop_store(new_stop_detail(), "24 Hour Fitness, Hilliard, OH");
    expect(stop_after_typing(store, "24 Hour Fitness, Hilliard, OH", is_known_store).kind).toBe("store");
  });

  it("guesses again once a pick is typed over", () => {
    const fixed = pick_stop_address(new_stop_detail(), to_picked(HOUSE));
    expect(stop_after_typing(fixed, "Targe", is_known_store)).toMatchObject({ kind: "store", picked: null });
    const store = pick_stop_store(new_stop_detail(), "Target");
    expect(stop_after_typing(store, "5123 Main St", is_known_store)).toMatchObject({ kind: "address", store_pick: null });
  });
});

describe("unpicked text, decided at search time", () => {
  it.each([
    ["ALDI", "store"],
    ["7 Brew", "store"],
    ["Any gas station", "store"],
    ["5123 Main St", "address"],
    ["Hilliard, OH 43026", "address"],
    ["Joe's Bike Shop", "store"],
  ] as const)("%s counts as a %s", (text, kind) => {
    expect(guess_stop_kind(text, is_known_store)).toBe(kind);
    expect(stop_after_typing(new_stop_detail(), text, is_known_store).kind).toBe(kind);
  });

  it("settles each stop from its text and looks up only the address ones", () => {
    const stops = ["ALDI", "5123 Main St, Hilliard", "Joe's Bike Shop"];
    // Details as they were before the store list loaded: all still the default.
    const settled = settle_stop_kinds(stops, [new_stop_detail(), new_stop_detail(), new_stop_detail()], is_known_store);
    expect(settled.map((detail) => detail.kind)).toEqual(["store", "address", "store"]);
    expect(unpicked_address_stops(stops, settled)).toEqual([1]);
  });

  it("leaves picks and taps alone", () => {
    const stops = ["5123 Main St", "Hilliard Branch Library"];
    const details = [set_stop_kind(new_stop_detail(), "store"), pick_stop_address(new_stop_detail(), { ...to_picked(ALDI_PLACE), label: stops[1] })];
    expect(settle_stop_kinds(stops, details, is_known_store)).toEqual(details);
  });

  it("starts fresh when the field is emptied", () => {
    expect(stop_after_typing(set_stop_kind(new_stop_detail(), "address"), "", is_known_store)).toEqual(new_stop_detail());
  });
});

describe("the Store / Address label", () => {
  const handlers = (on_kind: StopHandlers["on_kind"]): StopHandlers => ({
    on_input: () => undefined,
    on_remove: () => undefined,
    on_move: () => undefined,
    on_position: () => undefined,
    on_kind,
    on_pick_address: () => undefined,
    on_pick_store: () => undefined,
  });

  function draw(stops: string[], details = stops.map(() => new_stop_detail()), on_kind: StopHandlers["on_kind"] = () => undefined) {
    const list = document.createElement("ol");
    document.body.append(list);
    render_stops(list, stops, handlers(on_kind), {
      positions: stops.map(() => "any"),
      keep_order: false,
      suggest: () => [],
      details,
      fetch_addresses: async () => ({ suggestions: [], note: null }),
    });
    return list;
  }

  it("shows what each filled stop became and hides on an empty one", () => {
    const list = draw(["ALDI", "5123 Main St", ""], [new_stop_detail(), set_stop_kind(new_stop_detail(), "address"), new_stop_detail()]);
    const label = (index: number) => list.querySelector<HTMLButtonElement>(`#stop_kind_${index}`)!;
    expect(label(0).textContent).toBe("Store");
    expect(label(1).textContent).toBe("Address");
    expect(label(2).hidden).toBe(true);
    expect(list.querySelector(".kind_toggle")).toBeNull();
  });

  it("switches the stop when tapped, and the switch sticks", () => {
    const chosen: [number, string][] = [];
    const list = draw(["Hilliard Branch Library"], undefined, (index, kind) => chosen.push([index, kind]));
    list.querySelector<HTMLButtonElement>("#stop_kind_0")!.click();
    expect(chosen).toEqual([[0, "address"]]);
    const switched = set_stop_kind(new_stop_detail(), "address");
    expect(stop_after_typing(switched, "Hilliard Branch Library, Hilliard", is_known_store).kind).toBe("address");
    expect(stop_after_typing(set_stop_kind(switched, "store"), "5123 Main St", is_known_store).kind).toBe("store");
  });

  it("keeps the Any / First / Last lock and the × on every stop", () => {
    const list = draw(["ALDI", "5123 Main St"]);
    expect(list.querySelectorAll(".position_select")).toHaveLength(2);
    expect(list.querySelectorAll(".remove_button")).toHaveLength(2);
  });
});

describe("saved trips from the old Store / Address toggle", () => {
  const old_trip = {
    name: "Saturday",
    stops: ["7 Brew", "Hilliard Branch Library", "5123 Main St"],
    stop_positions: ["first", "any", "last"],
    keep_order: false,
    end: { kind: "start" },
    // stop 3 was set to Store by hand with the old toggle: no pick.
    stop_places: [null, to_picked({ ...ALDI_PLACE, name: "Hilliard Branch Library" }), null],
  };

  it("loads with every stop as it was saved", () => {
    const [trip] = clean_saved_trips([old_trip]);
    const details = details_for_trip(trip);
    expect(details.map((detail) => detail.kind)).toEqual(["store", "address", "store"]);
    expect(details[1].picked).toMatchObject({ lat: ALDI_PLACE.lat, lng: ALDI_PLACE.lng, label: "Hilliard Branch Library" });
    expect(stop_places_for(details)).toEqual([null, details[1].picked, null]);
    expect(settle_stop_kinds(trip.stops, details, is_known_store)).toEqual(details);
    expect(trip.stop_positions).toEqual(["first", "any", "last"]);
  });

  it("loads a trip saved before Address stops existed", () => {
    const [trip] = clean_saved_trips([{ name: "Old", stops: ["Target", "Kohl's"], end: { kind: "start" } }]);
    expect(details_for_trip(trip).map((detail) => detail.kind)).toEqual(["store", "store"]);
  });

  it("restores a sign-in snapshot made with the old toggle", () => {
    const old_details = [
      { kind: "address", picked: null, auto_switched: true, kind_chosen: false, choices: [], error: null },
      { kind: "store", picked: null, auto_switched: false, kind_chosen: true, choices: [], error: null },
    ];
    expect(clean_stop_details(old_details, 2)).toEqual([
      { ...new_stop_detail(), kind: "address" },
      { ...new_stop_detail(), kind_chosen: true },
    ]);
    expect(clean_form({ stops: ["5123 Main St", "ALDI"], stop_details: old_details }, 3).stop_details[0].kind).toBe("address");
  });
});
