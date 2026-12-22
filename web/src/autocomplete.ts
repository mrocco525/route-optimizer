// The one dropdown under a stop field (an ARIA combobox), like a maps app's search box: store
// matches from the bundled brand list first, as you type, then address and place matches from
// autocomplete_address below them. Addresses start after ADDRESS_MIN_CHARS characters, wait
// ADDRESS_DEBOUNCE_MS after the last keystroke, retry a failed lookup once, and ignore any answer
// that arrives after the text changed. Tap or click a suggestion; on a keyboard, arrows move,
// Enter picks and Escape closes.

import type { AddressFetchResult } from "./address_autocomplete";
import { ADDRESS_DEBOUNCE_MS, ADDRESS_MIN_CHARS, suggestion_label, with_one_retry, type AddressSuggestion } from "./address_lookup";
import type { Suggestion } from "./store_suggestions";

/** At most this many store rows when addresses are shown too, so addresses stay in view. */
export const MIXED_STORE_LIMIT = 4;

/** One row of the stop dropdown. */
export type StopOption = { type: "store"; suggestion: Suggestion } | { type: "address"; suggestion: AddressSuggestion };

/** The small grey text on a store row: it is a store, and how its branch is chosen. */
export const STORE_HINTS: Readonly<Record<Suggestion["kind"], string>> = {
  recent: "Store · recent",
  category: "Store · fastest one on your route",
  chain: "Store · nearest branch",
};

/** "Place" for a named place, "Address" for a plain street address. */
export function address_hint(suggestion: AddressSuggestion): string {
  return suggestion.name ? "Place" : "Address";
}

/**
 * The dropdown's rows: store matches first, then address and place matches. With addresses to
 * show, stores are cut to MIXED_STORE_LIMIT.
 */
export function mix_stop_options(stores: readonly Suggestion[], addresses: readonly AddressSuggestion[]): StopOption[] {
  const store_rows = (addresses.length > 0 ? stores.slice(0, MIXED_STORE_LIMIT) : stores).map(
    (suggestion): StopOption => ({ type: "store", suggestion }),
  );
  return [...store_rows, ...addresses.map((suggestion): StopOption => ({ type: "address", suggestion }))];
}

export interface AutocompleteOptions {
  /** Store suggestions for what's typed (recent stops on an empty field). Instant, on the phone. */
  suggest: (typed: string) => Suggestion[];
  /** Address and place suggestions. Rejections are retried once, then shown as a short note. */
  fetch: (text: string) => Promise<AddressFetchResult>;
  on_pick_store: (label: string) => void;
  on_pick_address: (suggestion: AddressSuggestion) => void;
}

/**
 * Wraps `input` so the stop dropdown can open under it. Returns the wrapper, which takes the
 * input's place in the layout, and a cancel function that closes it and drops any pending lookup.
 */
export function attach_autocomplete(input: HTMLInputElement, options: AutocompleteOptions): { wrapper: HTMLDivElement; cancel: () => void } {
  const wrapper = document.createElement("div");
  wrapper.className = "combo";
  if (input.parentNode) {
    input.replaceWith(wrapper);
  }
  const list = document.createElement("ul");
  const list_id = `${input.id}_suggestions`;
  list.id = list_id;
  list.className = "suggestions";
  list.setAttribute("role", "listbox");
  list.setAttribute("aria-label", "Stores and addresses");
  list.hidden = true;
  wrapper.append(input, list);

  input.setAttribute("role", "combobox");
  input.setAttribute("aria-autocomplete", "list");
  input.setAttribute("aria-expanded", "false");
  input.setAttribute("aria-controls", list_id);

  let items: StopOption[] = [];
  let active = -1;
  /** Address answers for `address_text` only; typing anything else hides them. */
  let addresses: AddressSuggestion[] = [];
  let address_note: string | null = null;
  let address_text = "";
  let debounce_timer: number | undefined;
  // iOS Safari takes focus off the field as the finger lifts, before the tap's click arrives,
  // so the list closes a moment after blur, and a tap picks on finger-up as well as on click.
  let close_timer: number | undefined;
  /** Bumped for every lookup and on cancel, so a stale answer is dropped. */
  let lookup_id = 0;

  const close = () => {
    list.hidden = true;
    items = [];
    active = -1;
    input.setAttribute("aria-expanded", "false");
    input.removeAttribute("aria-activedescendant");
  };

  const cancel = () => {
    window.clearTimeout(debounce_timer);
    lookup_id += 1;
    close();
  };

  const highlight = (index: number) => {
    active = index;
    const options_now = [...list.querySelectorAll('[role="option"]')];
    options_now.forEach((option, option_index) => option.setAttribute("aria-selected", String(option_index === index)));
    if (index >= 0) {
      input.setAttribute("aria-activedescendant", `${list_id}_${index}`);
      options_now[index]?.scrollIntoView?.({ block: "nearest" });
    } else {
      input.removeAttribute("aria-activedescendant");
    }
  };

  const choose = (item: StopOption) => {
    window.clearTimeout(close_timer);
    // finger-up and click both fire for one tap; the second does nothing.
    if (list.hidden) {
      return;
    }
    cancel();
    if (item.type === "store") {
      input.value = item.suggestion.label;
      options.on_pick_store(item.suggestion.label);
    } else {
      input.value = suggestion_label(item.suggestion);
      options.on_pick_address(item.suggestion);
    }
  };

  const option_row = (item: StopOption, index: number): HTMLLIElement => {
    const option = document.createElement("li");
    option.id = `${list_id}_${index}`;
    option.className =
      item.type === "store" ? `suggestion store_suggestion suggestion_${item.suggestion.kind}` : "suggestion address_suggestion";
    option.dataset.type = item.type;
    option.setAttribute("role", "option");
    option.setAttribute("aria-selected", "false");
    const text = document.createElement("span");
    text.className = "suggestion_text";
    const label = document.createElement("span");
    label.className = "suggestion_label";
    label.textContent = item.type === "store" ? item.suggestion.label : suggestion_label(item.suggestion);
    text.append(label);
    if (item.type === "address" && item.suggestion.name) {
      const address = document.createElement("span");
      address.className = "suggestion_address";
      address.textContent = item.suggestion.address;
      text.append(address);
    }
    const hint = document.createElement("span");
    hint.className = "suggestion_hint";
    hint.textContent = item.type === "store" ? STORE_HINTS[item.suggestion.kind] : address_hint(item.suggestion);
    option.append(text, hint);
    // Keep focus in the field where the browser allows it, and remember where the finger went
    // down so a scroll of the list isn't taken for a tap.
    let down: { x: number; y: number } | null = null;
    option.addEventListener("pointerdown", (event) => {
      event.preventDefault();
      down = { x: event.clientX, y: event.clientY };
    });
    option.addEventListener("pointerup", (event) => {
      const moved = down ? Math.hypot(event.clientX - down.x, event.clientY - down.y) : Infinity;
      down = null;
      if (moved < 10) {
        choose(item);
      }
    });
    option.addEventListener("click", () => choose(item));
    return option;
  };

  /** Draws the rows for the current text: stores now, plus any addresses already found for it. */
  const draw = () => {
    const text = input.value.trim();
    const current_addresses = text && text === address_text ? addresses : [];
    const note = text && text === address_text ? address_note : null;
    items = mix_stop_options(options.suggest(input.value), current_addresses);
    if (items.length === 0 && !note) {
      close();
      return;
    }
    const rows: HTMLLIElement[] = items.map(option_row);
    if (note) {
      const note_row = document.createElement("li");
      note_row.className = "suggestion_note";
      note_row.setAttribute("role", "presentation");
      note_row.textContent = note;
      rows.push(note_row);
    }
    list.replaceChildren(...rows);
    list.hidden = false;
    input.setAttribute("aria-expanded", String(items.length > 0));
    input.removeAttribute("aria-activedescendant");
    active = -1;
  };

  const look_up = async () => {
    const text = input.value.trim();
    lookup_id += 1;
    const lookup = lookup_id;
    const still_wanted = () => lookup === lookup_id && input.value.trim() === text && document.activeElement === input;
    let found: AddressSuggestion[] = [];
    let note: string | null = null;
    try {
      // A failed or timed-out lookup is retried once after about a second before the note shows.
      const result = await with_one_retry(() => options.fetch(text), { still_wanted });
      found = result.note ? [] : result.suggestions;
      note = result.note;
    } catch {
      note = "Couldn't load address suggestions. Keep typing; we'll look it up when you search.";
    }
    if (!still_wanted()) {
      return;
    }
    addresses = found;
    address_note = note;
    address_text = text;
    draw();
  };

  /** Stores straight away; addresses after the wait, once there are enough characters. */
  const update = () => {
    window.clearTimeout(close_timer);
    window.clearTimeout(debounce_timer);
    lookup_id += 1;
    draw();
    if (input.value.trim().length >= ADDRESS_MIN_CHARS && input.value.trim() !== address_text) {
      debounce_timer = window.setTimeout(() => void look_up(), ADDRESS_DEBOUNCE_MS);
    }
  };

  input.addEventListener("input", update);
  input.addEventListener("focus", () => {
    window.clearTimeout(close_timer);
    // An empty field shows recent stops; a filled one waits for typing or the down arrow.
    if (!input.value.trim()) {
      draw();
    }
  });
  input.addEventListener("blur", () => {
    window.clearTimeout(close_timer);
    close_timer = window.setTimeout(cancel, 250);
  });
  input.addEventListener("keydown", (event) => {
    if (list.hidden || items.length === 0) {
      if (event.key === "ArrowDown") {
        update();
        event.preventDefault();
      } else if (event.key === "Escape" && !list.hidden) {
        cancel();
        event.preventDefault();
      }
      return;
    }
    if (event.key === "ArrowDown") {
      highlight(Math.min(active + 1, items.length - 1));
      event.preventDefault();
    } else if (event.key === "ArrowUp") {
      highlight(Math.max(active - 1, -1));
      event.preventDefault();
    } else if (event.key === "Enter" && active >= 0) {
      const chosen = items[active];
      if (chosen) {
        choose(chosen);
      }
      event.preventDefault();
    } else if (event.key === "Escape") {
      cancel();
      event.preventDefault();
    }
  });
  return { wrapper, cancel };
}
