// The autofill list under a stop field (an ARIA combobox). Tap or click a suggestion; on a
// keyboard, arrows move, Enter picks and Escape closes.

import type { Suggestion } from "./store_suggestions";

export interface AutocompleteOptions {
  suggest: (typed: string) => Suggestion[];
  on_pick: (label: string) => void;
}

const KIND_HINTS: Readonly<Record<Suggestion["kind"], string>> = {
  recent: "Recent",
  category: "Fastest one on your route",
  chain: "",
};

/**
 * Wraps `input` so a suggestion list can open under it. Returns the wrapper, which takes the
 * input's place in the layout.
 */
export function attach_autocomplete(input: HTMLInputElement, options: AutocompleteOptions): HTMLDivElement {
  const wrapper = document.createElement("div");
  wrapper.className = "combo";
  const list = document.createElement("ul");
  const list_id = `${input.id}_suggestions`;
  list.id = list_id;
  list.className = "suggestions";
  list.setAttribute("role", "listbox");
  list.hidden = true;
  wrapper.append(input, list);

  input.setAttribute("role", "combobox");
  input.setAttribute("aria-autocomplete", "list");
  input.setAttribute("aria-expanded", "false");
  input.setAttribute("aria-controls", list_id);

  let items: Suggestion[] = [];
  let active = -1;

  const close = () => {
    list.hidden = true;
    items = [];
    active = -1;
    input.setAttribute("aria-expanded", "false");
    input.removeAttribute("aria-activedescendant");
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

  // iOS Safari takes focus off the field as the finger lifts, before the tap's click arrives,
  // so closing on blur straight away swallowed taps. The list now closes a moment after blur,
  // and a tap picks on finger-up as well as on click.
  let close_timer: number | undefined;

  const choose = (label: string) => {
    window.clearTimeout(close_timer);
    // finger-up and click both fire for one tap; the second does nothing.
    if (list.hidden && input.value === label) {
      return;
    }
    input.value = label;
    close();
    options.on_pick(label);
  };

  const pick = (index: number) => {
    const chosen = items[index];
    if (chosen) {
      choose(chosen.label);
    }
  };

  const open = () => {
    items = options.suggest(input.value);
    if (items.length === 0) {
      close();
      return;
    }
    list.replaceChildren(
      ...items.map((item, index) => {
        const option = document.createElement("li");
        option.id = `${list_id}_${index}`;
        option.className = `suggestion suggestion_${item.kind}`;
        option.setAttribute("role", "option");
        option.setAttribute("aria-selected", "false");
        const label = document.createElement("span");
        label.className = "suggestion_label";
        label.textContent = item.label;
        option.append(label);
        if (KIND_HINTS[item.kind]) {
          const hint = document.createElement("span");
          hint.className = "suggestion_hint";
          hint.textContent = KIND_HINTS[item.kind];
          option.append(hint);
        }
        // Keep focus in the field where the browser allows it, and remember where the finger
        // went down so a scroll of the list isn't taken for a tap.
        let down: { x: number; y: number } | null = null;
        option.addEventListener("pointerdown", (event) => {
          event.preventDefault();
          down = { x: event.clientX, y: event.clientY };
        });
        option.addEventListener("pointerup", (event) => {
          const moved = down ? Math.hypot(event.clientX - down.x, event.clientY - down.y) : Infinity;
          down = null;
          if (moved < 10) {
            choose(item.label);
          }
        });
        option.addEventListener("click", () => choose(item.label));
        return option;
      }),
    );
    list.hidden = false;
    input.setAttribute("aria-expanded", "true");
    active = -1;
  };

  input.addEventListener("input", open);
  input.addEventListener("focus", () => {
    window.clearTimeout(close_timer);
    open();
  });
  input.addEventListener("blur", () => {
    window.clearTimeout(close_timer);
    close_timer = window.setTimeout(close, 250);
  });
  input.addEventListener("keydown", (event) => {
    if (list.hidden) {
      if (event.key === "ArrowDown") {
        open();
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
      pick(active);
      event.preventDefault();
    } else if (event.key === "Escape") {
      close();
      event.preventDefault();
    }
  });
  return wrapper;
}
