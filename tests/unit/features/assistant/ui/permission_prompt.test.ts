/**
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock(
  "$lib/components/ui/popover",
  async () => import("../../../helpers/ui_stubs/popover"),
);

import PermissionPrompt from "$lib/features/assistant/ui/permission_prompt.svelte";
import type { PermissionOptionSpec } from "$lib/features/assistant/types/agent_events";
import {
  flushSync,
  mount,
  unmount,
} from "../../../helpers/svelte_client_runtime";

const ALLOW_ONCE: PermissionOptionSpec = {
  option_id: "opt-allow-once",
  label: "Allow",
  kind: "allow_once",
};
const ALLOW_ALWAYS: PermissionOptionSpec = {
  option_id: "opt-allow-always",
  label: "Always allow Read",
  kind: "allow_always",
};
const REJECT_ONCE: PermissionOptionSpec = {
  option_id: "opt-reject-once",
  label: "Deny",
  kind: "reject_once",
};

type Choice = { option_id: string; kind: string } | { kind: "cancelled" };

function render_prompt(options: {
  options: PermissionOptionSpec[];
  on_respond?: (choice: Choice) => void;
  on_allow_everything?: () => void;
  host?: HTMLElement;
  is_plan?: boolean;
}) {
  const target = document.createElement("div");
  (options.host ?? document.body).appendChild(target);

  const app = mount(PermissionPrompt, {
    target,
    props: {
      options: options.options,
      is_plan: options.is_plan ?? false,
      on_respond: options.on_respond ?? vi.fn(),
      on_allow_everything: options.on_allow_everything ?? vi.fn(),
    },
  });

  flushSync();

  return {
    target,
    cleanup() {
      void unmount(app);
      target.remove();
      flushSync();
    },
  };
}

function buttons(target: HTMLElement): HTMLButtonElement[] {
  return [...target.querySelectorAll<HTMLButtonElement>("button")];
}

const SESSION_CONTROLS = [
  "permission-escalate-trigger",
  "permission-allow-everything",
];

function response_buttons(target: HTMLElement): HTMLButtonElement[] {
  return buttons(target).filter(
    (el) => !SESSION_CONTROLS.includes(el.getAttribute("data-testid") ?? ""),
  );
}

function by_testid(target: HTMLElement, testid: string): HTMLButtonElement {
  const element = target.querySelector<HTMLButtonElement>(
    `[data-testid="${testid}"]`,
  );
  if (!element) throw new Error(`no element for testid ${testid}`);
  return element;
}

function click(button: HTMLButtonElement): void {
  button.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  flushSync();
}

afterEach(() => {
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

describe("permission_prompt.svelte", () => {
  it("says that the agent keeps the permission when it has no one-time option", () => {
    const on_respond = vi.fn();
    const view = render_prompt({
      options: [REJECT_ONCE, { ...ALLOW_ALWAYS, label: "Allow" }],
      on_respond,
    });

    expect(
      view.target
        .querySelector('[data-testid="permission-standing-note"]')
        ?.textContent?.replace(/\s+/g, " ")
        .trim(),
    ).toBe(
      "This agent has no one-time option. It keeps this permission by its own rule.",
    );
    expect(
      view.target.querySelector('[data-testid="permission-escalate-option"]'),
    ).toBeNull();

    const primary = by_testid(view.target, "permission-primary");
    expect(primary.textContent?.trim()).toBe("Allow");
    click(primary);
    expect(on_respond).toHaveBeenCalledWith({
      option_id: "opt-allow-always",
      kind: "allow_always",
    });
    view.cleanup();
  });

  it("shows no note when the agent has a one-time option", () => {
    const view = render_prompt({
      options: [REJECT_ONCE, ALLOW_ONCE, ALLOW_ALWAYS],
    });

    expect(
      view.target.querySelector('[data-testid="permission-standing-note"]'),
    ).toBeNull();
    view.cleanup();
  });

  it("makes allow_once the primary action and reports its id and kind", () => {
    const on_respond = vi.fn();
    const view = render_prompt({
      options: [REJECT_ONCE, ALLOW_ONCE, ALLOW_ALWAYS],
      on_respond,
    });

    const primary = by_testid(view.target, "permission-primary");
    expect(primary.textContent?.trim()).toBe("Allow");
    click(primary);

    expect(on_respond).toHaveBeenCalledWith({
      option_id: "opt-allow-once",
      kind: "allow_once",
    });

    view.cleanup();
  });

  it("pins the refusal leftmost and keeps it visually quiet", () => {
    const view = render_prompt({
      options: [ALLOW_ONCE, ALLOW_ALWAYS, REJECT_ONCE],
    });

    const refuse = by_testid(view.target, "permission-refuse");
    expect(buttons(view.target)[0]).toBe(refuse);
    expect(refuse.className).toContain("text-muted-foreground");
    expect(refuse.className).toContain("hover:bg-accent");
    expect(refuse.className).not.toContain("bg-destructive");
    expect(
      view.target.querySelector(".PermissionPrompt")?.className,
    ).not.toContain("destructive");

    view.cleanup();
  });

  it("reports the refusal option when one is offered", () => {
    const on_respond = vi.fn();
    const view = render_prompt({
      options: [ALLOW_ONCE, REJECT_ONCE],
      on_respond,
    });

    click(by_testid(view.target, "permission-refuse"));

    expect(on_respond).toHaveBeenCalledWith({
      option_id: "opt-reject-once",
      kind: "reject_once",
    });

    view.cleanup();
  });

  it("falls back to reject_always when no reject_once is offered", () => {
    const on_respond = vi.fn();
    const view = render_prompt({
      options: [
        ALLOW_ONCE,
        {
          option_id: "opt-reject-always",
          label: "Never",
          kind: "reject_always",
        },
      ],
      on_respond,
    });

    const refuse = by_testid(view.target, "permission-refuse");
    expect(refuse.textContent?.trim()).toBe("Never");
    click(refuse);

    expect(on_respond).toHaveBeenCalledWith({
      option_id: "opt-reject-always",
      kind: "reject_always",
    });

    view.cleanup();
  });

  it("synthesizes a Deny that cancels when the agent offers no refusal", () => {
    const on_respond = vi.fn();
    const view = render_prompt({
      options: [ALLOW_ONCE, ALLOW_ALWAYS],
      on_respond,
    });

    const refuse = by_testid(view.target, "permission-refuse");
    expect(refuse.textContent?.trim()).toBe("Deny");
    expect(buttons(view.target)[0]).toBe(refuse);
    click(refuse);

    expect(on_respond).toHaveBeenCalledWith({ kind: "cancelled" });

    view.cleanup();
  });

  it("hides allow_always behind a cluster trigger rather than the primary row", () => {
    const on_respond = vi.fn();
    const view = render_prompt({
      options: [ALLOW_ONCE, ALLOW_ALWAYS, REJECT_ONCE],
      on_respond,
    });

    const trigger = by_testid(view.target, "permission-escalate-trigger");
    expect(trigger.getAttribute("aria-label")).toBe("More permission options");

    const escalate = by_testid(view.target, "permission-escalate-option");
    expect(escalate.textContent?.trim()).toBe("Always allow Read");
    click(escalate);

    expect(on_respond).toHaveBeenCalledWith({
      option_id: "opt-allow-always",
      kind: "allow_always",
    });

    view.cleanup();
  });

  it("prints the scope of allow_always in full, line breaks included", () => {
    const label = `Always allow this exact command (vault "Notes"): cat <<'EOF'\n${"x".repeat(400)}\nEOF`;
    const view = render_prompt({
      options: [ALLOW_ONCE, { ...ALLOW_ALWAYS, label }, REJECT_ONCE],
    });

    const escalate = by_testid(view.target, "permission-escalate-option");
    expect(escalate.textContent?.trim()).toBe(label);
    expect(escalate.className).toContain("whitespace-pre-wrap");
    expect(escalate.className).not.toContain("whitespace-nowrap");

    view.cleanup();
  });

  // "Allow everything" is the session-wide escape hatch and lives in the same
  // cluster, so the cluster survives an agent that offers no allow_always.
  it("keeps the escalation cluster when no allow_always is offered", () => {
    const view = render_prompt({ options: [ALLOW_ONCE, REJECT_ONCE] });

    expect(
      view.target.querySelector('[data-testid="permission-escalate-trigger"]'),
    ).not.toBeNull();
    expect(
      view.target.querySelector('[data-testid="permission-escalate-option"]'),
    ).toBeNull();
    expect(
      view.target.querySelector('[data-testid="permission-allow-everything"]'),
    ).not.toBeNull();

    view.cleanup();
  });

  // S5: the reactive entry point. It does not answer this request itself —
  // flipping session consent decides every prompt the session has parked.
  it("offers allow-everything without responding to this request", () => {
    const on_respond = vi.fn();
    const on_allow_everything = vi.fn();
    const view = render_prompt({
      options: [ALLOW_ONCE, ALLOW_ALWAYS, REJECT_ONCE],
      on_respond,
      on_allow_everything,
    });

    click(by_testid(view.target, "permission-allow-everything"));

    expect(on_allow_everything).toHaveBeenCalledTimes(1);
    expect(on_respond).not.toHaveBeenCalled();

    view.cleanup();
  });

  // One prompt, one answer: the request is gone after the first click either
  // way, so the two entry points must not both fire.
  it("disables the other controls once allow-everything is chosen", () => {
    const on_respond = vi.fn();
    const on_allow_everything = vi.fn();
    const view = render_prompt({
      options: [ALLOW_ONCE, REJECT_ONCE],
      on_respond,
      on_allow_everything,
    });

    click(by_testid(view.target, "permission-allow-everything"));
    click(by_testid(view.target, "permission-allow-everything"));
    click(by_testid(view.target, "permission-primary"));

    expect(on_allow_everything).toHaveBeenCalledTimes(1);
    expect(on_respond).not.toHaveBeenCalled();

    view.cleanup();
  });

  it("renders one button per kind when the agent sends synonym labels", () => {
    const view = render_prompt({
      options: [
        ALLOW_ONCE,
        { option_id: "opt-yes", label: "Yes", kind: "allow_once" },
        REJECT_ONCE,
        { option_id: "opt-no", label: "No", kind: "reject_once" },
      ],
    });

    // One button per kind, counting only the controls that answer this
    // request — the escalation cluster is session state, not an option.
    expect(response_buttons(view.target)).toHaveLength(2);
    expect(
      by_testid(view.target, "permission-primary").textContent?.trim(),
    ).toBe("Allow");
    expect(
      by_testid(view.target, "permission-refuse").textContent?.trim(),
    ).toBe("Deny");

    view.cleanup();
  });

  it("answers once and disables every button after the first click", () => {
    const on_respond = vi.fn();
    const view = render_prompt({
      options: [ALLOW_ONCE, ALLOW_ALWAYS, REJECT_ONCE],
      on_respond,
    });

    click(by_testid(view.target, "permission-primary"));
    click(by_testid(view.target, "permission-refuse"));

    expect(on_respond).toHaveBeenCalledTimes(1);
    expect(on_respond).toHaveBeenCalledWith({
      option_id: "opt-allow-once",
      kind: "allow_once",
    });
    for (const button of buttons(view.target))
      expect(button.disabled).toBe(true);

    view.cleanup();
  });

  it("leaves focus alone when it sits outside the assistant panel", () => {
    const outsider = document.createElement("input");
    document.body.appendChild(outsider);
    document.body.focus();
    expect(document.activeElement).toBe(document.body);

    const view = render_prompt({ options: [ALLOW_ONCE, REJECT_ONCE] });

    expect(document.activeElement).toBe(document.body);

    view.cleanup();
    outsider.remove();
  });

  it("leaves focus alone when it sits in the editor, not the panel", () => {
    const editor = document.createElement("input");
    editor.setAttribute("data-testid", "editor");
    document.body.appendChild(editor);
    editor.focus();

    const view = render_prompt({ options: [ALLOW_ONCE, REJECT_ONCE] });

    expect(document.activeElement).toBe(editor);

    view.cleanup();
    editor.remove();
  });

  it("moves focus to the primary action when the panel already held focus", () => {
    const panel = document.createElement("div");
    panel.setAttribute("data-assistant-panel-root", "");
    const composer = document.createElement("input");
    panel.appendChild(composer);
    document.body.appendChild(panel);
    composer.focus();

    const view = render_prompt({
      options: [ALLOW_ONCE, REJECT_ONCE],
      host: panel,
    });

    expect(document.activeElement).toBe(
      by_testid(view.target, "permission-primary"),
    );

    view.cleanup();
    panel.remove();
  });

  describe("for a plan", () => {
    // The options of claude-agent-acp for ExitPlanMode.
    const PLAN_OPTIONS: PermissionOptionSpec[] = [
      {
        option_id: "auto",
        label: 'Yes, and use "auto" mode',
        kind: "allow_always",
      },
      {
        option_id: "acceptEdits",
        label: "Yes, and auto-accept edits",
        kind: "allow_always",
      },
      {
        option_id: "default",
        label: "Yes, and manually approve edits",
        kind: "allow_once",
      },
      { option_id: "plan", label: "No, keep planning", kind: "reject_once" },
    ];

    function labels(target: HTMLElement): string[] {
      return buttons(target).map((el) => el.textContent?.trim() ?? "");
    }

    function click_label(target: HTMLElement, label: string): void {
      const button = buttons(target).find(
        (el) => el.textContent?.trim() === label,
      );
      if (!button) throw new Error(`no button "${label}"`);
      click(button);
    }

    it("shows each option of the agent as its own button", () => {
      const view = render_prompt({ options: PLAN_OPTIONS, is_plan: true });

      expect(labels(view.target)).toEqual([
        "No, keep planning",
        'Yes, and use "auto" mode',
        "Yes, and auto-accept edits",
        "Yes, and manually approve edits",
      ]);
      view.cleanup();
    });

    it("answers once, with the option that the user picks", () => {
      const on_respond = vi.fn();
      const view = render_prompt({
        options: PLAN_OPTIONS,
        is_plan: true,
        on_respond,
      });

      click_label(view.target, "Yes, and auto-accept edits");
      click_label(view.target, "Yes, and manually approve edits");

      expect(on_respond).toHaveBeenCalledTimes(1);
      expect(on_respond).toHaveBeenCalledWith({
        option_id: "acceptEdits",
        kind: "allow_always",
      });
      for (const button of buttons(view.target))
        expect(button.disabled).toBe(true);
      view.cleanup();
    });

    it("offers no allow-everything, which does not answer a plan", () => {
      const view = render_prompt({ options: PLAN_OPTIONS, is_plan: true });

      expect(
        view.target.querySelector(
          '[data-testid="permission-allow-everything"]',
        ),
      ).toBeNull();
      view.cleanup();
    });

    it("can refuse a plan for which the agent offers no refusal", () => {
      const on_respond = vi.fn();
      const view = render_prompt({
        options: PLAN_OPTIONS.slice(0, 2),
        is_plan: true,
        on_respond,
      });

      expect(labels(view.target)[0]).toBe("Deny");
      click_label(view.target, "Deny");

      expect(on_respond).toHaveBeenCalledWith({ kind: "cancelled" });
      view.cleanup();
    });
  });
});
