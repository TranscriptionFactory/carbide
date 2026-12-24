import { describe, expect, it, vi } from "vitest";
import { ActionRegistry } from "$lib/app/action_registry/action_registry";
import { ACTION_IDS } from "$lib/app/action_registry/action_ids";
import type { ActionRegistrationInput } from "$lib/app/action_registry/action_registration_input";
import { register_navigation_history_actions } from "$lib/features/tab/application/navigation_history_actions";
import { TabStore } from "$lib/features/tab/state/tab_store.svelte";
import { as_note_path } from "$lib/shared/types/ids";

function setup(existing_notes: string[], unloaded_notes: string[] = []) {
  const registry = new ActionRegistry();
  const tab = new TabStore();
  const notes = {
    notes: existing_notes.map((path) => ({ path: as_note_path(path) })),
  };
  const find_note = (path: string) =>
    Promise.resolve(
      [...existing_notes, ...unloaded_notes].includes(path) ? { path } : null,
    );
  const note_open = vi.fn((input: unknown) => {
    const { note_path } = input as { note_path: string };
    tab.open_tab(as_note_path(note_path), note_path);
  });

  registry.register({
    id: ACTION_IDS.tab_activate,
    label: "Activate Tab",
    execute: (tab_id) => {
      tab.activate_tab(String(tab_id));
    },
  });
  registry.register({
    id: ACTION_IDS.note_open,
    label: "Open Note",
    execute: note_open,
  });
  register_navigation_history_actions({
    registry,
    stores: { tab, notes },
    services: { note: { find_note } },
  } as unknown as ActionRegistrationInput);

  const visit = (path: string) => tab.open_tab(as_note_path(path), path);
  const back = () => registry.execute(ACTION_IDS.navigation_back);
  const forward = () => registry.execute(ACTION_IDS.navigation_forward);
  const visited = () =>
    tab.navigation_history.entries.map((entry) => entry.tab_id);

  return { tab, note_open, visit, back, forward, visited };
}

describe("navigation back and forward", () => {
  it("walk the visited tabs without recording their own jumps", async () => {
    const { tab, visit, back, forward, visited } = setup([]);
    visit("a.md");
    visit("b.md");
    visit("c.md");

    await back();
    expect(tab.active_tab_id).toBe("b.md");
    await back();
    expect(tab.active_tab_id).toBe("a.md");
    await forward();
    expect(tab.active_tab_id).toBe("b.md");
    await forward();
    expect(tab.active_tab_id).toBe("c.md");

    expect(visited()).toEqual(["a.md", "b.md", "c.md"]);
    expect(tab.navigation_history.index).toBe(2);
  });

  it("do nothing at either end of the history", async () => {
    const { tab, visit, back, forward, visited } = setup([]);
    visit("a.md");

    await back();
    await forward();

    expect(tab.active_tab_id).toBe("a.md");
    expect(visited()).toEqual(["a.md"]);
  });

  it("drop the forward entries when a new tab is visited after going back", async () => {
    const { tab, visit, back, forward, visited } = setup([]);
    visit("a.md");
    visit("b.md");
    visit("c.md");
    await back();
    await back();

    visit("d.md");
    await forward();

    expect(tab.active_tab_id).toBe("d.md");
    expect(visited()).toEqual(["a.md", "d.md"]);
  });

  it("reopen a closed note whose file still exists", async () => {
    const { tab, note_open, visit, back, visited } = setup(["a.md"]);
    visit("a.md");
    visit("b.md");
    tab.close_tab("a.md");

    await back();

    expect(note_open).toHaveBeenCalledWith({
      note_path: "a.md",
      cleanup_if_missing: false,
    });
    expect(tab.active_tab_id).toBe("a.md");
    expect(visited()).toEqual(["a.md", "b.md"]);
    expect(tab.navigation_history.index).toBe(0);
  });

  it("reopen a closed note of a folder that the tree did not load", async () => {
    const { tab, visit, back } = setup(["b.md"], ["closed/a.md"]);
    visit("closed/a.md");
    visit("b.md");
    tab.close_tab("closed/a.md");

    await back();

    expect(tab.active_tab_id).toBe("closed/a.md");
  });

  it("skip a closed note whose file is gone and forget it", async () => {
    const { tab, note_open, visit, back, visited } = setup([]);
    visit("a.md");
    visit("deleted.md");
    visit("c.md");
    tab.close_tab("deleted.md");

    await back();

    expect(note_open).not.toHaveBeenCalled();
    expect(tab.active_tab_id).toBe("a.md");
    expect(visited()).toEqual(["a.md", "c.md"]);
  });

  it("skip a closed tab that is not a note", async () => {
    const { tab, visit, back, visited } = setup([]);
    visit("a.md");
    tab.open_graph_tab("graph", "Graph");
    visit("c.md");
    tab.close_tab("graph");

    await back();

    expect(tab.active_tab_id).toBe("a.md");
    expect(visited()).toEqual(["a.md", "c.md"]);
  });

  it("stay put when every earlier entry is gone", async () => {
    const { tab, visit, back, visited } = setup([]);
    visit("gone.md");
    visit("b.md");
    tab.close_tab("gone.md");

    await back();

    expect(tab.active_tab_id).toBe("b.md");
    expect(visited()).toEqual(["b.md"]);
  });

  it("skip forward entries that are gone too", async () => {
    const { tab, visit, back, forward, visited } = setup([]);
    visit("a.md");
    visit("gone.md");
    visit("c.md");
    await back();
    await back();
    tab.close_tab("gone.md");

    await forward();

    expect(tab.active_tab_id).toBe("c.md");
    expect(visited()).toEqual(["a.md", "c.md"]);
  });
});
