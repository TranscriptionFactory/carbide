/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
vi.mock(
  "$lib/app/context/app_context.svelte",
  async () => import("../helpers/mock_app_context"),
);
import AppShellDialogs from "$lib/app/bootstrap/ui/app_shell_dialogs.svelte";
import type { ActionRegistrationInput } from "$lib/app/action_registry/action_registration_input";
import { ActionRegistry } from "$lib/app/action_registry/action_registry";
import { ACTION_IDS } from "$lib/app/action_registry/action_ids";
import { create_app_stores } from "$lib/app/bootstrap/create_app_stores";
import { register_folder_actions } from "$lib/features/folder";
import {
  register_file_actions,
  register_note_actions,
} from "$lib/features/note";
import { create_test_vault } from "../helpers/test_fixtures";
import { render_with_app_context } from "../helpers/render_with_app_context";
import { stub_match_media } from "../helpers/chat_panel_fixture";
import { flushSync } from "../helpers/svelte_client_runtime";

// Covers the animation frame of the bits-ui focus scope and its 24 ms scroll
// lock timer.
const SETTLE_MS = 60;

let cleanup = () => {};

beforeEach(() => {
  stub_match_media();
  // jsdom has no layout. bits-ui gives the focus only to elements with a box.
  vi.spyOn(Element.prototype, "getClientRects").mockReturnValue([
    new DOMRect(0, 0, 10, 10),
  ] as unknown as DOMRectList);
});
afterEach(async () => {
  cleanup();
  await settle();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

async function settle() {
  flushSync();
  await new Promise((resolve) => setTimeout(resolve, SETTLE_MS));
  flushSync();
}

async function render_dialogs() {
  const stores = create_app_stores();
  stores.vault.set_vault(create_test_vault());
  const registry = new ActionRegistry();
  const rename_file = vi.fn().mockRejectedValue(new Error("disk full"));
  const services = {
    note: { rename_file, reset_asset_write_operation: vi.fn() },
    folder: { reset_rename_operation: vi.fn() },
  };
  const input = {
    registry,
    stores,
    services,
  } as unknown as ActionRegistrationInput;
  register_note_actions(input);
  register_file_actions(input);
  register_folder_actions(input);
  const view = render_with_app_context(AppShellDialogs, {
    app_context: { stores, services, action_registry: registry } as never,
  });
  cleanup = () => {
    view.cleanup();
  };
  await settle();
  return { stores, registry, rename_file };
}

function focused_field(): HTMLInputElement {
  const field = document.activeElement;
  if (!(field instanceof HTMLInputElement)) {
    throw new Error("no text field has the focus");
  }
  return field;
}

function selected_text(field: HTMLInputElement): string {
  return field.value.slice(field.selectionStart ?? 0, field.selectionEnd ?? 0);
}

async function type(text: string) {
  for (const letter of text) {
    const field = focused_field();
    field.setRangeText(
      letter,
      field.selectionStart ?? 0,
      field.selectionEnd ?? 0,
      "end",
    );
    field.dispatchEvent(new Event("input", { bubbles: true }));
    await settle();
  }
}

async function click(label: string) {
  const button = [...document.querySelectorAll("button")].find(
    (el) => el.textContent.trim() === label,
  );
  if (!button) throw new Error(`no button labelled ${label}`);
  button.click();
  await settle();
}

describe("Rename File", () => {
  async function open_rename() {
    const view = await render_dialogs();
    await view.registry.execute(
      ACTION_IDS.file_request_rename,
      "src/drawing.excalidraw",
    );
    await settle();
    return view;
  }

  it("keeps each letter that the user types", async () => {
    const { stores } = await open_rename();
    expect(selected_text(focused_field())).toBe("drawing.excalidraw");
    await type("boa");
    expect(focused_field().value).toBe("boa");
    expect(stores.ui.file_dialog.new_name).toBe("boa");
  });

  it("keeps the cursor in the middle of the name", async () => {
    await open_rename();
    focused_field().setSelectionRange(7, 7);
    await type("-v2");
    expect(focused_field().value).toBe("drawing-v2.excalidraw");
  });

  it("selects the name again at the next opening", async () => {
    const { registry } = await open_rename();
    await type("boa");
    await click("Cancel");
    await registry.execute(ACTION_IDS.file_request_rename, "src/b.canvas");
    await settle();
    expect(selected_text(focused_field())).toBe("b.canvas");
  });

  it("takes letters again after a failed rename", async () => {
    const { rename_file } = await open_rename();
    await type("boa");
    await click("Rename");
    expect(rename_file).toHaveBeenCalledOnce();
    await click("Retry");
    expect(selected_text(focused_field())).toBe("boa");
    await type("xyz");
    expect(focused_field().value).toBe("xyz");
  });
});

describe("the other dialogs that select their name", () => {
  it("Rename Folder keeps each letter", async () => {
    const { stores, registry } = await render_dialogs();
    await registry.execute(ACTION_IDS.folder_request_rename, "docs/old");
    await settle();
    await type("abc");
    expect(focused_field().value).toBe("abc");
    expect(stores.ui.rename_folder_dialog.new_name).toBe("abc");
  });

  it("Paste Image keeps each letter", async () => {
    const { stores } = await render_dialogs();
    stores.ui.image_paste_dialog = {
      ...stores.ui.image_paste_dialog,
      open: true,
      filename: "image.png",
    };
    await settle();
    await type("abc");
    expect(focused_field().value).toBe("abc");
    expect(stores.ui.image_paste_dialog.filename).toBe("abc");
  });
});
