import { beforeEach, describe, expect, it, vi } from "vitest";
import { toast } from "svelte-sonner";
import {
  create_storage_problem_notice,
  DamagedFileError,
} from "$lib/features/assistant";

vi.mock("svelte-sonner", () => ({
  toast: { error: vi.fn(), warning: vi.fn() },
}));

describe("storage problem notice", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("tells one time for each vault until the storage works again", () => {
    const notice = create_storage_problem_notice("chats");

    notice.failed("save", "v1", "disk full");
    notice.failed("save", "v1", "disk full");
    expect(toast.error).toHaveBeenCalledTimes(1);

    notice.failed("save", "v2", "disk full");
    expect(toast.error).toHaveBeenCalledTimes(2);

    notice.recovered("save", "v1");
    notice.failed("save", "v1", "disk full");
    expect(toast.error).toHaveBeenCalledTimes(3);
  });

  it("does not tell about the saves that Browse mode refuses", () => {
    const notice = create_storage_problem_notice("chats");

    notice.failed("save", "v1", "cannot write to .carbide/ in browse mode");

    expect(toast.error).not.toHaveBeenCalled();
  });

  it("names the copy of a damaged file", () => {
    const notice = create_storage_problem_notice("chats");

    notice.failed("read", "v1", new DamagedFileError("a.json", "a.json.copy"));

    expect(toast.warning).toHaveBeenCalledExactlyOnceWith(
      "Your chats could not be read",
      { description: "The file was damaged. A copy is at a.json.copy." },
    );
  });

  it("says that only a part of a file was lost", () => {
    const notice = create_storage_problem_notice("proposed edits");

    notice.failed(
      "read",
      "v1",
      new DamagedFileError("a.json", "a.json.copy", { is_partial: true }),
    );

    expect(toast.warning).toHaveBeenCalledExactlyOnceWith(
      "Some of your proposed edits could not be read",
      { description: "The file was damaged. A copy is at a.json.copy." },
    );
  });
});
