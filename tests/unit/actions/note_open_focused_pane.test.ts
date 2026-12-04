import { beforeEach, describe, expect, it, vi } from "vitest";
import { ACTION_IDS } from "$lib/app/action_registry/action_ids";
import { pane_tab_id } from "$lib/features/tab/state/tab_store.svelte";
import { as_note_path } from "$lib/shared/types/ids";
import {
  create_note_open_harness,
  make_note,
  make_vault,
} from "../helpers/note_open_harness";

vi.mock("svelte-sonner", () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
    warning: vi.fn(),
    loading: vi.fn().mockReturnValue("toast-id"),
    dismiss: vi.fn(),
  },
}));

const PRIMARY = "notes/primary.md";
const SIDE = "notes/side.md";
const TARGET = "notes/target.md";

function split_harness(focused: "primary" | "secondary") {
  const harness = create_note_open_harness();
  const { stores } = harness;
  stores.vault.set_vault(make_vault("vault1", "/vaults/v1", "vault"));
  for (const path of [PRIMARY, SIDE, TARGET]) {
    stores.notes.add_note(make_note(path).meta);
  }
  stores.tab.open_tab(as_note_path(PRIMARY), "primary");
  stores.editor.set_open_note(make_note(PRIMARY));
  stores.tab.open_tab(as_note_path(SIDE), "side", "secondary");
  stores.tab.set_active_pane(focused);
  return harness;
}

const OPENERS = [
  [
    "note_open",
    (registry: ReturnType<typeof split_harness>["registry"]) =>
      registry.execute(ACTION_IDS.note_open, TARGET),
  ],
  [
    "note_open_wiki_link",
    (registry: ReturnType<typeof split_harness>["registry"]) =>
      registry.execute(ACTION_IDS.note_open_wiki_link, {
        raw_path: "target",
        base_note_path: SIDE,
        source: "wiki",
      }),
  ],
] as const;

describe("opening a note follows the focused pane", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it.each(OPENERS)(
    "%s opens in the secondary pane when it is focused",
    async (_name, open) => {
      const { registry, stores, services } = split_harness("secondary");
      services.search.resolve_wiki_link.mockResolvedValue(TARGET);

      await open(registry);

      expect(stores.tab.secondary_active_tab_id).toBe(
        pane_tab_id("secondary", TARGET),
      );
      expect(stores.tab.find_tab_in_pane("primary", as_note_path(TARGET))).toBe(
        null,
      );
      expect(stores.editor.open_note?.meta.path).toBe(PRIMARY);
      expect(services.note.open_note).not.toHaveBeenCalled();
    },
  );

  it.each(OPENERS)(
    "%s opens in the primary pane when it is focused",
    async (_name, open) => {
      const { registry, stores, services } = split_harness("primary");
      services.search.resolve_wiki_link.mockResolvedValue(TARGET);

      await open(registry);

      expect(stores.tab.active_tab_id).toBe(TARGET);
      expect(stores.editor.open_note?.meta.path).toBe(TARGET);
      expect(stores.tab.pane_tabs("secondary").map((tab) => tab.id)).toEqual([
        pane_tab_id("secondary", SIDE),
      ]);
    },
  );

  it("sends a non-markdown target to the primary document viewer", async () => {
    const { registry, stores, services } = split_harness("secondary");

    await registry.execute(ACTION_IDS.note_open, "docs/report.pdf");

    expect(services.document.open_document).toHaveBeenCalled();
    expect(stores.tab.pane_tabs("secondary").map((tab) => tab.id)).toEqual([
      pane_tab_id("secondary", SIDE),
    ]);
  });
});
