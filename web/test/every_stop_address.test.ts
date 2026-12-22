// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { attach_address_autocomplete } from "../src/address_autocomplete";
import { ADDRESS_DEBOUNCE_MS, to_picked, type AddressSuggestion } from "../src/address_lookup";
import { add_blank_stop, empty_form, pick_stop_address, stop_places_for } from "../src/planner_state";
import { render_stops, type StopHandlers } from "../src/ui";

const LIBRARY: AddressSuggestion = {
  place_id: "p1",
  name: "Hilliard Branch Library",
  address: "4500 Hickory Chase Way, Hilliard, OH 43026",
  lat: 40.0331,
  lng: -83.1512,
  confidence: 0.9,
};
const HOUSE: AddressSuggestion = { ...LIBRARY, place_id: "p2", name: null, address: "5123 Main Street, Hilliard, OH 43026", lat: 40.02, lng: -83.14 };

const no_op_handlers = (overrides: Partial<StopHandlers> = {}): StopHandlers => ({
  on_input: () => undefined,
  on_remove: () => undefined,
  on_move: () => undefined,
  on_position: () => undefined,
  on_kind: () => undefined,
  on_pick_address: () => undefined,
  on_pick_store: () => undefined,
  ...overrides,
});

/** Three stops built the way the Add stop button builds them. */
function three_stops() {
  let form = empty_form();
  form = { ...form, ...add_blank_stop(form.stops, form.stop_positions, form.stop_details) };
  form = { ...form, ...add_blank_stop(form.stops, form.stop_positions, form.stop_details) };
  return form;
}

function type_into(input: HTMLInputElement, text: string): void {
  input.focus();
  input.value = text;
  input.dispatchEvent(new Event("input"));
}

afterEach(() => {
  vi.useRealTimers();
  document.body.replaceChildren();
});

describe("every stop accepts an address", () => {
  it("keeps one detail per stop when stops are added", () => {
    const form = three_stops();
    expect(form.stops).toEqual(["", "", ""]);
    expect(form.stop_positions).toEqual(["any", "any", "any"]);
    expect(form.stop_details).toHaveLength(3);
  });

  it("sends picks for stops 2 and 3", () => {
    const form = three_stops();
    const details = [...form.stop_details];
    details[1] = pick_stop_address(details[1], to_picked(LIBRARY));
    details[2] = pick_stop_address(details[2], to_picked(HOUSE));
    expect(stop_places_for(details)).toEqual([null, to_picked(LIBRARY), to_picked(HOUSE)]);
  });

  it("gives every stop row the same controls, even with details missing", () => {
    const list = document.createElement("ol");
    document.body.append(list);
    // Details for the first stop only: what the page held after Add stop before the fix.
    render_stops(list, ["Target", "x", "y"], no_op_handlers(), {
      positions: ["any", "any", "any"],
      keep_order: false,
      suggest: () => [],
      details: [empty_form().stop_details[0]],
      fetch_addresses: async () => ({ suggestions: [], note: null }),
    });
    for (const index of [0, 1, 2]) {
      const input = list.querySelector<HTMLInputElement>(`#stop_input_${index}`);
      expect(input?.getAttribute("role")).toBe("combobox");
      expect(list.querySelector(`#stop_kind_${index}`), `stop ${index + 1} has a Store / Address label`).not.toBeNull();
    }
  });

  it("lets stops 2 and 3 pick an address from the dropdown", async () => {
    vi.useFakeTimers();
    const list = document.createElement("ol");
    document.body.append(list);
    const picks: [number, string][] = [];
    const fetch_addresses = vi.fn(async (text: string) => ({ suggestions: text.startsWith("4500") ? [LIBRARY] : [HOUSE], note: null }));
    const form = three_stops();
    render_stops(list, form.stops, no_op_handlers({ on_pick_address: (index, suggestion) => picks.push([index, suggestion.place_id]) }), {
      positions: form.stop_positions,
      keep_order: false,
      suggest: () => [],
      details: form.stop_details,
      fetch_addresses,
    });
    for (const [index, text] of [[1, "4500 Hickory"], [2, "5123 Main"]] as const) {
      const input = list.querySelector<HTMLInputElement>(`#stop_input_${index}`)!;
      type_into(input, text);
      await vi.advanceTimersByTimeAsync(ADDRESS_DEBOUNCE_MS);
      const option = list.querySelector<HTMLLIElement>(`#stop_input_${index}_suggestions [data-type="address"]`);
      expect(option, `stop ${index + 1} shows address matches`).not.toBeNull();
      option!.click();
    }
    expect(fetch_addresses).toHaveBeenCalledTimes(2);
    expect(picks).toEqual([[1, "p1"], [2, "p2"]]);
  });

  it("works the same for the start and end fields", async () => {
    vi.useFakeTimers();
    for (const id of ["start_input", "end_input"]) {
      const input = document.createElement("input");
      input.id = id;
      document.body.append(input);
      const picked: string[] = [];
      attach_address_autocomplete(input, {
        fetch: async () => ({ suggestions: [HOUSE], note: null }),
        on_pick: (suggestion) => picked.push(suggestion.place_id),
      });
      type_into(input, "5123 Main");
      await vi.advanceTimersByTimeAsync(ADDRESS_DEBOUNCE_MS);
      document.querySelector<HTMLLIElement>(`#${id}_addresses .address_suggestion`)!.click();
      expect(picked).toEqual(["p2"]);
      expect(input.value).toBe(HOUSE.address);
    }
  });
});
