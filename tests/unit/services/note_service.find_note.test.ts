import { describe, expect, it, vi } from "vitest";
import { as_note_path } from "$lib/shared/types/ids";
import { create_test_note } from "../helpers/test_fixtures";
import { create_note_service_harness } from "../helpers/note_service_harness";

const LOADED = create_test_note("docs/a", "a");
const CLOSED = create_test_note("closed/b", "b");

function setup() {
  const harness = create_note_service_harness();
  harness.notes_store.set_notes([LOADED]);
  const read_note = vi.fn((_vault_id, path) =>
    path === CLOSED.path
      ? Promise.resolve({ meta: CLOSED, markdown: "b" as never })
      : Promise.reject(new Error("note not found")),
  );
  harness.notes_port.read_note = read_note;
  return { ...harness, read_note };
}

describe("find_note", () => {
  it("gives a loaded note with no read", async () => {
    const { service, read_note } = setup();

    expect(await service.find_note(LOADED.path)).toEqual(LOADED);
    expect(read_note).not.toHaveBeenCalled();
  });

  it("gives a note of a folder that the tree did not load", async () => {
    const { service } = setup();

    expect(await service.find_note(CLOSED.path)).toEqual(CLOSED);
  });

  it("gives null for a note that does not exist", async () => {
    const { service } = setup();

    expect(await service.find_note(as_note_path("gone.md"))).toBeNull();
  });
});
