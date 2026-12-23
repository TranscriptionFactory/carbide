import { beforeEach, describe, expect, it, vi } from "vitest";
import { toast } from "svelte-sonner";
import { ActionRegistry } from "$lib/app/action_registry/action_registry";
import { ACTION_IDS } from "$lib/app/action_registry/action_ids";
import { register_metadata_actions } from "$lib/features/metadata/application/metadata_actions";
import type { MetadataService } from "$lib/features/metadata/application/metadata_service";

vi.mock("svelte-sonner", () => ({
  toast: { error: vi.fn(), success: vi.fn() },
}));

function create_harness() {
  const registry = new ActionRegistry();
  const set_property_for_path = vi.fn().mockResolvedValue(undefined);
  register_metadata_actions(
    registry,
    { set_property_for_path } as unknown as MetadataService,
    {} as never,
    {} as never,
    { active_vault_id: "vault-1" } as never,
    {} as never,
  );
  const set_color = (note_path: string) =>
    registry.execute(ACTION_IDS.metadata_set_property_for_path, {
      note_path,
      key: "color",
      value: "blue",
    });
  return { set_color, set_property_for_path };
}

describe("metadata.set_property_for_path", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it.each([
    "image.png",
    "data.json",
    "docs/report.docx",
    "LICENSE",
    "a.md.bak",
  ])("refuses %s with one toast and no write", async (path) => {
    const { set_color, set_property_for_path } = create_harness();

    await set_color(path);

    expect(set_property_for_path).not.toHaveBeenCalled();
    expect(vi.mocked(toast.error).mock.calls.map(([text]) => text)).toEqual([
      "Properties work only on Markdown notes.",
    ]);
  });

  it.each(["docs/demo.md", "docs/DEMO.MD"])(
    "writes the property of the Markdown note %s",
    async (path) => {
      const { set_color, set_property_for_path } = create_harness();

      await set_color(path);

      expect(set_property_for_path.mock.calls).toEqual([
        ["vault-1", path, "color", "blue"],
      ]);
      expect(toast.error).not.toHaveBeenCalled();
    },
  );
});
