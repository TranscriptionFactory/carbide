import { describe, expect, it, vi } from "vitest";
import { run_link_repair_operation } from "$lib/features/links/application/link_repair_operation";
import type { LinkRepairService } from "$lib/features/links/application/link_repair_service";
import { create_test_vault } from "../helpers/test_fixtures";

async function messages_for(repair_links: LinkRepairService["repair_links"]) {
  const messages: unknown[] = [];
  await run_link_repair_operation({
    link_repair: { repair_links } as unknown as LinkRepairService,
    vault_id: create_test_vault().id,
    path_map: new Map([["old.md", "new.md"]]),
    on_start: vi.fn(),
    on_progress: vi.fn(),
    on_success: (message) => messages.push(["success", message]),
    on_failed: (message) => messages.push(["failed", message]),
    on_error: (error) => messages.push(["error", error]),
  });
  return messages;
}

describe("run_link_repair_operation", () => {
  it("gives no message when no note changed", async () => {
    const result = { scanned: 2, rewritten: 0, failed: [] };
    expect(await messages_for(() => Promise.resolve(result))).toEqual([
      ["success", null],
    ]);
  });

  it.each([
    [3, "Link repair complete: 3 notes updated"],
    [1, "Link repair complete: 1 note updated"],
  ])(
    "counts only the notes that needed a change: %i of 5",
    async (rewritten, message) => {
      const result = { scanned: 5, rewritten, failed: [] };
      expect(await messages_for(() => Promise.resolve(result))).toEqual([
        ["success", message],
      ]);
    },
  );

  it.each([
    [["a.md"], "1 note not updated: a.md"],
    [
      ["a.md", "b.md", "c.md", "d.md", "e.md"],
      "5 notes not updated: a.md, b.md, c.md and 2 more",
    ],
  ])("names the notes that were not updated: %j", async (failed, message) => {
    const result = { scanned: 9, rewritten: 1, failed };
    expect(await messages_for(() => Promise.resolve(result))).toEqual([
      ["failed", message],
    ]);
  });

  it("reports a failed search for the linking notes", async () => {
    const error = new Error("index is locked");
    expect(await messages_for(() => Promise.reject(error))).toEqual([
      ["error", error],
    ]);
  });
});
