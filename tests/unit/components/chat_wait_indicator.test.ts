/** @vitest-environment jsdom */

import { mount, unmount } from "svelte";
import { afterEach, expect, it } from "vitest";
import ChatWaitIndicator from "$lib/features/assistant/ui/chat_wait_indicator.svelte";

let app: ReturnType<typeof mount> | null = null;

afterEach(() => {
  if (app) void unmount(app);
  app = null;
  document.body.innerHTML = "";
});

it.each([
  ["searching", "Searching your vault…"],
  ["waiting", "Waiting for the agent run in another chat to end…"],
  ["generating", "Waiting for Claude Code…"],
] as const)("names what a turn waits for: %s", (stage, text) => {
  app = mount(ChatWaitIndicator, {
    target: document.body,
    props: { stage, provider_name: "Claude Code" },
  });

  expect(document.body.textContent).toContain(text);
});
