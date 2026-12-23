/**
 * @vitest-environment jsdom
 */
import { expect, it, vi } from "vitest";
import { flushSync } from "svelte";
import { toast } from "svelte-sonner";
import { create_secondary_note_load_reactor } from "$lib/reactors/secondary_note_load.reactor.svelte";
import { TabStore } from "$lib/features/tab/state/tab_store.svelte";
import { as_note_path } from "$lib/shared/types/ids";

vi.mock("svelte-sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() },
}));

it("shows the cause when the file for the side pane cannot be opened", async () => {
  const tab_store = new TabStore();
  const note_path = as_note_path("docs/report.docx");
  const cause =
    'cannot read "/v/docs/report.docx" as text: the file is not text';
  const load_secondary_note = vi
    .fn()
    .mockResolvedValue({ note_path, error: new Error(cause) });
  const unmount = create_secondary_note_load_reactor(tab_store, {
    load_secondary_note,
  } as never);

  tab_store.open_tab(as_note_path("a.md"), "a");
  tab_store.open_tab(note_path, "report.docx", "secondary");
  flushSync();

  await vi.waitFor(() =>
    expect(toast.error).toHaveBeenCalledExactlyOnceWith(
      "Couldn't open report.docx",
      expect.objectContaining({ description: cause }),
    ),
  );
  unmount();
});
