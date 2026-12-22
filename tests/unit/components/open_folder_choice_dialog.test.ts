/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";
import OpenFolderChoiceDialog from "$lib/features/vault/ui/open_folder_choice_dialog.svelte";
import { flushSync, mount, unmount } from "../helpers/svelte_client_runtime";

let cleanup = () => {};
afterEach(() => {
  cleanup();
});

function render_dialog() {
  const callbacks = {
    on_use_as_vault: vi.fn(),
    on_browse: vi.fn(),
    on_cancel: vi.fn(),
  };
  const app = mount(OpenFolderChoiceDialog, {
    target: document.body,
    props: { folder_path: "/home/user/Notes", ...callbacks },
  });
  flushSync();
  cleanup = () => {
    void unmount(app);
    document.body.replaceChildren();
  };
  const button = (label: string) =>
    [...document.querySelectorAll("button")].find(
      (candidate) => candidate.textContent?.trim() === label,
    );
  return { callbacks, button };
}

describe("open folder choice dialog", () => {
  it("names the folder and makes Use as a vault the default button", () => {
    const { button } = render_dialog();
    expect(document.body.textContent).toContain("Notes");
    expect(button("Use as a vault")?.dataset.confirmButton).toBe("primary");
    expect(button("Just browse")?.dataset.confirmButton).toBe("secondary");
  });

  it.each([
    ["Use as a vault", "on_use_as_vault"],
    ["Just browse", "on_browse"],
    ["Cancel", "on_cancel"],
  ] as const)("runs only its own callback for %s", (label, expected) => {
    const { callbacks, button } = render_dialog();
    button(label)?.click();
    for (const [name, callback] of Object.entries(callbacks)) {
      expect(callback).toHaveBeenCalledTimes(name === expected ? 1 : 0);
    }
  });
});
