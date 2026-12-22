// The address dropdown under an Address stop, the start and the end (an ARIA combobox). Starts
// after ADDRESS_MIN_CHARS characters, waits ADDRESS_DEBOUNCE_MS after the last keystroke, and
// ignores any answer that arrives after the text changed. Tap or click a suggestion; on a
// keyboard, arrows move, Enter picks and Escape closes.

import { ADDRESS_DEBOUNCE_MS, ADDRESS_MIN_CHARS, suggestion_label, with_one_retry, type AddressSuggestion } from "./address_lookup";

export interface AddressFetchResult {
  suggestions: AddressSuggestion[];
  /** Shown in the dropdown instead of suggestions, e.g. "Address suggestions are paused for today." */
  note: string | null;
}

export interface AddressAutocompleteOptions {
  /** Looks up suggestions for the typed text. Rejections are shown as a short note. */
  fetch: (text: string) => Promise<AddressFetchResult>;
  on_pick: (suggestion: AddressSuggestion) => void;
  /** False turns the dropdown off (a Store stop). Defaults to always on. */
  enabled?: () => boolean;
}

/**
 * Wraps `input` so the address list can open under it. Returns the wrapper, which takes the
 * input's place in the layout, and a cancel function that drops any pending lookup.
 */
export function attach_address_autocomplete(
  input: HTMLInputElement,
  options: AddressAutocompleteOptions,
): { wrapper: HTMLDivElement; cancel: () => void } {
  const wrapper = document.createElement("div");
  wrapper.className = "combo";
  input.replaceWith(wrapper);
  const list = document.createElement("ul");
  const list_id = `${input.id}_addresses`;
  list.id = list_id;
  list.className = "suggestions address_suggestions";
  list.setAttribute("role", "listbox");
  list.setAttribute("aria-label", "Address suggestions");
  list.hidden = true;
  wrapper.append(input, list);

  input.setAttribute("role", "combobox");
  input.setAttribute("aria-autocomplete", "list");
  input.setAttribute("aria-expanded", "false");
  input.setAttribute("aria-controls", list_id);

  const enabled = options.enabled ?? (() => true);
  let items: AddressSuggestion[] = [];
  let active = -1;
  let debounce_timer: number | undefined;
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
    [...list.children].forEach((child, child_index) => child.setAttribute("aria-selected", String(child_index === index)));
    if (index >= 0) {
      input.setAttribute("aria-activedescendant", `${list_id}_${index}`);
      list.children[index]?.scrollIntoView({ block: "nearest" });
    } else {
      input.removeAttribute("aria-activedescendant");
    }
  };

  const choose = (suggestion: AddressSuggestion) => {
    window.clearTimeout(close_timer);
    // finger-up and click both fire for one tap; the second does nothing.
    if (list.hidden) {
      return;
    }
    cancel();
    input.value = suggestion_label(suggestion);
    options.on_pick(suggestion);
  };

  const show_note = (text: string) => {
    items = [];
    active = -1;
    const note = document.createElement("li");
    note.className = "suggestion_note";
    note.setAttribute("role", "presentation");
    note.textContent = text;
    list.replaceChildren(note);
    list.hidden = false;
    input.setAttribute("aria-expanded", "false");
  };

  const show = (suggestions: AddressSuggestion[]) => {
    items = suggestions;
    if (items.length === 0) {
      close();
      return;
    }
    list.replaceChildren(
      ...items.map((item, index) => {
        const option = document.createElement("li");
        option.id = `${list_id}_${index}`;
        option.className = "suggestion address_suggestion";
        option.setAttribute("role", "option");
        option.setAttribute("aria-selected", "false");
        const label = document.createElement("span");
        label.className = "suggestion_label";
        label.textContent = item.name ?? item.address;
        option.append(label);
        if (item.name) {
          const address = document.createElement("span");
          address.className = "suggestion_address";
          address.textContent = item.address;
          option.append(address);
        }
        // Same tap handling as the store autofill: keep focus in the field and ignore scrolls.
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
      }),
    );
    list.hidden = false;
    input.setAttribute("aria-expanded", "true");
    active = -1;
  };

  const look_up = async () => {
    const text = input.value.trim();
    lookup_id += 1;
    const lookup = lookup_id;
    const still_wanted = () => lookup === lookup_id && input.value.trim() === text && document.activeElement === input;
    try {
      // A failed or timed-out lookup is retried once after about a second before the note shows.
      const result = await with_one_retry(() => options.fetch(text), { still_wanted });
      if (!still_wanted()) {
        return;
      }
      if (result.note) {
        show_note(result.note);
      } else {
        show(result.suggestions);
      }
    } catch {
      if (still_wanted()) {
        show_note("Couldn't load address suggestions. Keep typing; we'll look it up when you search.");
      }
    }
  };

  const schedule = () => {
    window.clearTimeout(debounce_timer);
    lookup_id += 1;
    if (!enabled() || input.value.trim().length < ADDRESS_MIN_CHARS) {
      close();
      return;
    }
    debounce_timer = window.setTimeout(() => void look_up(), ADDRESS_DEBOUNCE_MS);
  };

  input.addEventListener("input", schedule);
  input.addEventListener("focus", () => window.clearTimeout(close_timer));
  input.addEventListener("blur", () => {
    window.clearTimeout(close_timer);
    close_timer = window.setTimeout(cancel, 250);
  });
  input.addEventListener("keydown", (event) => {
    if (list.hidden || items.length === 0) {
      if (event.key === "ArrowDown" && enabled()) {
        schedule();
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
