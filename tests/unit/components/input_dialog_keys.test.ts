/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { Component } from "svelte";
import { flushSync, mount, unmount } from "../helpers/svelte_client_runtime";

vi.mock(
  "$lib/components/ui/dialog/index.js",
  async () => import("../helpers/ui_stubs/dialog"),
);

import SaveNoteDialog from "$lib/features/note/ui/save_note_dialog.svelte";
import SaveCanvasDialog from "$lib/features/canvas/ui/save_canvas_dialog.svelte";
import RenameNoteDialog from "$lib/features/note/ui/rename_note_dialog.svelte";
import RenameFolderDialog from "$lib/features/folder/ui/rename_folder_dialog.svelte";
import CreateFolderDialog from "$lib/features/folder/ui/create_folder_dialog.svelte";
import ClipWebPageDialog from "$lib/features/clip/ui/clip_web_page_dialog.svelte";
import ImagePasteDialog from "$lib/features/note/ui/image_paste_dialog.svelte";
import CheckpointDialog from "$lib/features/git/ui/checkpoint_dialog.svelte";
import AddRemoteDialog from "$lib/features/git/ui/add_remote_dialog.svelte";

type DialogCase = {
  name: string;
  // oxlint-disable-next-line typescript/no-explicit-any -- nine prop shapes share one table
  component: Component<any>;
  valid: Record<string, unknown>;
  invalid: Record<string, unknown>;
  busy: Record<string, unknown>;
  field: string;
  has_folder_list: boolean;
};

const FOLDERS = ["docs", "docs/api", "notes"];

const CASES: DialogCase[] = [
  {
    name: "save note",
    component: SaveNoteDialog,
    valid: {
      new_path: "draft.md",
      folder_path: "",
      folder_paths: FOLDERS,
      is_saving: false,
      is_checking: false,
      show_overwrite_confirm: false,
      error: null,
    },
    invalid: { new_path: null },
    busy: { is_saving: true },
    field: 'input[placeholder="e.g., my-note"]',
    has_folder_list: true,
  },
  {
    name: "save canvas",
    component: SaveCanvasDialog,
    valid: { file_type: "excalidraw", folder_path: "", canvas_name: "diagram" },
    invalid: { canvas_name: "  " },
    busy: {},
    field: "input",
    has_folder_list: false,
  },
  {
    name: "rename note",
    component: RenameNoteDialog,
    valid: {
      note: { path: "old.md", title: "old" },
      new_name: "new",
      is_renaming: false,
      is_checking_conflict: false,
      error: null,
      show_overwrite_confirm: false,
    },
    invalid: { new_name: "a/b" },
    busy: { is_renaming: true },
    field: "input",
    has_folder_list: false,
  },
  {
    name: "rename folder",
    component: RenameFolderDialog,
    valid: {
      folder_path: "docs/old",
      new_name: "new",
      status: "confirming",
      error: null,
    },
    invalid: { new_name: ".." },
    busy: { status: "renaming" },
    field: "input",
    has_folder_list: false,
  },
  {
    name: "create folder",
    component: CreateFolderDialog,
    valid: {
      parent_path: "",
      folder_name: "inbox",
      is_creating: false,
      error: null,
    },
    invalid: { folder_name: "" },
    busy: { is_creating: true },
    field: "input",
    has_folder_list: false,
  },
  {
    name: "clip web page",
    component: ClipWebPageDialog,
    valid: {
      url: "https://example.com/a",
      name: "",
      folder_path: "",
      folder_paths: FOLDERS,
      formats: { markdown: true, html: false, epub: false },
      capture: false,
      is_clipping: false,
    },
    invalid: { url: "not a url" },
    busy: { is_clipping: true },
    field: 'input[placeholder="Page title (auto)"]',
    has_folder_list: true,
  },
  {
    name: "image paste",
    component: ImagePasteDialog,
    valid: {
      filename: "image.png",
      estimated_size_bytes: 10,
      target_folder: "",
      image_bytes: null,
      image_mime_type: null,
      is_saving: false,
      error: null,
    },
    invalid: { filename: " " },
    busy: { is_saving: true },
    field: "input",
    has_folder_list: false,
  },
  {
    name: "checkpoint",
    component: CheckpointDialog,
    valid: { description: "before refactor", is_loading: false },
    invalid: { description: " " },
    busy: { is_loading: true },
    field: "input",
    has_folder_list: false,
  },
  {
    name: "add remote",
    component: AddRemoteDialog,
    valid: { url: "git@example.com:a/b.git", is_loading: false, error: null },
    invalid: { url: "" },
    busy: { is_loading: true },
    field: "input",
    has_folder_list: false,
  },
];

function case_named(name: string): DialogCase {
  const found = CASES.find((test_case) => test_case.name === name);
  if (!found) throw new Error(`no dialog case named ${name}`);
  return found;
}

type Mounted = { app: ReturnType<typeof mount>; target: HTMLElement };
let mounted: Mounted[] = [];
let document_keys: KeyboardEvent[] = [];

function record_document_key(event: KeyboardEvent) {
  document_keys.push(event);
}

function callback_proxy(overrides: Record<string, unknown>) {
  const spies = new Map<string, ReturnType<typeof vi.fn>>();
  return new Proxy(overrides, {
    get(target, key: string) {
      if (key in target) return target[key];
      if (!key.startsWith("on_")) return undefined;
      if (!spies.has(key)) spies.set(key, vi.fn());
      return spies.get(key);
    },
    has: () => true,
  }) as unknown as Record<string, ReturnType<typeof vi.fn>>;
}

function render(test_case: DialogCase, patch: Record<string, unknown> = {}) {
  const props = callback_proxy({ open: true, ...test_case.valid, ...patch });
  const target = document.createElement("div");
  document.body.appendChild(target);
  const app = mount(test_case.component, { target, props });
  flushSync();
  mounted.push({ app, target });
  document_keys = [];
  document.addEventListener("keydown", record_document_key);
  return { props, target };
}

function field_of(target: HTMLElement, selector: string): HTMLInputElement {
  const field = target.querySelector<HTMLInputElement>(selector);
  if (!field) throw new Error(`no field matches ${selector}`);
  return field;
}

function folder_field(target: HTMLElement): HTMLInputElement {
  return field_of(target, ".FolderSuggest__input");
}

function press(element: HTMLElement, init: KeyboardEventInit) {
  const event = new KeyboardEvent("keydown", {
    bubbles: true,
    cancelable: true,
    ...init,
  });
  element.dispatchEvent(event);
  flushSync();
  return event;
}

function type_into(field: HTMLInputElement, text: string) {
  field.value = text;
  field.dispatchEvent(new Event("input", { bubbles: true }));
  flushSync();
}

function list_is_open(target: HTMLElement): boolean {
  return target.querySelector(".FolderSuggest__dropdown") !== null;
}

beforeAll(() => {
  Element.prototype.scrollIntoView = vi.fn();
});

afterEach(() => {
  document.removeEventListener("keydown", record_document_key);
  for (const { app, target } of mounted) {
    void unmount(app);
    target.remove();
  }
  mounted = [];
});

describe.each(CASES)("$name dialog keys", (test_case) => {
  it("Enter in the field runs the primary action once", () => {
    const { props, target } = render(test_case);
    const event = press(field_of(target, test_case.field), { key: "Enter" });
    expect(props.on_confirm).toHaveBeenCalledTimes(1);
    expect(event.defaultPrevented).toBe(true);
  });

  it.each([{ metaKey: true }, { ctrlKey: true }])(
    "Mod+Enter (%o) runs the primary action once",
    (modifier) => {
      const { props, target } = render(test_case);
      press(field_of(target, test_case.field), { key: "Enter", ...modifier });
      expect(props.on_confirm).toHaveBeenCalledTimes(1);
    },
  );

  it("Enter during IME composition does not submit", () => {
    const { props, target } = render(test_case);
    press(field_of(target, test_case.field), {
      key: "Enter",
      isComposing: true,
    });
    expect(props.on_confirm).not.toHaveBeenCalled();
  });

  it("Shift+Enter does not submit", () => {
    const { props, target } = render(test_case);
    press(field_of(target, test_case.field), { key: "Enter", shiftKey: true });
    expect(props.on_confirm).not.toHaveBeenCalled();
  });

  it("Enter does not submit an invalid value", () => {
    const { props, target } = render(test_case, test_case.invalid);
    press(field_of(target, test_case.field), { key: "Enter" });
    press(field_of(target, test_case.field), { key: "Enter", metaKey: true });
    expect(props.on_confirm).not.toHaveBeenCalled();
  });

  it.skipIf(Object.keys(test_case.busy).length === 0)(
    "Enter does not submit while busy",
    () => {
      const { props, target } = render(test_case, test_case.busy);
      press(field_of(target, test_case.field), { key: "Enter" });
      expect(props.on_confirm).not.toHaveBeenCalled();
    },
  );

  it("Tab and Shift+Tab are left to move focus", () => {
    const { props, target } = render(test_case);
    const field = field_of(target, test_case.field);
    const tab = press(field, { key: "Tab" });
    const shift_tab = press(field, { key: "Tab", shiftKey: true });
    expect(tab.defaultPrevented).toBe(false);
    expect(shift_tab.defaultPrevented).toBe(false);
    expect(props.on_confirm).not.toHaveBeenCalled();
  });

  it("Escape in the field reaches the dialog and does not submit", () => {
    const { props, target } = render(test_case);
    press(field_of(target, test_case.field), { key: "Escape" });
    expect(document_keys.map((e) => e.key)).toEqual(["Escape"]);
    expect(props.on_confirm).not.toHaveBeenCalled();
  });

  describe.skipIf(!test_case.has_folder_list)("location list", () => {
    function open_list_with_highlight(target: HTMLElement) {
      const field = folder_field(target);
      field.dispatchEvent(new FocusEvent("focus"));
      type_into(field, "doc");
      expect(list_is_open(target)).toBe(true);
      return field;
    }

    it("Escape closes only the open list", () => {
      const { target } = render(test_case);
      const field = open_list_with_highlight(target);
      press(field, { key: "Escape" });
      expect(list_is_open(target)).toBe(false);
      expect(document_keys).toEqual([]);
    });

    it("Escape with the list closed reaches the dialog", () => {
      const { target } = render(test_case);
      const field = open_list_with_highlight(target);
      press(field, { key: "Escape" });
      press(field, { key: "Escape" });
      expect(document_keys.map((e) => e.key)).toEqual(["Escape"]);
    });

    it("Enter accepts the highlighted folder, a second Enter submits", () => {
      const { props, target } = render(test_case);
      const field = open_list_with_highlight(target);
      press(field, { key: "Enter" });
      expect(props.on_update_folder).toHaveBeenLastCalledWith("docs");
      expect(props.on_confirm).not.toHaveBeenCalled();
      press(field, { key: "Enter" });
      expect(props.on_confirm).toHaveBeenCalledTimes(1);
    });

    it("Enter with nothing highlighted submits", () => {
      const { props, target } = render(test_case);
      const field = folder_field(target);
      field.dispatchEvent(new FocusEvent("focus"));
      flushSync();
      expect(list_is_open(target)).toBe(true);
      press(field, { key: "Enter" });
      expect(props.on_confirm).toHaveBeenCalledTimes(1);
    });

    it("Enter during composition neither accepts nor submits", () => {
      const { props, target } = render(test_case);
      const field = open_list_with_highlight(target);
      press(field, { key: "Enter", isComposing: true });
      expect(props.on_update_folder).not.toHaveBeenCalled();
      expect(props.on_confirm).not.toHaveBeenCalled();
    });

    it("Tab accepts the highlight only while the list is open", () => {
      const { props, target } = render(test_case);
      const field = open_list_with_highlight(target);
      const accepting = press(field, { key: "Tab" });
      expect(accepting.defaultPrevented).toBe(true);
      expect(props.on_update_folder).toHaveBeenLastCalledWith("docs");
      const moving = press(field, { key: "Tab" });
      expect(moving.defaultPrevented).toBe(false);
    });

    it("Shift+Tab never accepts a suggestion", () => {
      const { props, target } = render(test_case);
      const field = open_list_with_highlight(target);
      const event = press(field, { key: "Tab", shiftKey: true });
      expect(event.defaultPrevented).toBe(false);
      expect(props.on_update_folder).not.toHaveBeenCalled();
    });
  });
});

describe("save note dialog: name, then location, then save", () => {
  const save_note = case_named("save note");

  it("saves on Enter from the location field without touching the list", () => {
    const { props, target } = render(save_note);
    type_into(field_of(target, save_note.field), "meeting notes");
    const location = folder_field(target);
    location.dispatchEvent(new FocusEvent("focus"));
    flushSync();
    press(location, { key: "Enter" });
    expect(props.on_confirm).toHaveBeenCalledTimes(1);
    expect(props.on_update_folder).not.toHaveBeenCalled();
  });

  it("keeps a typed folder that matches no suggestion when Enter saves", () => {
    const { props, target } = render(save_note);
    const location = folder_field(target);
    location.dispatchEvent(new FocusEvent("focus"));
    type_into(location, "brand-new");
    press(location, { key: "Enter" });
    expect(props.on_update_folder).toHaveBeenLastCalledWith("brand-new");
    expect(props.on_confirm).toHaveBeenCalledTimes(1);
  });

  it("picks a folder with arrows and Enter, then saves with Enter", () => {
    const { props, target } = render(save_note);
    const location = folder_field(target);
    location.dispatchEvent(new FocusEvent("focus"));
    flushSync();
    press(location, { key: "ArrowDown" });
    press(location, { key: "ArrowDown" });
    press(location, { key: "Enter" });
    expect(props.on_update_folder).toHaveBeenLastCalledWith("docs");
    expect(props.on_confirm).not.toHaveBeenCalled();
    press(location, { key: "Enter" });
    expect(props.on_confirm).toHaveBeenCalledTimes(1);
  });

  it("Shift+Enter in the location field no longer jumps to the name field", () => {
    const { props, target } = render(save_note);
    const location = folder_field(target);
    location.focus();
    press(location, { key: "Enter", shiftKey: true });
    expect(document.activeElement).toBe(location);
    expect(props.on_confirm).not.toHaveBeenCalled();
  });
});

describe("rename dialogs with an unchanged name", () => {
  it.each([
    { test_case: case_named("rename note"), patch: { new_name: "old" } },
    { test_case: case_named("rename folder"), patch: { new_name: "old" } },
  ])(
    "$test_case.name: Enter closes without renaming",
    ({ test_case, patch }) => {
      const { props, target } = render(test_case, patch);
      press(field_of(target, test_case.field), { key: "Enter" });
      expect(props.on_cancel).toHaveBeenCalledTimes(1);
      expect(props.on_confirm).not.toHaveBeenCalled();
    },
  );
});

describe("overwrite confirmation inside an input dialog", () => {
  it.each([case_named("save note"), case_named("rename note")])(
    "$name: focuses Cancel and ignores submit keys",
    (test_case) => {
      const { props, target } = render(test_case, {
        show_overwrite_confirm: true,
      });
      const cancel = [...target.querySelectorAll("button")].find(
        (b) => b.textContent?.trim() === "Cancel",
      );
      if (!cancel) throw new Error("no Cancel button");
      expect(document.activeElement).toBe(cancel);
      press(cancel, { key: "Enter", metaKey: true });
      expect(props.on_confirm).not.toHaveBeenCalled();
      expect(props.on_confirm_overwrite).not.toHaveBeenCalled();
    },
  );
});
