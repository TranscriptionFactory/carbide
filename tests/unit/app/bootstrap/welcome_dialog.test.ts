/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { flushSync, mount, unmount } from "../../helpers/svelte_client_runtime";
import WelcomeDialog from "$lib/app/bootstrap/ui/welcome_dialog.svelte";

type Mounted = { app: ReturnType<typeof mount>; target: HTMLElement };
let mounted: Mounted[] = [];

async function render(state: { has_vault: boolean; ai_configured: boolean }) {
  const target = document.createElement("div");
  document.body.appendChild(target);
  const noop = () => {};
  const app = mount(WelcomeDialog, {
    target,
    props: {
      open: true,
      hotkeys_config: { bindings: [] },
      on_close: noop,
      on_choose_vault: noop,
      on_open_help: noop,
      on_open_settings: noop,
      on_open_omnibar: noop,
      on_open_docs: noop,
      on_open_dashboard: noop,
      ...state,
    },
  });
  flushSync();
  await new Promise((resolve) => setTimeout(resolve, 20));
  flushSync();
  mounted.push({ app, target });
}

function ai_step_kicker(): string {
  const heading = [...document.querySelectorAll("h3")].find(
    (h3) => h3.textContent === "Wire up AI & graph",
  );
  const kicker = heading?.parentElement?.querySelector(
    ".WelcomeDialog__card-kicker",
  );
  return kicker?.textContent?.trim() ?? "";
}

beforeEach(() => {
  window.matchMedia = ((query: string) => ({
    matches: false,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  })) as unknown as typeof window.matchMedia;
});

// The dialog restores the body style on a 24 ms timer after it unmounts.
// Waiting it out keeps that timer from firing on a torn-down document.
afterEach(async () => {
  for (const { app, target } of mounted) {
    void unmount(app);
    target.remove();
  }
  mounted = [];
  await new Promise((resolve) => setTimeout(resolve, 30));
});

describe("WelcomeDialog AI step", () => {
  it.each([
    [{ has_vault: false, ai_configured: true }, "Step 3"],
    [{ has_vault: true, ai_configured: false }, "Step 3"],
    [{ has_vault: true, ai_configured: true }, "Done"],
  ])("with %j reads %s", async (state, kicker) => {
    await render(state);

    expect(ai_step_kicker()).toBe(kicker);
  });
});
