import { beforeEach, describe, expect, it, vi } from "vitest";
import { toast } from "svelte-sonner";
import { ACTION_IDS } from "$lib/app/action_registry/action_ids";
import { register_tab_actions } from "$lib/features/tab/application/tab_actions";
import { as_note_path } from "$lib/shared/types/ids";
import {
  create_note_open_harness,
  make_note,
  make_vault,
} from "../helpers/note_open_harness";

vi.mock("svelte-sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
}));

const BINARY = "docs/BINFILE.md";
const CAUSE = 'cannot read "/v/docs/BINFILE.md" as text: the file is not text';

function refusing_harness() {
  const harness = create_note_open_harness();
  const { registry, stores, services } = harness;
  register_tab_actions({ registry, stores, services } as never);
  stores.vault.set_vault(make_vault());
  stores.tab.open_tab(as_note_path("a.md"), "a");
  stores.tab.open_tab(as_note_path("b.md"), "b");
  stores.tab.activate_tab("a.md");
  stores.editor.set_open_note(make_note("a.md"));
  services.note.open_note.mockImplementation((path) => {
    if (path === BINARY)
      return Promise.resolve({ status: "failed", error: CAUSE });
    stores.editor.set_open_note(make_note(path));
    return Promise.resolve({ status: "opened", selected_folder_path: "" });
  });
  return harness;
}

function expect_one_message() {
  expect(toast.error).toHaveBeenCalledExactlyOnceWith(
    "Couldn't open BINFILE",
    expect.objectContaining({ description: CAUSE }),
  );
}

describe("opening a file that the editor refuses", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("note.open shows the cause and keeps the open note", async () => {
    const { registry, stores } = refusing_harness();

    await registry.execute(ACTION_IDS.note_open, BINARY);

    expect_one_message();
    expect(stores.tab.active_tab_id).toBe("a.md");
    expect(stores.editor.open_note?.meta.path).toBe("a.md");
  });

  it("Open to Side into the primary pane shows the cause and returns to the open note", async () => {
    const { registry, stores } = refusing_harness();
    stores.tab.open_tab(as_note_path("side.md"), "side", "secondary");

    await registry.execute(ACTION_IDS.tab_open_to_side, BINARY);

    expect_one_message();
    expect(stores.tab.active_tab_id).toBe("a.md");
    expect(stores.tab.active_pane).toBe("secondary");
    expect(stores.tab.tabs.some((tab) => tab.id === BINARY)).toBe(false);
    expect(stores.editor.open_note?.meta.path).toBe("a.md");
  });

  it("a tab whose file is refused does not show the note of another tab", async () => {
    const { registry, stores } = refusing_harness();
    stores.tab.open_tab(as_note_path(BINARY), "BINFILE");
    stores.tab.activate_tab("a.md");

    await registry.execute(ACTION_IDS.tab_activate, BINARY);

    expect_one_message();
    expect(stores.editor.open_note).toBeNull();
  });

  it("note.open on such a tab does not show the note of another tab", async () => {
    const { registry, stores } = refusing_harness();
    stores.tab.open_tab(as_note_path(BINARY), "BINFILE");
    stores.tab.activate_tab("a.md");

    await registry.execute(ACTION_IDS.note_open, BINARY);

    expect_one_message();
    expect(stores.editor.open_note).toBeNull();
  });
});
