/** @vitest-environment jsdom */

import { flushSync } from "svelte";
import { afterEach, describe, expect, it, vi } from "vitest";
import { OpStore } from "$lib/app";
import { create_op_toast_reactor } from "$lib/reactors/op_toast.reactor.svelte";

const { toast_error } = vi.hoisted(() => ({ toast_error: vi.fn() }));
vi.mock("$lib/shared/ui/toast", () => ({
  toast: { error: toast_error, success: vi.fn() },
}));

const REFUSED =
  "Code action completed with 1 error(s): /vault/work leads to /home/work, which is not in the vault.";

describe("toast of a server edit", () => {
  let stop = () => {};
  afterEach(() => {
    stop();
    toast_error.mockClear();
  });

  it("shows the cause of each refused edit, also when the same edit fails again", () => {
    const op_store = new OpStore();
    stop = create_op_toast_reactor(op_store);
    flushSync();
    expect(toast_error).not.toHaveBeenCalled();

    op_store.fail("workspace_edit", REFUSED);
    flushSync();
    expect(toast_error.mock.calls).toEqual([[REFUSED]]);

    op_store.succeed("clipboard.write");
    flushSync();
    expect(toast_error).toHaveBeenCalledTimes(1);

    op_store.fail("workspace_edit", REFUSED);
    flushSync();
    expect(toast_error.mock.calls).toEqual([[REFUSED], [REFUSED]]);
  });
});
