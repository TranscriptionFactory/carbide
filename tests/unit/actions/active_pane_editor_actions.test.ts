import { beforeEach, describe, expect, it, vi } from "vitest";
import { ActionRegistry } from "$lib/app/action_registry/action_registry";
import { register_app_actions } from "$lib/app/orchestration/app_actions";
import { create_app_stores } from "$lib/app/bootstrap/create_app_stores";

const toast = vi.hoisted(() => ({
  info: vi.fn(),
  error: vi.fn(),
  success: vi.fn(),
}));
vi.mock("svelte-sonner", () => ({ toast }));

function fake_editor(can_link = true) {
  return {
    edit_link: vi.fn(() => can_link),
    turn_into: vi.fn(),
    duplicate_block: vi.fn(),
  };
}

function setup(options: { can_link?: boolean; second_mounted?: boolean } = {}) {
  const registry = new ActionRegistry();
  const stores = create_app_stores();
  const first = fake_editor(options.can_link);
  const second = fake_editor(options.can_link);
  register_app_actions({
    registry,
    stores,
    services: { editor: first },
    secondary_editor: () => (options.second_mounted === false ? null : second),
    default_mount_config: {},
  } as never);
  return { registry, stores, first, second };
}

const ACTIONS = [
  ["editor.edit_link", "edit_link", []],
  ["editor.turn_into.code_block", "turn_into", ["code_block"]],
  ["editor.duplicate_block", "duplicate_block", []],
] as const;

beforeEach(() => {
  vi.clearAllMocks();
});

describe.each(ACTIONS)("%s", (action_id, method, args) => {
  it("changes the note of the first pane when that pane is active", async () => {
    const { registry, first, second } = setup();
    await registry.execute(action_id);
    expect(first[method].mock.calls).toEqual([args]);
    expect(second[method]).not.toHaveBeenCalled();
  });

  it("changes the note of the second pane when that pane is active", async () => {
    const { registry, stores, first, second } = setup();
    stores.tab.active_pane = "secondary";
    await registry.execute(action_id);
    expect(second[method].mock.calls).toEqual([args]);
    expect(first[method]).not.toHaveBeenCalled();
  });

  it("changes no note when the active second pane has no editor", async () => {
    const { registry, stores, first } = setup({ second_mounted: false });
    stores.tab.active_pane = "secondary";
    await registry.execute(action_id);
    expect(first[method]).not.toHaveBeenCalled();
  });

  it.each(["source", "read_only"] as const)(
    "changes nothing in %s mode and says why",
    async (mode) => {
      const { registry, stores, first } = setup();
      stores.editor.editor_mode = mode;
      await registry.execute(action_id);
      expect(first[method]).not.toHaveBeenCalled();
      expect(toast.info).toHaveBeenCalledOnce();
    },
  );
});

it("asks for a selection when there is nothing to link", async () => {
  const { registry } = setup({ can_link: false });
  await registry.execute("editor.edit_link");
  expect(toast.info).toHaveBeenCalledExactlyOnceWith(
    "Select the text to link first",
  );
});
