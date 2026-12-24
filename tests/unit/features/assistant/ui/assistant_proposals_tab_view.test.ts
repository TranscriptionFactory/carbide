/**
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock(
  "$lib/components/ui/switch/index.js",
  async () => import("../../../helpers/ui_stubs/switch"),
);

import AssistantProposalsTabView from "$lib/features/assistant/ui/assistant_proposals_tab_view.svelte";
import type { Proposal } from "$lib/features/assistant";
import {
  flushSync,
  mount,
  unmount,
} from "../../../helpers/svelte_client_runtime";
import {
  make_proposal,
  make_proposal_hunk,
  make_proposal_line,
  make_turn_proposal,
} from "../../../helpers/assistant_proposal_fixtures";
import { create_replaceable_props } from "../../../helpers/reactive_props.svelte";
import { make_session } from "../../../helpers/assistant_session_fixtures";

function render(options: {
  proposals: Proposal[];
  applied_history?: Proposal[];
  session_summaries?: ReturnType<typeof make_session>[];
  on_accept_proposal?: (id: string) => void;
  on_accept_all_pending?: (ids: string[]) => void;
  on_reject_proposal?: (id: string) => void;
  on_toggle_hunk?: (id: string, hunk_id: string, selected: boolean) => void;
  on_revert_turn?: (turn_id: string, confirmed: boolean) => void;
  on_revert_session?: (session_id: string, confirmed: boolean) => void;
}) {
  const target = document.createElement("div");
  document.body.appendChild(target);
  const reactive = create_replaceable_props({
    proposals: options.proposals,
    applied_history: options.applied_history ?? [],
    session_summaries: options.session_summaries ?? [],
    on_accept_proposal: options.on_accept_proposal ?? vi.fn(),
    on_accept_all_pending: options.on_accept_all_pending ?? vi.fn(),
    on_reject_proposal: options.on_reject_proposal ?? vi.fn(),
    on_toggle_hunk: options.on_toggle_hunk ?? vi.fn(),
    on_revert_turn: options.on_revert_turn ?? vi.fn(),
    on_revert_session: options.on_revert_session ?? vi.fn(),
  });
  const app = mount(AssistantProposalsTabView, {
    target,
    props: reactive.props,
  });
  flushSync();
  return {
    target,
    replace(patch: Partial<typeof reactive.props>) {
      reactive.replace(patch);
    },
    cleanup() {
      void unmount(app);
      target.remove();
      flushSync();
    },
  };
}

afterEach(() => {
  document.body.innerHTML = "";
});

describe("assistant_proposals_tab_view empty state", () => {
  it("renders the empty state when there are no pending proposals", () => {
    const view = render({ proposals: [] });

    const empty = view.target.querySelector('[data-testid="empty-message"]');
    expect(empty).not.toBeNull();
    expect(empty?.textContent).toContain("No pending proposals");
    expect(
      view.target.querySelector('[data-testid="assistant-proposal-card"]'),
    ).toBeNull();
    expect(
      view.target.querySelector(
        '[data-testid="assistant-proposals-accept-all-pending"]',
      ),
    ).toBeNull();

    view.cleanup();
  });
});

describe("assistant_proposals_tab_view provenance grouping", () => {
  it("groups proposals from the same session under one heading", () => {
    const proposals = [
      make_proposal({ origin: { session_id: "s1", run_id: null } }),
      make_proposal({ origin: { session_id: "s1", run_id: null } }),
    ];
    const view = render({
      proposals,
      session_summaries: [make_session({ id: "s1", title: "Ranking notes" })],
    });

    const groups = view.target.querySelectorAll(
      '[data-testid="assistant-proposal-group"]',
    );
    expect(groups).toHaveLength(1);
    expect(
      groups[0]?.querySelectorAll('[data-testid="assistant-proposal-card"]'),
    ).toHaveLength(2);
    expect(
      view.target.querySelector(
        '[data-testid="assistant-proposal-group-provenance"]',
      )?.textContent,
    ).toContain("Ranking notes");

    view.cleanup();
  });

  it("renders proposals from different sessions as separate groups", () => {
    const proposals = [
      make_proposal({ origin: { session_id: "s1", run_id: null } }),
      make_proposal({ origin: { session_id: "s2", run_id: null } }),
    ];
    const view = render({
      proposals,
      session_summaries: [
        make_session({ id: "s1", title: "First" }),
        make_session({ id: "s2", title: "Second" }),
      ],
    });

    expect(
      view.target.querySelectorAll('[data-testid="assistant-proposal-group"]'),
    ).toHaveLength(2);

    view.cleanup();
  });

  it("falls back to the raw session id when the session is unresolvable", () => {
    const view = render({
      proposals: [
        make_proposal({ origin: { session_id: "gone", run_id: null } }),
      ],
      session_summaries: [],
    });

    expect(
      view.target.querySelector(
        '[data-testid="assistant-proposal-group-provenance"]',
      )?.textContent,
    ).toContain("gone");

    view.cleanup();
  });

  it("groups a run_id: null proposal (non-kernel-run producer) by session_id alone", () => {
    const view = render({
      proposals: [
        make_proposal({ origin: { session_id: "s1", run_id: null } }),
      ],
      session_summaries: [make_session({ id: "s1", title: "Ambient" })],
    });

    expect(
      view.target.querySelectorAll('[data-testid="assistant-proposal-group"]'),
    ).toHaveLength(1);

    view.cleanup();
  });

  it("only shows pending proposals passed to it", () => {
    // The tab view trusts its `proposals` prop; pending-only filtering is the
    // routing site's job (stores.assistant_proposals.pending). This asserts
    // the view itself renders exactly what it is given, nothing filtered
    // again internally in a way that would mask a routing-site regression.
    const proposals = [make_proposal()];
    const view = render({ proposals });

    expect(
      view.target.querySelectorAll('[data-testid="assistant-proposal-card"]'),
    ).toHaveLength(1);

    view.cleanup();
  });
});

describe("assistant_proposals_tab_view day grouping", () => {
  const NOON = new Date(2026, 7, 3, 12, 0, 0).getTime();
  const DAY = 24 * 60 * 60 * 1000;

  function render_with_now(proposals: Proposal[]) {
    const target = document.createElement("div");
    document.body.appendChild(target);
    const app = mount(AssistantProposalsTabView, {
      target,
      props: {
        proposals,
        applied_history: [],
        session_summaries: [make_session({ id: "s1", title: "Ranking" })],
        on_accept_proposal: vi.fn(),
        on_accept_all_pending: vi.fn(),
        on_reject_proposal: vi.fn(),
        on_toggle_hunk: vi.fn(),
        on_revert_turn: vi.fn(),
        on_revert_session: vi.fn(),
        now: () => NOON,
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

  it("renders Today and Yesterday day headings over provenance groups", () => {
    const view = render_with_now([
      make_proposal({
        created_at: NOON - 1000,
        origin: { session_id: "s1", run_id: null },
      }),
      make_proposal({
        created_at: NOON - DAY,
        origin: { session_id: "s1", run_id: null },
      }),
    ]);

    const labels = [
      ...view.target.querySelectorAll(
        '[data-testid="assistant-proposal-day-label"]',
      ),
    ].map((el) => el.textContent?.trim());
    expect(labels).toEqual(["Today", "Yesterday"]);

    const day_groups = view.target.querySelectorAll(
      '[data-testid="assistant-proposal-day-group"]',
    );
    expect(day_groups).toHaveLength(2);
    // provenance stays INSIDE the day group
    expect(
      day_groups[0]?.querySelectorAll(
        '[data-testid="assistant-proposal-group-provenance"]',
      ),
    ).toHaveLength(1);
    expect(
      day_groups[0]?.querySelector(
        '[data-testid="assistant-proposal-group-provenance"]',
      )?.textContent,
    ).toContain("Ranking");

    view.cleanup();
  });

  it("orders newest day first even when the prop array arrives oldest-first", () => {
    const view = render_with_now([
      make_proposal({
        id: "old",
        created_at: NOON - DAY,
        origin: { session_id: "s1", run_id: null },
      }),
      make_proposal({
        id: "new",
        created_at: NOON - 1000,
        origin: { session_id: "s1", run_id: null },
      }),
    ]);

    const cards = [
      ...view.target.querySelectorAll(
        '[data-testid="assistant-proposal-card"]',
      ),
    ].map((el) => el.getAttribute("data-proposal-id"));
    expect(cards).toEqual(["new", "old"]);

    view.cleanup();
  });
});

describe("assistant_proposals_tab_view per-hunk toggles", () => {
  it("renders a toggle per hunk reflecting the fixture's default selection", () => {
    const view = render({ proposals: [make_proposal()] });

    view.target
      .querySelector('[data-testid="assistant-proposal-review-hunks"]')
      ?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    flushSync();

    const toggles = view.target.querySelectorAll<HTMLInputElement>(
      '[data-testid="assistant-proposal-diff"] input[type="checkbox"]',
    );
    expect(toggles).toHaveLength(1);
    expect(toggles[0]?.checked).toBe(true);

    view.cleanup();
  });

  it("renders all three line kinds for a hunk composed with an explicit context line", () => {
    const hunk = make_proposal_hunk({
      lines: [
        make_proposal_line({ kind: "context", content: "unchanged line" }),
        make_proposal_line({
          kind: "del",
          content: "old",
          new_line: null,
        }),
        make_proposal_line({ kind: "add", content: "new", old_line: null }),
      ],
    });
    const view = render({ proposals: [make_proposal({ hunks: [hunk] })] });

    (
      view.target.querySelector(
        '[data-testid="assistant-proposal-review-hunks"]',
      ) as HTMLButtonElement
    ).click();
    flushSync();

    const lines = view.target.querySelectorAll(
      '[data-testid="assistant-proposal-line"]',
    );
    expect(
      Array.from(lines).map((line) => line.getAttribute("data-kind")),
    ).toEqual(["context", "del", "add"]);

    view.cleanup();
  });

  it("dispatches on_toggle_hunk with the proposal id, hunk id, and new selected value — through the callback prop, not a direct store call", () => {
    // Toggling used to be local-only (no ACTION_ID existed to carry a hunk
    // selection back to the store). ACTION_IDS.assistant_set_proposal_hunk_selected
    // now exists, so the view must forward the toggle through its
    // on_toggle_hunk prop — the same callback-prop boundary already used for
    // accept/reject — rather than holding it in local state or reaching past
    // the action layer into the store.
    const hunk = make_proposal_hunk({ selected: true });
    const proposal = make_proposal({ hunks: [hunk] });
    const on_toggle_hunk = vi.fn();
    const view = render({ proposals: [proposal], on_toggle_hunk });

    (
      view.target.querySelector(
        '[data-testid="assistant-proposal-review-hunks"]',
      ) as HTMLButtonElement
    ).click();
    flushSync();

    const toggle = view.target.querySelector(
      '[data-testid="assistant-proposal-diff"] input[type="checkbox"]',
    ) as HTMLInputElement;
    toggle.click();
    flushSync();

    expect(on_toggle_hunk).toHaveBeenCalledWith(proposal.id, hunk.id, false);
    expect(on_toggle_hunk).toHaveBeenCalledTimes(1);

    view.cleanup();
  });

  it("reflects the hunk's own selected field on the toggle, since selection now lives in the store", () => {
    const selected_hunk = make_proposal_hunk({ selected: true });
    const deselected_hunk = make_proposal_hunk({ selected: false });
    const proposal = make_proposal({ hunks: [selected_hunk, deselected_hunk] });
    const view = render({ proposals: [proposal] });

    (
      view.target.querySelector(
        '[data-testid="assistant-proposal-review-hunks"]',
      ) as HTMLButtonElement
    ).click();
    flushSync();

    const toggles = view.target.querySelectorAll<HTMLInputElement>(
      '[data-testid="assistant-proposal-diff"] input[type="checkbox"]',
    );
    expect(toggles[0]?.checked).toBe(true);
    expect(toggles[1]?.checked).toBe(false);
    expect(
      view.target.querySelector('[data-testid="assistant-proposal-selected"]')
        ?.textContent,
    ).toContain("1 of 2 selected");

    view.cleanup();
  });

  it("starts with the diff collapsed", () => {
    const view = render({ proposals: [make_proposal()] });

    expect(
      view.target.querySelector('[data-testid="assistant-proposal-diff"]'),
    ).toBeNull();

    view.cleanup();
  });
});

describe("assistant_proposals_tab_view dispatch", () => {
  it("calls on_accept_proposal with the proposal id from the per-card button", () => {
    const proposal = make_proposal();
    const on_accept_proposal = vi.fn();
    const view = render({ proposals: [proposal], on_accept_proposal });

    (
      view.target.querySelector(
        '[data-testid="assistant-proposal-accept-all"]',
      ) as HTMLButtonElement
    ).click();

    expect(on_accept_proposal).toHaveBeenCalledWith(proposal.id);
    expect(on_accept_proposal).toHaveBeenCalledTimes(1);

    view.cleanup();
  });

  it("calls on_reject_proposal with the proposal id from the per-card button", () => {
    const proposal = make_proposal();
    const on_reject_proposal = vi.fn();
    const view = render({ proposals: [proposal], on_reject_proposal });

    (
      view.target.querySelector(
        '[data-testid="assistant-proposal-reject"]',
      ) as HTMLButtonElement
    ).click();

    expect(on_reject_proposal).toHaveBeenCalledWith(proposal.id);

    view.cleanup();
  });

  it("calls on_accept_all_pending with every pending proposal id from the header control", () => {
    const proposals = [make_proposal(), make_proposal(), make_proposal()];
    const on_accept_all_pending = vi.fn();
    const view = render({ proposals, on_accept_all_pending });

    (
      view.target.querySelector(
        '[data-testid="assistant-proposals-accept-all-pending"]',
      ) as HTMLButtonElement
    ).click();

    expect(on_accept_all_pending).toHaveBeenCalledWith(
      proposals.map((p) => p.id),
    );

    view.cleanup();
  });
});

describe("assistant_proposals_tab_view turn history", () => {
  const applied_history = [
    make_turn_proposal({ run_id: "run-1", created_at: 100, note_path: "a.md" }),
    make_turn_proposal({ run_id: "run-2", created_at: 200, note_path: "b.md" }),
    make_turn_proposal({ run_id: "run-3", created_at: 300, note_path: "c.md" }),
  ];

  function turn_rows(target: HTMLElement) {
    return [
      ...target.querySelectorAll<HTMLElement>(
        '[data-testid="assistant-turn-row"]',
      ),
    ];
  }

  function revert_button(row: HTMLElement | undefined) {
    if (!row) throw new Error("Expected a turn row");
    return row.querySelector<HTMLButtonElement>(
      '[data-testid="assistant-revert-turn"]',
    );
  }

  it("proposals tab shows the revert control on applied turns and a reverted state after", () => {
    const view = render({
      proposals: [],
      applied_history: [
        make_turn_proposal({
          run_id: "run-1",
          created_at: 100,
          note_path: "a.md",
          status: "reverted",
        }),
        ...applied_history.slice(1, 2),
      ],
      session_summaries: [make_session({ id: "session-1", title: "Ranking" })],
    });

    const rows = turn_rows(view.target);
    expect(rows.map((row) => row.dataset.turnStatus)).toEqual([
      "reverted",
      "applied",
    ]);
    expect(revert_button(rows[0])).toBeNull();
    expect(revert_button(rows[1])?.disabled).toBe(false);
    expect(
      view.target.querySelector(
        '[data-testid="assistant-turn-history-provenance"]',
      )?.textContent,
    ).toContain("Ranking");
    expect(
      view.target.querySelector('[data-testid="empty-message"]'),
    ).not.toBeNull();

    view.cleanup();
  });

  it("renders no history section when nothing was applied", () => {
    const view = render({ proposals: [make_proposal()] });

    expect(
      view.target.querySelector('[data-testid="assistant-turn-history"]'),
    ).toBeNull();

    view.cleanup();
  });

  it("disables the revert control with a reason when the turn's anchor is null", () => {
    const on_revert_turn = vi.fn();
    const view = render({
      proposals: [],
      applied_history: [
        make_turn_proposal({
          run_id: "run-1",
          created_at: 100,
          note_path: "a.md",
          anchor: null,
        }),
      ],
      on_revert_turn,
    });

    const button = revert_button(turn_rows(view.target)[0]);
    if (!button) throw new Error("Expected a revert button");
    expect(button.disabled).toBe(true);
    expect(
      view.target.querySelector('[data-testid="assistant-revert-turn-reason"]')
        ?.textContent,
    ).toContain("No checkpoint was recorded");
    button.click();
    expect(on_revert_turn).not.toHaveBeenCalled();

    view.cleanup();
  });

  it("dispatches an unconfirmed revert straight away for the newest applied turn", () => {
    const on_revert_turn = vi.fn();
    const view = render({ proposals: [], applied_history, on_revert_turn });

    revert_button(turn_rows(view.target)[2])?.click();
    flushSync();

    expect(on_revert_turn).toHaveBeenCalledWith("run-3", false);
    expect(
      view.target.querySelector('[data-testid="assistant-revert-confirm"]'),
    ).toBeNull();

    view.cleanup();
  });

  it("asks for confirmation naming the later turns before dispatching the revert", () => {
    const on_revert_turn = vi.fn();
    const view = render({ proposals: [], applied_history, on_revert_turn });

    revert_button(turn_rows(view.target)[1])?.click();
    flushSync();

    expect(on_revert_turn).not.toHaveBeenCalled();
    const confirm = view.target.querySelector(
      '[data-testid="assistant-revert-confirm"]',
    );
    expect(confirm?.textContent).toContain(
      "Reverting turn 2 also undoes turn 3",
    );
    expect(confirm?.textContent).toContain("any edits you made after applying");

    if (!confirm) throw new Error("Expected revert confirmation");
    (
      confirm.querySelector(
        '[data-testid="assistant-revert-confirm-accept"]',
      ) as HTMLButtonElement
    ).click();
    flushSync();

    expect(on_revert_turn).toHaveBeenCalledWith("run-2", true);
    expect(
      view.target.querySelector('[data-testid="assistant-revert-confirm"]'),
    ).toBeNull();

    view.cleanup();
  });

  function click(target: HTMLElement, test_id: string) {
    const button = target.querySelector<HTMLButtonElement>(
      `[data-testid="${test_id}"]`,
    );
    if (!button) throw new Error(`Expected button ${test_id}`);
    button.click();
    flushSync();
  }

  it.each(["turn", "session"])(
    "refreshes stale %s confirmation after accepting another pending turn",
    (kind) => {
      const later = make_turn_proposal({
        run_id: "run-3",
        created_at: 300,
        note_path: "c.md",
        status: "pending",
      });
      const on_revert_turn = vi.fn();
      const on_revert_session = vi.fn();
      const on_accept_proposal = vi.fn(() => {
        view.replace({
          proposals: [],
          applied_history: [
            ...applied_history.slice(0, 2),
            { ...later, status: "applied" },
          ],
        });
      });
      const view = render({
        proposals: [later],
        applied_history: applied_history.slice(0, 2),
        on_accept_proposal,
        on_revert_turn,
        on_revert_session,
      });
      click(view.target, `assistant-revert-${kind}`);
      expect(
        view.target.querySelector(
          '[data-testid="assistant-revert-confirm-accept"]',
        )?.textContent,
      ).toContain("Revert 2 turns");

      click(view.target, "assistant-proposal-accept-all");
      expect(on_accept_proposal).toHaveBeenCalledWith(later.id);
      click(view.target, "assistant-revert-confirm-accept");

      expect(on_revert_turn).not.toHaveBeenCalled();
      expect(on_revert_session).not.toHaveBeenCalled();
      expect(
        view.target.querySelector('[data-testid="assistant-revert-confirm"]')
          ?.textContent,
      ).toContain("turn 3");
      expect(
        view.target.querySelector('[data-testid="assistant-revert-confirm"]')
          ?.textContent,
      ).toContain("c.md");
      click(view.target, "assistant-revert-confirm-accept");
      if (kind === "turn")
        expect(on_revert_turn).toHaveBeenCalledExactlyOnceWith("run-1", true);
      else
        expect(on_revert_session).toHaveBeenCalledExactlyOnceWith(
          "session-1",
          true,
        );
      view.cleanup();
    },
  );

  it.each(["anchor", "proposal id", "note path"])(
    "requires renewed confirmation when the %s changes",
    (field) => {
      const on_revert_turn = vi.fn();
      const view = render({ proposals: [], applied_history, on_revert_turn });
      click(view.target, "assistant-revert-turn");
      const changed = applied_history.map((proposal, index) => {
        if (index !== 0) return proposal;
        if (field === "anchor")
          return {
            ...proposal,
            origin: { ...proposal.origin, anchor: "new-anchor" },
          };
        if (field === "proposal id")
          return { ...proposal, id: "replacement-proposal" };
        return {
          ...proposal,
          target: { kind: "note" as const, note_path: "renamed.md" },
        };
      });
      view.replace({ applied_history: changed });
      flushSync();

      click(view.target, "assistant-revert-confirm-accept");
      expect(on_revert_turn).not.toHaveBeenCalled();
      click(view.target, "assistant-revert-confirm-accept");
      expect(on_revert_turn).toHaveBeenCalledExactlyOnceWith("run-1", true);
      view.cleanup();
    },
  );

  it("refreshes a session confirmation when its target changes to a single remaining turn", () => {
    const on_revert_session = vi.fn();
    const view = render({
      proposals: [],
      applied_history: applied_history.slice(0, 2),
      on_revert_session,
    });
    click(view.target, "assistant-revert-session");
    view.replace({
      applied_history: applied_history
        .slice(0, 2)
        .map((proposal, index) =>
          index === 0 ? { ...proposal, status: "reverted" } : proposal,
        ),
    });
    flushSync();

    click(view.target, "assistant-revert-confirm-accept");
    expect(on_revert_session).not.toHaveBeenCalled();
    expect(
      view.target
        .querySelector('[data-testid="assistant-revert-confirm-accept"]')
        ?.textContent?.trim(),
    ).toBe("Revert 1 turn");
    click(view.target, "assistant-revert-confirm-accept");
    expect(on_revert_session).toHaveBeenCalledExactlyOnceWith(
      "session-1",
      true,
    );
    view.cleanup();
  });

  it("cancels confirmation without dispatch when the target no longer has a valid plan", () => {
    const on_revert_turn = vi.fn();
    const view = render({ proposals: [], applied_history, on_revert_turn });
    click(view.target, "assistant-revert-turn");
    view.replace({
      applied_history: applied_history.map((proposal) => ({
        ...proposal,
        status: "reverted",
      })),
    });
    flushSync();

    click(view.target, "assistant-revert-confirm-accept");
    expect(on_revert_turn).not.toHaveBeenCalled();
    expect(
      view.target.querySelector('[data-testid="assistant-revert-confirm"]'),
    ).toBeNull();
    view.cleanup();
  });

  it("declining the confirmation dispatches nothing", () => {
    const on_revert_turn = vi.fn();
    const view = render({ proposals: [], applied_history, on_revert_turn });

    revert_button(turn_rows(view.target)[0])?.click();
    flushSync();
    (
      view.target.querySelector(
        '[data-testid="assistant-revert-confirm-cancel"]',
      ) as HTMLButtonElement
    ).click();
    flushSync();

    expect(on_revert_turn).not.toHaveBeenCalled();
    expect(
      view.target.querySelector('[data-testid="assistant-revert-confirm"]'),
    ).toBeNull();

    view.cleanup();
  });

  it("shows a revert-session control only while a turn in the session is applied, confirming when it spans turns", () => {
    const on_revert_session = vi.fn();
    const view = render({ proposals: [], applied_history, on_revert_session });

    const button = view.target.querySelector<HTMLButtonElement>(
      '[data-testid="assistant-revert-session"]',
    );
    expect(button).not.toBeNull();
    button?.click();
    flushSync();

    expect(on_revert_session).not.toHaveBeenCalled();
    expect(
      view.target.querySelector('[data-testid="assistant-revert-confirm"]')
        ?.textContent,
    ).toContain("also undoes turn 2 and turn 3");
    (
      view.target.querySelector(
        '[data-testid="assistant-revert-confirm-accept"]',
      ) as HTMLButtonElement
    ).click();
    flushSync();
    expect(on_revert_session).toHaveBeenCalledWith("session-1", true);

    view.cleanup();

    const reverted = render({
      proposals: [],
      applied_history: applied_history.map((p) => ({
        ...p,
        status: "reverted" as const,
      })),
    });
    expect(
      reverted.target.querySelector('[data-testid="assistant-revert-session"]'),
    ).toBeNull();
    reverted.cleanup();
  });
});

describe("assistant_proposals_tab_view stale proposals", () => {
  const by_id = (target: HTMLElement, id: string) =>
    target.querySelector<HTMLElement>(`[data-testid="${id}"]`);

  it("shows why a stale card is out of date and lets the user retry or reject it", () => {
    const on_accept_proposal = vi.fn();
    const on_reject_proposal = vi.fn();
    const view = render({
      proposals: [
        make_proposal({ id: "p1", status: "stale", stale_reason: "missing" }),
      ],
      on_accept_proposal,
      on_reject_proposal,
    });

    expect(by_id(view.target, "assistant-proposal-stale")?.textContent).toBe(
      "Out of date",
    );
    expect(
      by_id(view.target, "assistant-proposal-stale-reason")?.textContent,
    ).toContain("missing or was moved");
    expect(
      by_id(view.target, "assistant-proposals-accept-all-pending"),
    ).toBeNull();

    const retry = by_id(view.target, "assistant-proposal-accept-all");
    expect(retry?.textContent).toContain("Try again");
    retry?.click();
    expect(on_accept_proposal).toHaveBeenCalledExactlyOnceWith("p1");

    by_id(view.target, "assistant-proposal-reject")?.click();
    expect(on_reject_proposal).toHaveBeenCalledExactlyOnceWith("p1");
    view.cleanup();
  });

  it("shows no stale mark on a pending card", () => {
    const view = render({ proposals: [make_proposal()] });

    expect(by_id(view.target, "assistant-proposal-stale")).toBeNull();
    expect(
      by_id(view.target, "assistant-proposal-accept-all")?.textContent,
    ).toContain("Accept all");
    view.cleanup();
  });
});

describe("assistant_proposals_tab_view accept labels", () => {
  const accept_button = (target: HTMLElement) =>
    target.querySelector<HTMLButtonElement>(
      '[data-testid="assistant-proposal-accept-all"]',
    );
  const accept_pending_button = (target: HTMLElement) =>
    target.querySelector<HTMLButtonElement>(
      '[data-testid="assistant-proposals-accept-all-pending"]',
    );
  const with_selection = (
    id: string,
    selection: boolean[],
    overrides: Partial<Proposal> = {},
  ) =>
    make_proposal({
      id,
      hunks: selection.map((selected) => make_proposal_hunk({ selected })),
      ...overrides,
    });

  it("names the number of hunks that the card button accepts", () => {
    const view = render({
      proposals: [with_selection("p1", [true, true, true])],
    });
    expect(accept_button(view.target)?.textContent.trim()).toBe("Accept all");

    view.replace({ proposals: [with_selection("p1", [true, false, true])] });
    flushSync();

    expect(accept_button(view.target)?.textContent.trim()).toBe(
      "Accept 2 of 3",
    );
    expect(accept_button(view.target)?.disabled).toBe(false);
    view.cleanup();
  });

  it.each([
    ["pending", {}],
    ["stale", { status: "stale", stale_reason: "changed" }],
  ] as const)(
    "does not accept a %s card with no selected hunk",
    (_status, overrides) => {
      const on_accept_proposal = vi.fn();
      const view = render({
        proposals: [with_selection("p1", [false, false], overrides)],
        on_accept_proposal,
      });

      accept_button(view.target)?.click();

      expect(accept_button(view.target)?.disabled).toBe(true);
      expect(on_accept_proposal).not.toHaveBeenCalled();
      view.cleanup();
    },
  );

  it("keeps Try again on a stale card with a part of the hunks", () => {
    const view = render({
      proposals: [
        with_selection("p1", [true, false], {
          status: "stale",
          stale_reason: "changed",
        }),
      ],
    });

    expect(accept_button(view.target)?.textContent.trim()).toBe("Try again");
    view.cleanup();
  });

  it("accepts only the pending proposals that have a selected hunk", () => {
    const on_accept_all_pending = vi.fn();
    const view = render({
      proposals: [
        with_selection("part", [true, false]),
        with_selection("none", [false]),
        with_selection("full", [true, true]),
      ],
      on_accept_all_pending,
    });

    expect(accept_pending_button(view.target)?.textContent.trim()).toBe(
      "Accept 3 of 5 pending hunks",
    );
    accept_pending_button(view.target)?.click();

    expect(on_accept_all_pending).toHaveBeenCalledExactlyOnceWith([
      "part",
      "full",
    ]);
    view.cleanup();
  });

  it("disables the header button when no pending hunk is selected", () => {
    const on_accept_all_pending = vi.fn();
    const view = render({
      proposals: [with_selection("none", [false])],
      on_accept_all_pending,
    });

    accept_pending_button(view.target)?.click();

    expect(accept_pending_button(view.target)?.disabled).toBe(true);
    expect(on_accept_all_pending).not.toHaveBeenCalled();
    view.cleanup();
  });
});
