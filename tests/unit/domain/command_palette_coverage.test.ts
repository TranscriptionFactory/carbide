import { describe, expect, it } from "vitest";
import { ACTION_IDS } from "$lib/app/action_registry/action_ids";
import { create_app_stores } from "$lib/app/bootstrap/create_app_stores";
import { DEFAULT_HOTKEYS } from "$lib/features/hotkey";
import { COMMAND_TO_ACTION_ID } from "$lib/features/search/application/omnibar_actions";
import { build_command_context } from "$lib/features/search/domain/build_command_context";
import {
  COMMANDS_REGISTRY,
  is_sidebar_view_command,
} from "$lib/features/search/domain/search_commands";
import { as_note_path } from "$lib/shared/types/ids";
import {
  create_open_note_state,
  create_test_note,
  create_test_vault,
} from "../helpers/test_fixtures";

type Stores = ReturnType<typeof create_app_stores>;

function available(stores: Stores): Set<string> {
  const context = build_command_context(stores);
  return new Set(
    COMMANDS_REGISTRY.filter((c) => !c.when || c.when(context)).map(
      (c) => c.id,
    ),
  );
}

function open_note(stores: Stores, name: string) {
  stores.editor.set_open_note(
    create_open_note_state(create_test_note(name, name)),
  );
  stores.tab.open_tab(as_note_path(`${name}.md`), name);
}

describe("palette and action tables", () => {
  it("lists a command for each default hotkey except the palette itself", () => {
    const listed = new Set(
      COMMANDS_REGISTRY.map((command) => COMMAND_TO_ACTION_ID[command.id]),
    );
    const missing = DEFAULT_HOTKEYS.map((binding) => binding.action_id).filter(
      (id) => id !== ACTION_IDS.omnibar_toggle && !listed.has(id),
    );
    expect(missing).toEqual([]);
  });

  it("gives each listed command an action", () => {
    const dead = COMMANDS_REGISTRY.map((command) => command.id).filter(
      (id) => !is_sidebar_view_command(id) && !COMMAND_TO_ACTION_ID[id],
    );
    expect(dead).toEqual([]);
  });

  it("lists each mapped command and no id twice", () => {
    const ids = COMMANDS_REGISTRY.map((command) => command.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(
      Object.keys(COMMAND_TO_ACTION_ID).filter((id) => !ids.includes(id)),
    ).toEqual([]);
  });

  it("names the source split and the editor split differently", () => {
    const label = (id: string) =>
      DEFAULT_HOTKEYS.find((binding) => binding.action_id === id)?.label;
    const command = (action_id: string) =>
      COMMANDS_REGISTRY.find((c) => COMMAND_TO_ACTION_ID[c.id] === action_id)
        ?.label;
    for (const [id, name] of [
      [ACTION_IDS.editor_toggle_split_view, "Toggle Source Split"],
      [ACTION_IDS.tab_toggle_split, "Split Editor"],
    ] as const) {
      expect(label(id)).toBe(name);
      expect(command(id)).toBe(name);
    }
  });

  it.each(["new window", "dark", "reveal", "toggle panel", "close tab"])(
    "has a command for %j",
    (text) => {
      expect(
        COMMANDS_REGISTRY.some((c) => c.label.toLowerCase().includes(text)),
      ).toBe(true);
    },
  );
});

describe("command availability", () => {
  it("hides commands that need a note, a tab or a vault", () => {
    const listed = available(create_app_stores());
    for (const id of [
      "note.copy_block_link",
      "save_file",
      "find_in_file",
      "toggle_editor_mode",
      "close_tab",
      "next_tab",
      "reopen_closed_tab",
      "split_editor",
      "open_in_split_view",
      "reveal_in_file_tree",
      "sync_index",
      "reindex_vault",
      "update_embeddings",
      "rebuild_embeddings",
    ]) {
      expect(listed.has(id), id).toBe(false);
    }
  });

  it("offers note and tab commands for an open note", () => {
    const stores = create_app_stores();
    stores.vault.set_vault(create_test_vault());
    open_note(stores, "a");
    const listed = available(stores);
    for (const id of [
      "note.copy_block_link",
      "save_file",
      "find_in_file",
      "toggle_editor_mode",
      "close_tab",
      "split_editor",
      "open_in_split_view",
      "reveal_in_file_tree",
      "sync_index",
    ]) {
      expect(listed.has(id), id).toBe(true);
    }
    expect(listed.has("next_tab")).toBe(false);
    open_note(stores, "b");
    expect(available(stores).has("next_tab")).toBe(true);
  });

  it("offers Reopen Closed Tab only after a tab closed", () => {
    const stores = create_app_stores();
    stores.tab.push_closed_history({
      kind: "note",
      note_path: as_note_path("a.md"),
      title: "a",
    } as never);
    expect(available(stores).has("reopen_closed_tab")).toBe(true);
  });

  it("keeps the source split available to close it, but not in read-only mode", () => {
    const stores = create_app_stores();
    open_note(stores, "a");
    stores.editor.set_split_view(true);
    expect(available(stores).has("open_in_split_view")).toBe(true);
    stores.editor.set_split_view(false);
    stores.editor.set_editor_mode("read_only");
    const listed = available(stores);
    expect(listed.has("open_in_split_view")).toBe(false);
    expect(listed.has("note.copy_block_link")).toBe(false);
  });
});
