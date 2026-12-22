<script lang="ts">
  import * as Popover from "$lib/components/ui/popover";
  import AssistantRunsPopover from "./assistant_runs_popover.svelte";
  import {
    is_live_run,
    type RunId,
    type RunRecord,
  } from "$lib/features/assistant/types/run";

  interface Props {
    runs: RunRecord[];
    on_stop: (id: RunId) => void;
    now?: (() => number) | undefined;
    pending_proposal_count?: number;
    on_open_proposals?: (() => void) | undefined;
    on_open_session?: ((session_id: string) => void) | undefined;
    on_clear?: (() => void) | undefined;
  }

  let {
    runs,
    on_stop,
    now,
    pending_proposal_count = 0,
    on_open_proposals = undefined,
    on_open_session = undefined,
    on_clear = undefined,
  }: Props = $props();

  const active_runs = $derived(runs.filter((run) => is_live_run(run.status)));
  const active_count = $derived(active_runs.length);
  const newest_active = $derived(
    active_runs.reduce<RunRecord | null>(
      (newest, run) =>
        newest !== null && newest.started_at >= run.started_at ? newest : run,
      null,
    ),
  );
  const errors = $derived(runs.filter((run) => run.status === "error"));
  const is_waiting = $derived(
    active_runs.some((run) => run.status === "awaiting_permission"),
  );
  // A run that waits needs the user now. A failed one stays in the list.
  const has_errors = $derived(errors.length > 0 && !is_waiting);
  const first_error_message = $derived(
    has_errors ? (errors[0]?.error?.message ?? null) : null,
  );

  const label = $derived.by(() => {
    if (is_waiting) return "Waiting for approval";
    if (has_errors)
      return `${errors.length} error${errors.length > 1 ? "s" : ""}`;
    if (active_count === 0) return "Ready";
    const count_label = `${active_count} run${active_count > 1 ? "s" : ""}`;
    const provider_id = newest_active?.provider_id;
    return provider_id ? `${provider_id} · ${count_label}` : count_label;
  });

  const description = $derived(
    first_error_message
      ? `Assistant: ${label} — ${first_error_message}`
      : `Assistant: ${label}`,
  );
</script>

<Popover.Root>
  <Popover.Trigger>
    {#snippet child({ props })}
      <button
        {...props}
        type="button"
        class="AssistantPresence"
        class:AssistantPresence--error={has_errors}
        class:AssistantPresence--active={active_count > 0}
        data-testid="status-assistant-presence"
        title={description}
        aria-label={description}
      >
        <span class="AssistantPresence__label">{label}</span>
        <span
          class="AssistantPresence__dot"
          class:AssistantPresence__dot--streaming={active_count > 0 &&
            !has_errors}
          class:AssistantPresence__dot--error={has_errors}
        ></span>
      </button>
    {/snippet}
  </Popover.Trigger>
  <Popover.Content align="end" sideOffset={8}>
    <AssistantRunsPopover
      {runs}
      {on_stop}
      {now}
      {pending_proposal_count}
      {on_open_proposals}
      {on_open_session}
      {on_clear}
    />
  </Popover.Content>
</Popover.Root>

<style>
  .AssistantPresence {
    display: inline-flex;
    align-items: center;
    gap: var(--space-1);
    padding: 0 var(--space-1);
    border-radius: var(--radius-sm);
    font-size: var(--text-xs);
    font-feature-settings: "tnum" 1;
    white-space: nowrap;
    /* The status bar is already a recessive surface; muting again on top of it
       left the idle label unreadable. Inherit its foreground and dim only
       slightly, so "Ready" reads without competing with live runs. */
    color: inherit;
    opacity: 0.9;
    transition:
      opacity var(--duration-fast) var(--ease-default),
      color var(--duration-fast) var(--ease-default);
  }

  .AssistantPresence:hover {
    opacity: 1;
    color: var(--foreground);
  }

  .AssistantPresence:focus-visible {
    opacity: 1;
    outline: 2px solid var(--focus-ring);
    outline-offset: 1px;
  }

  .AssistantPresence--active {
    opacity: 1;
  }

  .AssistantPresence--error {
    color: var(--destructive);
    opacity: 0.85;
  }

  .AssistantPresence--error:hover {
    color: var(--destructive);
    opacity: 1;
  }

  .AssistantPresence__dot {
    width: var(--space-1-5);
    height: var(--space-1-5);
    border-radius: 50%;
    flex-shrink: 0;
    background-color: color-mix(in oklch, currentColor 45%, transparent);
    transition: background-color var(--duration-normal) var(--ease-default);
  }

  .AssistantPresence__dot--streaming {
    background-color: var(--accent-agent);
    animation: AssistantPresence__pulse 1.4s var(--ease-default) infinite;
  }

  .AssistantPresence__dot--error {
    background-color: var(--destructive);
  }

  @keyframes AssistantPresence__pulse {
    0%,
    100% {
      opacity: 1;
    }
    50% {
      opacity: 0.35;
    }
  }
</style>
