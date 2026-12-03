import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const sonner = vi.hoisted(() => {
  const fn = (name: string) => vi.fn((..._args: unknown[]) => `${name}-id`);
  const base = Object.assign(fn("default"), {
    info: fn("info"),
    success: fn("success"),
    warning: fn("warning"),
    error: fn("error"),
    loading: fn("loading"),
    message: fn("message"),
    dismiss: vi.fn(),
  });
  return base;
});

vi.mock("svelte-sonner", () => ({ toast: sonner }));

import { toast } from "$lib/shared/ui/toast";
import { toast_error } from "$lib/shared/ui/error_toast";
import { set_toast_sink } from "$lib/shared/ui/toast_sink";
import { NotificationStore } from "$lib/features/notification";

let store: NotificationStore;
let clock = 1_000;

beforeEach(() => {
  clock = 1_000;
  store = new NotificationStore(() => clock);
  set_toast_sink(store);
  vi.clearAllMocks();
});

afterEach(() => {
  set_toast_sink(null);
});

function click_event() {
  return { type: "click" } as MouseEvent;
}

describe("recording helper toasts", () => {
  it.each(["success", "info", "warning", "error"] as const)(
    "records a %s toast with kind, title and description",
    (kind) => {
      toast[kind]("Saved", { description: "to disk" });
      expect(store.entries).toHaveLength(1);
      expect(store.entries[0]).toMatchObject({
        kind,
        title: "Saved",
        description: "to disk",
        time: 1_000,
        action: null,
      });
      expect(sonner[kind]).toHaveBeenCalledTimes(1);
    },
  );

  it("records the plain toast() call as info", () => {
    toast("Deleted note");
    expect(store.entries[0]).toMatchObject({
      kind: "info",
      title: "Deleted note",
    });
  });

  it("records the action label and keeps the toast's own id", () => {
    toast("Deleted x", {
      id: "t1",
      action: { label: "Undo", onClick: vi.fn() },
    });
    expect(store.entries[0]?.key).toBe("t1");
    expect(store.entries[0]?.action?.label).toBe("Undo");
    expect(sonner).toHaveBeenCalledWith(
      "Deleted x",
      expect.objectContaining({ id: "t1" }),
    );
  });

  it("records Copy details toasts from toast_error", () => {
    toast_error("Couldn't push", new Error("boom"));
    expect(store.entries[0]).toMatchObject({
      kind: "error",
      title: "Couldn't push",
    });
    expect(store.entries[0]?.action?.label).toBe("Copy details");
  });

  it("passes calls through untouched when no sink is registered", () => {
    set_toast_sink(null);
    toast.success("Hi");
    expect(sonner.success).toHaveBeenCalledWith("Hi");
  });
});

describe("action runs at most once", () => {
  it("runs from the center and removes the action from the center and toast", () => {
    const on_click = vi.fn();
    toast("Deleted x", { action: { label: "Undo", onClick: on_click } });
    const run = store.entries[0]?.action?.run;
    run?.(click_event());
    expect(on_click).toHaveBeenCalledTimes(1);
    expect(store.entries[0]?.action).toBeNull();
    expect(sonner.dismiss).toHaveBeenCalledWith(store.entries[0]?.key);
  });

  it("does not run again from the center after the toast's own button ran it", () => {
    const on_click = vi.fn();
    toast("Deleted x", { action: { label: "Undo", onClick: on_click } });
    const shown = sonner.mock.calls[0]?.[1] as {
      action: { onClick: (e: MouseEvent) => void };
    };
    const on_screen = shown.action.onClick;
    const center_run = store.entries[0]?.action?.run;
    on_screen(click_event());
    center_run?.(click_event());
    expect(on_click).toHaveBeenCalledTimes(1);
    expect(store.entries[0]?.action).toBeNull();
  });
});

describe("loading toasts", () => {
  it("is one row that updates in place", () => {
    const id = toast.loading("Checking for updates...");
    clock = 2_000;
    toast.success("Up to date", { id });
    expect(store.entries).toHaveLength(1);
    expect(store.entries[0]).toMatchObject({
      kind: "success",
      title: "Up to date",
      loading: false,
      time: 2_000,
    });
  });

  it("disappears when dismissed while still loading", () => {
    const id = toast.loading("Working");
    toast.dismiss(id);
    expect(store.entries).toHaveLength(0);
  });

  it("keeps a settled row when its id is dismissed", () => {
    const id = toast.loading("Working");
    toast.success("Done", { id });
    toast.dismiss(id);
    expect(store.entries).toHaveLength(1);
  });
});

describe("do not disturb", () => {
  it("records but does not show non-error toasts", () => {
    store.set_do_not_disturb(true);
    toast.success("Saved");
    toast.warning("Careful");
    toast("Plain");
    expect(store.entries).toHaveLength(3);
    expect(sonner.success).not.toHaveBeenCalled();
    expect(sonner.warning).not.toHaveBeenCalled();
    expect(sonner).not.toHaveBeenCalled();
  });

  it("still shows errors on screen", () => {
    store.set_do_not_disturb(true);
    toast.error("Broke");
    expect(sonner.error).toHaveBeenCalledTimes(1);
    expect(store.entries).toHaveLength(1);
  });

  it("shows toasts again once turned off", () => {
    store.set_do_not_disturb(true);
    store.set_do_not_disturb(false);
    toast.success("Saved");
    expect(sonner.success).toHaveBeenCalledTimes(1);
  });
});
