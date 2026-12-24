import { beforeEach, describe, expect, it, vi } from "vitest";
import { toast } from "svelte-sonner";
import { ACTION_IDS } from "$lib/app/action_registry/action_ids";
import { register_tab_actions } from "$lib/features/tab/application/tab_actions";
import {
  create_note_open_harness,
  make_vault,
} from "../helpers/note_open_harness";

vi.mock("svelte-sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
}));

function setup() {
  const harness = create_note_open_harness();
  const { registry, stores, services } = harness;
  register_tab_actions({ registry, stores, services } as never);
  stores.vault.set_vault(make_vault());
  return harness;
}

const ROUTES = [
  ["a click in the file tree", ACTION_IDS.document_open],
  ["Open to Side", ACTION_IDS.tab_open_to_side],
  ["a search result or a citation", ACTION_IDS.note_open],
] as const;

beforeEach(() => {
  vi.clearAllMocks();
});

describe.each(ROUTES)("%s", (_route, action_id) => {
  it.each(["LICENSE", "docs/Makefile", ".gitignore", "docs/a.log"])(
    "opens %s as a text document",
    async (path) => {
      const { registry, stores, services } = setup();

      await registry.execute(action_id, path);

      expect(stores.tab.tabs).toMatchObject([
        { kind: "document", file_path: path, file_type: "text" },
      ]);
      expect(stores.tab.active_tab_id).toBe(path);
      expect(services.note.open_note).not.toHaveBeenCalled();
      expect(toast.error).not.toHaveBeenCalled();
    },
  );

  it("refuses a file of a binary type with a message", async () => {
    const { registry, stores, services } = setup();

    await registry.execute(action_id, "docs/report.docx");

    expect(stores.tab.tabs).toEqual([]);
    expect(services.note.open_note).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalledExactlyOnceWith(
      "Couldn't open report.docx",
      expect.objectContaining({
        description: expect.stringContaining("not a text file") as unknown,
      }),
    );
  });
});

describe("Open to Side", () => {
  it("opens a PDF in its viewer, not in the note editor", async () => {
    const { registry, stores } = setup();

    await registry.execute(ACTION_IDS.tab_open_to_side, "docs/paper.pdf");

    expect(stores.tab.tabs).toMatchObject([
      { kind: "document", file_type: "pdf" },
    ]);
  });

  it("opens a note in the side pane", async () => {
    const { registry, stores } = setup();
    await registry.execute(ACTION_IDS.note_open, "a.md");

    await registry.execute(ACTION_IDS.tab_open_to_side, "b.md");

    expect(stores.tab.secondary_tab).toMatchObject({ note_path: "b.md" });
  });
});
