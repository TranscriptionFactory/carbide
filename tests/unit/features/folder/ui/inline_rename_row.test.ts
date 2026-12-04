/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";
vi.mock(
  "$lib/app/context/app_context.svelte",
  async () => import("../../../helpers/mock_app_context"),
);
vi.mock(
  "$lib/components/ui/context-menu",
  async () => import("../../../helpers/ui_stubs/context_menu"),
);
import FileTreeRow from "$lib/features/folder/ui/file_tree_row.svelte";
import { ACTION_IDS } from "$lib/app/action_registry/action_ids";
import { UIStore } from "$lib/app/orchestration/ui_store.svelte";
import type { FlatTreeNode } from "$lib/shared/types/filetree";
import { render_with_app_context } from "../../../helpers/render_with_app_context";
import { flushSync } from "../../../helpers/svelte_client_runtime";

type Kind = "note" | "folder";

function make_node(kind: Kind): FlatTreeNode {
  const is_folder = kind === "folder";
  return {
    id: is_folder ? "docs" : "docs/beta.md",
    path: is_folder ? "docs" : "docs/beta.md",
    name: is_folder ? "docs" : "beta",
    depth: 0,
    is_folder,
    is_expanded: false,
    is_loading: false,
    has_error: false,
    error_message: null,
    note: is_folder
      ? null
      : {
          id: "docs/beta.md",
          path: "docs/beta.md",
          name: "beta",
          title: "beta",
          blurb: "",
          mtime_ms: 1,
          ctime_ms: 0,
          size_bytes: 0,
          file_type: null,
        },
    folder_note: null,
    file_meta: null,
    parent_path: is_folder ? "" : "docs",
    is_load_more: false,
  } as unknown as FlatTreeNode;
}

function render_row(
  kind: Kind,
  options: { git_status?: "modified" | "untracked" } = {},
) {
  const ui = new UIStore();
  const execute = vi.fn().mockImplementation(async (id: string, ...args) => {
    if (id === ACTION_IDS.file_update_inline_rename && ui.inline_rename) {
      ui.inline_rename.draft = String(args[0]);
      ui.inline_rename.error = null;
    }
    if (id === ACTION_IDS.file_cancel_inline_rename) {
      ui.inline_rename = null;
    }
  });
  const node = make_node(kind);
  const view = render_with_app_context(FileTreeRow, {
    app_context: {
      action_registry: { execute } as never,
      stores: { ui } as never,
    },
    props: {
      node,
      is_selected: false,
      on_toggle_folder: vi.fn(),
      on_select_note: vi.fn(),
      on_select_folder: vi.fn(),
      on_retry_load: vi.fn(),
      on_retry_load_more: vi.fn(),
      ...options,
    },
  });
  const begin = () => {
    ui.inline_rename = {
      kind,
      path: node.path,
      draft: node.name,
      error: null,
    };
    flushSync();
  };
  const field = () =>
    view.target.querySelector<HTMLInputElement>("input[aria-label='Name']");
  const required_field = () => {
    const el = field();
    if (!el) throw new Error("rename field is not rendered");
    return el;
  };
  const type = (value: string) => {
    const el = required_field();
    el.value = value;
    el.dispatchEvent(new Event("input", { bubbles: true }));
    flushSync();
  };
  const key = (name: string) => {
    required_field().dispatchEvent(
      new KeyboardEvent("keydown", { key: name, bubbles: true }),
    );
    flushSync();
  };
  return { ...view, ui, execute, begin, field, required_field, type, key };
}

const commit_id = (kind: Kind) =>
  kind === "folder"
    ? ACTION_IDS.folder_commit_inline_rename
    : ACTION_IDS.note_commit_inline_rename;

afterEach(() => {
  document.body.innerHTML = "";
});

describe.each(["note", "folder"] as const)(
  "inline rename of a %s row",
  (kind) => {
    it("shows no field until a rename starts", () => {
      const row = render_row(kind);
      expect(row.field()).toBeNull();
      row.cleanup();
    });

    it("replaces the label with a pre-filled, focused field", () => {
      const row = render_row(kind);
      row.begin();
      expect(row.field()?.value).toBe(kind === "folder" ? "docs" : "beta");
      expect(document.activeElement).toBe(row.field());
      row.cleanup();
    });

    it("Enter commits", () => {
      const row = render_row(kind);
      row.begin();
      row.type("renamed");
      row.key("Enter");
      expect(row.execute).toHaveBeenCalledWith(commit_id(kind));
      row.cleanup();
    });

    it("Escape cancels without committing", () => {
      const row = render_row(kind);
      row.begin();
      row.type("renamed");
      row.key("Escape");
      expect(row.execute).toHaveBeenCalledWith(
        ACTION_IDS.file_cancel_inline_rename,
      );
      expect(row.execute).not.toHaveBeenCalledWith(commit_id(kind));
      expect(row.field()).toBeNull();
      row.cleanup();
    });

    it("blur commits a changed name", () => {
      const row = render_row(kind);
      row.begin();
      row.type("renamed");
      row.required_field().dispatchEvent(new FocusEvent("blur"));
      expect(row.execute).toHaveBeenCalledWith(commit_id(kind));
      row.cleanup();
    });

    it.each([
      ["unchanged", (name: string) => name],
      ["empty", () => "  "],
    ])("blur cancels when the name is %s", (_label, next) => {
      const row = render_row(kind);
      row.begin();
      row.type(next(row.required_field().value));
      row.required_field().dispatchEvent(new FocusEvent("blur"));
      expect(row.execute).not.toHaveBeenCalledWith(commit_id(kind));
      expect(row.execute).toHaveBeenCalledWith(
        ACTION_IDS.file_cancel_inline_rename,
      );
      row.cleanup();
    });

    it("shows the reason and keeps the field open on an invalid name", () => {
      const row = render_row(kind);
      row.begin();
      row.type("a/b");
      row.key("Enter");
      row.ui.inline_rename!.error = "Name cannot contain /";
      flushSync();
      expect(row.field()).not.toBeNull();
      expect(row.target.querySelector("[role='alert']")?.textContent).toBe(
        "Name cannot contain /",
      );
      row.cleanup();
    });

    it("survives a re-render of the row with its draft intact", () => {
      const row = render_row(kind);
      row.begin();
      row.type("half-typed");
      row.ui.selected_folder_path = "elsewhere";
      flushSync();
      expect(row.field()?.value).toBe("half-typed");
      row.cleanup();
    });
  },
);

describe("git status letters", () => {
  it.each([
    ["modified", "M", "Modified"],
    ["untracked", "U", "Untracked"],
  ] as const)(
    "shows %s as %s with an accessible label",
    (status, letter, label) => {
      const row = render_row("note", { git_status: status });
      const badge = row.target.querySelector(`[aria-label='${label}']`);
      expect(badge?.textContent).toBe(letter);
      row.cleanup();
    },
  );

  it("shows no letter for a clean note", () => {
    const row = render_row("note");
    expect(row.target.querySelector(".TreeRow__git")).toBeNull();
    row.cleanup();
  });
});
