/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";
import VaultLinksDialog from "$lib/features/vault/ui/vault_links_dialog.svelte";
import { flushSync, mount, unmount } from "../helpers/svelte_client_runtime";

let cleanup = () => {};
afterEach(() => {
  cleanup();
});

function render_dialog() {
  const callbacks = { on_open: vi.fn(), on_cancel: vi.fn() };
  const app = mount(VaultLinksDialog, {
    target: document.body,
    props: {
      question: {
        vault_id: "vault-a",
        vault_path: "/vault/a",
        links_hash: "hash-1",
        links: [
          { path: ".carbide", target: "/home/user/dotfiles/carbide" },
          { path: ".carbide/bases", target: "/srv/bases" },
        ],
      },
      ...callbacks,
    },
  });
  flushSync();
  cleanup = () => {
    void unmount(app);
    document.body.replaceChildren();
  };
  const button = (name: string) =>
    document.querySelector<HTMLButtonElement>(
      `[data-confirm-button="${name}"]`,
    );
  return { callbacks, button };
}

describe("vault links dialog", () => {
  it("names each real target and warns the user", () => {
    render_dialog();
    const text = document.body.textContent.replace(/\s+/g, " ");
    expect(text).toContain("/home/user/dotfiles/carbide");
    expect(text).toContain("/srv/bases");
    expect(text).toContain("read and write");
    expect(text).toContain("only if you made");
  });

  it("puts the focus on Cancel", async () => {
    const { button } = render_dialog();
    await vi.waitFor(() => {
      expect(document.activeElement).toBe(button("cancel"));
    });
    expect(button("primary")?.textContent.trim()).toBe("Open vault");
  });

  it.each([
    ["primary", "on_open"],
    ["cancel", "on_cancel"],
  ] as const)("runs only its own callback for %s", (name, expected) => {
    const { callbacks, button } = render_dialog();
    button(name)?.click();
    for (const [callback_name, callback] of Object.entries(callbacks)) {
      expect(callback).toHaveBeenCalledTimes(
        callback_name === expected ? 1 : 0,
      );
    }
  });
});
