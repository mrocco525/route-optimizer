// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import { to_picked, type AddressSuggestion } from "../src/address_lookup";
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

const no_op_handlers = (): StopHandlers => ({
  on_input: () => undefined,
  on_remove: () => undefined,
  on_move: () => undefined,
  on_position: () => undefined,
  on_kind: () => undefined,
  on_pick_address: () => undefined,
});

/** Three stops built the way the Add stop button builds them. */
function three_stops() {
  let form = empty_form();
  form = { ...form, ...add_blank_stop(form.stops, form.stop_positions, form.stop_details) };
  form = { ...form, ...add_blank_stop(form.stops, form.stop_positions, form.stop_details) };
  return form;
}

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
    render_stops(list, ["Target", "", ""], no_op_handlers(), {
      positions: ["any", "any", "any"],
      keep_order: false,
      suggest: () => [],
      details: [empty_form().stop_details[0]],
      fetch_addresses: async () => ({ suggestions: [], note: null }),
    });
    for (const index of [0, 1, 2]) {
      const input = list.querySelector<HTMLInputElement>(`#stop_input_${index}`);
      expect(input?.getAttribute("role")).toBe("combobox");
      expect(list.querySelector(`#stop_kind_${index}_address`), `stop ${index + 1} can be made an address`).not.toBeNull();
    }
  });
});
