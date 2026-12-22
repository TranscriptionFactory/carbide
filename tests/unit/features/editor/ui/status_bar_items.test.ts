import { describe, expect, it } from "vitest";
import {
  BUILT_IN_STATUS_BAR_ITEMS,
  plugin_status_bar_item_id,
  status_bar_item_defs,
  toggle_hidden_status_bar_item,
  visible_status_bar_item_ids,
} from "$lib/features/editor/domain/status_bar_items";
import { DEFAULT_EDITOR_SETTINGS } from "$lib/shared/types/editor_settings";

const defs = status_bar_item_defs(["wordy"]);
const all_present = new Set(defs.map((def) => def.id));
const none = new Set<string>();

describe("status_bar_items", () => {
  it("gives every built-in item a unique id and a label", () => {
    const ids = BUILT_IN_STATUS_BAR_ITEMS.map((def) => def.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const def of BUILT_IN_STATUS_BAR_ITEMS) {
      expect(def.label.length).toBeGreaterThan(0);
    }
  });

  it("orders the left side vault, browse mode, git, problems and the right side cursor, words, mode", () => {
    const state = { present: all_present, failing: none, hidden: [] };
    const left = visible_status_bar_item_ids(defs, "left", state);
    const right = visible_status_bar_item_ids(defs, "right", state);
    expect(left.slice(0, 4)).toEqual([
      "vault",
      "browse_mode",
      "git",
      "problems",
    ]);
    expect(right.slice(0, 3)).toEqual(["cursor", "word_count", "editor_mode"]);
    expect(right.at(-1)).toBe("notifications");
  });

  it("shows every item by default, with the theme toggle beside the notification bell", () => {
    const state = {
      present: all_present,
      failing: none,
      hidden: DEFAULT_EDITOR_SETTINGS.status_bar_hidden_items,
    };
    const right = visible_status_bar_item_ids(defs, "right", state);
    expect(DEFAULT_EDITOR_SETTINGS.status_bar_hidden_items).toEqual([]);
    expect(right.slice(-2)).toEqual(["theme_mode", "notifications"]);
  });

  it("drops a hidden item and an absent item", () => {
    const state = {
      present: new Set(["vault", "zoom"]),
      failing: none,
      hidden: ["zoom"],
    };
    expect(visible_status_bar_item_ids(defs, "left", state)).toEqual(["vault"]);
    expect(visible_status_bar_item_ids(defs, "right", state)).toEqual([]);
  });

  it("keeps a failing item visible although it is hidden", () => {
    const state = {
      present: new Set(["indexing"]),
      failing: new Set(["indexing"]),
      hidden: ["indexing"],
    };
    expect(visible_status_bar_item_ids(defs, "right", state)).toEqual([
      "indexing",
    ]);
  });

  it("lists plugin items under their own namespaced ids", () => {
    const id = plugin_status_bar_item_id("wordy");
    expect(defs.map((def) => def.id)).toContain(id);
    expect(id).not.toBe("wordy");
  });

  it("round-trips a toggle", () => {
    const hidden = toggle_hidden_status_bar_item([], "zoom");
    expect(hidden).toEqual(["zoom"]);
    expect(toggle_hidden_status_bar_item(hidden, "zoom")).toEqual([]);
  });
});
