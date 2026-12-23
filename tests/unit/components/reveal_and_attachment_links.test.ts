/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";
vi.mock(
  "$lib/app/context/app_context.svelte",
  async () => import("../helpers/mock_app_context"),
);
vi.mock(
  "$lib/features/vault/ui/vault_switcher_dropdown.svelte",
  async () => import("../helpers/ui_stubs/vault_switcher_stub.svelte"),
);
vi.mock(
  "$lib/features/folder/ui/virtual_file_tree.svelte",
  async () => import("../helpers/ui_stubs/virtual_file_tree_stub.svelte"),
);
vi.mock(
  "$lib/app/bootstrap/ui/workbench_view_stack.svelte",
  async () => import("../helpers/ui_stubs/dialog_fragment.svelte"),
);
vi.mock(
  "$lib/app/bootstrap/ui/view_location_menu.svelte",
  async () => import("../helpers/ui_stubs/view_location_menu_stub.svelte"),
);
vi.mock(
  "$lib/components/ui/sidebar/index.js",
  async () => import("../helpers/ui_stubs/sidebar"),
);
vi.mock(
  "$lib/components/ui/tooltip/index.js",
  async () => import("../helpers/ui_stubs/tooltip"),
);
import WorkspaceSidebar from "$lib/app/bootstrap/ui/workspace_sidebar.svelte";
import SidebarFileTree from "$lib/app/bootstrap/ui/sidebar_file_tree.svelte";
import LinksPanel from "$lib/features/links/ui/links_panel.svelte";
import { create_app_stores } from "$lib/app/bootstrap/create_app_stores";
import { ACTION_IDS } from "$lib/app/action_registry/action_ids";
import { create_test_vault } from "../helpers/test_fixtures";
import { render_with_app_context } from "../helpers/render_with_app_context";
import { flushSync } from "../helpers/svelte_client_runtime";

let cleanup = () => {};
afterEach(() => {
  cleanup();
});

describe("the vault item Reveal", () => {
  it("shows the vault folder in the file manager", () => {
    const stores = create_app_stores();
    stores.vault.set_vault(create_test_vault());
    const execute = vi.fn().mockResolvedValue(undefined);
    const view = render_with_app_context(WorkspaceSidebar, {
      app_context: { stores, action_registry: { execute } as never },
      props: { views: [] },
    });
    cleanup = () => {
      view.cleanup();
    };
    view.target
      .querySelector<HTMLElement>('[data-testid="reveal-vault"]')
      ?.click();

    expect(execute.mock.calls).toEqual([
      [ACTION_IDS.shell_reveal_in_file_manager, "/vaults/other"],
    ]);
  });
});

describe("Reveal in the file tree", () => {
  function render_tree() {
    const stores = create_app_stores();
    stores.vault.set_vault(create_test_vault());
    const execute = vi.fn().mockResolvedValue(undefined);
    const view = render_with_app_context(SidebarFileTree, {
      app_context: { stores, action_registry: { execute } as never },
      props: { nodes: [] },
    });
    cleanup = () => {
      view.cleanup();
    };
    return { execute, target: view.target };
  }

  it.each([
    ["reveal-vault-file", "/test/vault/docs/a.md"],
    ["reveal-linked-file", "/external/b.pdf"],
  ])("sends the absolute path for %s", (testid, expected) => {
    const { execute, target } = render_tree();
    target.querySelector<HTMLElement>(`[data-testid="${testid}"]`)?.click();

    expect(execute.mock.calls).toEqual([
      [ACTION_IDS.shell_reveal_in_file_manager, expected],
    ]);
  });

  it("offers no Open in Default App item", () => {
    const { target } = render_tree();
    expect(target.querySelector('[data-testid="default-app-item"]')).toBeNull();
  });
});

describe("an attachment in the links panel", () => {
  it.each(["local", "indexed"] as const)(
    "resolves the %s link against its note",
    (source) => {
      const stores = create_app_stores();
      stores.vault.set_vault(create_test_vault());
      stores.links.start_global_load("notes/source.md");
      if (source === "local") {
        stores.links.set_local_snapshot("notes/source.md", {
          outlink_paths: [],
          attachment_paths: ["../files/data.zip"],
          external_links: [],
        });
      } else {
        stores.links.set_global_snapshot("notes/source.md", {
          backlinks: [],
          outlinks: [],
          orphan_links: [],
          attachments: [
            { target_path: "../files/data.zip", display_text: "data.zip" },
          ],
        });
      }
      const execute = vi.fn().mockResolvedValue(undefined);
      const view = render_with_app_context(LinksPanel, {
        app_context: { stores, action_registry: { execute } as never },
      });
      cleanup = () => {
        view.cleanup();
      };
      const buttons = () => [
        ...view.target.querySelectorAll<HTMLElement>("button"),
      ];
      buttons()
        .find((button) => button.textContent?.includes("Attachments"))
        ?.click();
      flushSync();
      buttons()
        .find((button) => button.textContent?.includes("data.zip"))
        ?.click();

      expect(execute.mock.calls).toEqual([
        [
          ACTION_IDS.note_open_wiki_link,
          {
            raw_path: "../files/data.zip",
            base_note_path: "notes/source.md",
            source: "markdown",
          },
        ],
      ]);
    },
  );

  it("sends the decoded path of a file: URL", () => {
    const stores = create_app_stores();
    stores.vault.set_vault(create_test_vault());
    stores.links.start_global_load("notes/source.md");
    stores.links.set_local_snapshot("notes/source.md", {
      outlink_paths: [],
      attachment_paths: ["file:///outside/a%20b.zip"],
      external_links: [],
    });
    const execute = vi.fn().mockResolvedValue(undefined);
    const view = render_with_app_context(LinksPanel, {
      app_context: { stores, action_registry: { execute } as never },
    });
    cleanup = () => {
      view.cleanup();
    };
    const click_button = (text: string) => {
      [...view.target.querySelectorAll<HTMLElement>("button")]
        .find((button) => button.textContent?.includes(text))
        ?.click();
      flushSync();
    };
    click_button("Attachments");
    click_button("a%20b.zip");

    expect(execute.mock.calls).toEqual([
      [
        ACTION_IDS.note_open_wiki_link,
        {
          raw_path: "file:///outside/a b.zip",
          base_note_path: "notes/source.md",
          source: "markdown",
        },
      ],
    ]);
  });
});
