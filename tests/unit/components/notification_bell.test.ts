/**
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { flushSync, mount, unmount } from "../helpers/svelte_client_runtime";
import NotificationBell from "$lib/features/notification/ui/notification_bell.svelte";
import { NotificationStore } from "$lib/features/notification";

type Mounted = { app: ReturnType<typeof mount>; target: HTMLElement };
let mounted: Mounted[] = [];

async function settle() {
  flushSync();
  await new Promise((resolve) => setTimeout(resolve, 20));
  flushSync();
}

async function render(store: NotificationStore) {
  const target = document.createElement("div");
  document.body.appendChild(target);
  const app = mount(NotificationBell, { target, props: { store } });
  mounted.push({ app, target });
  await settle();
}

function bell(): HTMLButtonElement {
  const found = document.querySelector<HTMLButtonElement>(
    'button[aria-label^="Notifications"]',
  );
  if (!found) throw new Error("no bell");
  return found;
}

function button(label: string): HTMLButtonElement {
  const found = [...document.querySelectorAll("button")].find(
    (b) =>
      b.textContent?.trim() === label || b.getAttribute("aria-label") === label,
  );
  if (!found) throw new Error(`no button ${label}`);
  return found;
}

function seed(store: NotificationStore) {
  store.record({ key: 1, kind: "info", title: "Older", loading: false });
  store.record({
    key: 2,
    kind: "info",
    title: "Deleted x",
    loading: false,
    action: { label: "Undo", run: vi.fn() },
  });
}

afterEach(async () => {
  for (const { app, target } of mounted) {
    await unmount(app);
    target.remove();
  }
  mounted = [];
  await new Promise((resolve) => setTimeout(resolve, 20));
});

describe("NotificationBell", () => {
  it("shows the unread count and hides it at zero", async () => {
    const store = new NotificationStore();
    await render(store);
    expect(bell().textContent?.trim()).toBe("");
    seed(store);
    await settle();
    expect(bell().textContent?.trim()).toBe("2");
    expect(bell().getAttribute("aria-label")).toBe("Notifications, 2 new");
  });

  it("opens the list newest first and marks all read", async () => {
    const store = new NotificationStore();
    seed(store);
    await render(store);
    bell().click();
    await settle();
    const rows = [...document.querySelectorAll("li[data-kind]")];
    expect(rows[0]?.textContent).toContain("Deleted x");
    expect(rows[1]?.textContent).toContain("Older");
    expect(store.unread_count).toBe(0);
  });

  it("runs an action from the center once, then hides its button", async () => {
    const store = new NotificationStore();
    const run = vi.fn();
    const used = () => {
      store.action_used(2);
    };
    store.record({
      key: 2,
      kind: "info",
      title: "Deleted x",
      loading: false,
      action: {
        label: "Undo",
        run: () => {
          run();
          used();
        },
      },
    });
    await render(store);
    bell().click();
    await settle();
    button("Undo").click();
    await settle();
    expect(run).toHaveBeenCalledTimes(1);
    expect(document.body.textContent).not.toContain("Undo");
  });

  it("dismisses a row, clears all and toggles do not disturb", async () => {
    const store = new NotificationStore();
    seed(store);
    await render(store);
    bell().click();
    await settle();
    document
      .querySelector<HTMLButtonElement>(
        'button[aria-label="Dismiss notification"]',
      )
      ?.click();
    await settle();
    expect(store.entries).toHaveLength(1);
    button("Do not disturb").click();
    await settle();
    expect(store.do_not_disturb).toBe(true);
    button("Clear all notifications").click();
    await settle();
    expect(store.entries).toHaveLength(0);
    expect(document.body.textContent).toContain("No notifications");
  });

  it("closes on Escape and returns focus to the bell", async () => {
    const store = new NotificationStore();
    seed(store);
    await render(store);
    bell().focus();
    bell().click();
    await settle();
    expect(store.center_open).toBe(true);
    document.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
    );
    await settle();
    expect(store.center_open).toBe(false);
    expect(document.activeElement).toBe(bell());
  });
});
