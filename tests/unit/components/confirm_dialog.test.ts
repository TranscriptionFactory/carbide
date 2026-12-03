/**
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { flushSync, mount, unmount } from "../helpers/svelte_client_runtime";
import ConfirmDialog, {
  type ConfirmAction,
} from "$lib/components/ui/confirm_dialog.svelte";

type Mounted = { app: ReturnType<typeof mount>; target: HTMLElement };
let mounted: Mounted[] = [];

async function render(options: {
  actions: ConfirmAction[];
  busy?: boolean;
  initial_focus?: "cancel" | "primary";
}) {
  const on_cancel = vi.fn();
  const target = document.createElement("div");
  document.body.appendChild(target);
  const app = mount(ConfirmDialog, {
    target,
    props: { open: true, title: "Confirm", on_cancel, ...options },
  });
  flushSync();
  await new Promise((resolve) => setTimeout(resolve, 20));
  flushSync();
  mounted.push({ app, target });
  return { on_cancel };
}

function button(label: string): HTMLButtonElement {
  const found = [...document.querySelectorAll("button")].find(
    (b) => b.textContent?.trim() === label,
  );
  if (!found) throw new Error(`no button labelled ${label}`);
  return found;
}

function press_escape() {
  document.activeElement?.dispatchEvent(
    new KeyboardEvent("keydown", {
      key: "Escape",
      bubbles: true,
      cancelable: true,
    }),
  );
  flushSync();
}

afterEach(() => {
  for (const { app, target } of mounted) {
    void unmount(app);
    target.remove();
  }
  mounted = [];
  document.body.innerHTML = "";
});

describe("ConfirmDialog", () => {
  const destructive: ConfirmAction[] = [
    { label: "Discard", on_select: vi.fn(), variant: "destructive" },
  ];
  const benign: ConfirmAction[] = [{ label: "Switch", on_select: vi.fn() }];

  it("is an alertdialog without a close button", async () => {
    await render({ actions: destructive });
    expect(document.querySelector('[role="alertdialog"]')).not.toBeNull();
    expect(
      [...document.querySelectorAll("button")].map((b) =>
        b.textContent?.trim(),
      ),
    ).toEqual(["Cancel", "Discard"]);
  });

  it("focuses Cancel when the primary action is destructive", async () => {
    await render({ actions: destructive });
    expect(document.activeElement).toBe(button("Cancel"));
  });

  it("focuses the primary action when it is not destructive", async () => {
    await render({ actions: benign });
    expect(document.activeElement).toBe(button("Switch"));
  });

  it("focuses the last action as primary when several are offered", async () => {
    await render({
      actions: [
        { label: "Don't Save", on_select: vi.fn(), variant: "destructive" },
        { label: "Save", on_select: vi.fn() },
      ],
    });
    expect(document.activeElement).toBe(button("Save"));
  });

  it("honours an explicit initial focus", async () => {
    await render({ actions: benign, initial_focus: "cancel" });
    expect(document.activeElement).toBe(button("Cancel"));
  });

  it("Escape cancels", async () => {
    const { on_cancel } = await render({ actions: destructive });
    press_escape();
    expect(on_cancel).toHaveBeenCalledTimes(1);
  });

  it("an outside click does not dismiss", async () => {
    const { on_cancel } = await render({ actions: destructive });
    for (const type of ["pointerdown", "pointerup", "click"]) {
      document.body.dispatchEvent(new MouseEvent(type, { bubbles: true }));
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(on_cancel).not.toHaveBeenCalled();
  });

  it("clicking an action runs only that action", async () => {
    const on_select = vi.fn();
    const { on_cancel } = await render({
      actions: [{ label: "Discard", on_select, variant: "destructive" }],
    });
    button("Discard").click();
    expect(on_select).toHaveBeenCalledTimes(1);
    expect(on_cancel).not.toHaveBeenCalled();
  });

  it("while busy, buttons are disabled and Escape does not cancel", async () => {
    const { on_cancel } = await render({
      actions: [
        {
          label: "Discard",
          on_select: vi.fn(),
          variant: "destructive",
          busy_label: "Discarding...",
        },
      ],
      busy: true,
    });
    expect(button("Cancel").disabled).toBe(true);
    expect(button("Discarding...").disabled).toBe(true);
    press_escape();
    expect(on_cancel).not.toHaveBeenCalled();
  });
});
