import { describe, expect, it } from "vitest";
import { local_shortcut_sections } from "$lib/app/orchestration/help_data";
import { OMNIBAR_FILTERS_KEY, OMNIBAR_MODE_KEY } from "$lib/features/search";
import { normalize_event_to_key } from "$lib/features/hotkey";

function section(title: string) {
  const found = local_shortcut_sections().find(
    (entry) => entry.title === title,
  );
  if (!found) throw new Error(`no help section titled ${title}`);
  return found.shortcuts;
}

function alt_press(code: string): KeyboardEvent {
  return {
    key: "ƒ",
    code,
    altKey: true,
    ctrlKey: false,
    metaKey: false,
    shiftKey: false,
  } as KeyboardEvent;
}

describe("help dialog local shortcuts", () => {
  it("documents the omnibar keys with the keys the omnibar matches", () => {
    expect(section("Omnibar")).toEqual([
      { label: "Show Filters", key: OMNIBAR_FILTERS_KEY },
      { label: "Toggle Search / Ask", key: OMNIBAR_MODE_KEY },
    ]);
    expect(normalize_event_to_key(alt_press("KeyF"))).toBe(OMNIBAR_FILTERS_KEY);
    expect(normalize_event_to_key(alt_press("KeyA"))).toBe(OMNIBAR_MODE_KEY);
  });

  it("documents Cmd/Ctrl+Z as Undo Delete outside text fields", () => {
    expect(section("Outside Text Fields")).toEqual([
      { label: "Undo Delete", key: "CmdOrCtrl+Z" },
    ]);
  });
});
