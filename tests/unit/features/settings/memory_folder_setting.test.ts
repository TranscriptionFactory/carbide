import { describe, expect, it } from "vitest";
import { SETTINGS_CATALOG } from "$lib/features/settings/domain/settings_catalog";
import { DEFAULT_EDITOR_SETTINGS } from "$lib/shared/types/editor_settings";

describe("memory_folder setting", () => {
  it("defaults to Memory and is catalogued under AI", () => {
    expect(DEFAULT_EDITOR_SETTINGS.memory_folder).toBe("Memory");

    const entry = SETTINGS_CATALOG.find((d) => d.key === "memory_folder");
    expect(entry?.group).toBe("ai");
    expect(entry?.keywords).toContain("memory");
    expect(entry?.description).toContain("memory: true");
  });
});
