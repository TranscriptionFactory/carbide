<script lang="ts">
  import { ChevronDown } from "@lucide/svelte";
  import { Button } from "$lib/components/ui/button";
  import * as Popover from "$lib/components/ui/popover";
  import type { PermissionOptionSpec } from "$lib/features/assistant/types/agent_events";
  import {
    select_permission_options,
    type PermissionResponse,
  } from "$lib/features/assistant/domain/permission_outcome";

  type Props = {
    options: PermissionOptionSpec[];
    on_respond: (choice: PermissionResponse) => void;
    // The same session state the composer switch writes. Turning it on from
    // here is what answers this request: the backend decides every prompt the
    // session has parked, so there is nothing left for this button to resolve.
    on_allow_everything?: (() => void) | undefined;
    // Shows the standing permissions. It does not answer the request.
    on_manage?: (() => void) | undefined;
    // A plan's options are different ways to go on, so each one is shown. Only
    // the user's own choice answers it, so the session-wide switch is not.
    is_plan?: boolean;
  };

  let {
    options,
    on_respond,
    on_allow_everything = undefined,
    on_manage = undefined,
    is_plan = false,
  }: Props = $props();

  const choices = $derived(select_permission_options(options));
  const primary = $derived(choices.primary);
  const escalation = $derived(choices.escalation);
  const refusal = $derived(choices.refusal);

  const plan_options = $derived(options.filter((option) => option !== refusal));

  const agent_keeps_permission = $derived(
    !is_plan && primary?.kind === "allow_always",
  );

  // One prompt, one answer: the parked request is gone after the first click,
  // so a second would resolve to nobody.
  let responded = $state(false);

  let primary_ref = $state<HTMLElement | null>(null);
  let focus_settled = false;

  // Focus is a loan, not a claim: only pull it to the primary action when the
  // panel already held it, so a prompt arriving mid-sentence never yanks the
  // caret out of the editor.
  $effect(() => {
    const button = primary_ref;
    if (focus_settled || button === null) return;
    focus_settled = true;
    const active = document.activeElement;
    if (!(active instanceof HTMLElement)) return;
    if (active.closest("[data-assistant-panel-root]") === null) return;
    button.focus();
  });

  function respond(choice: PermissionResponse): void {
    if (responded) return;
    responded = true;
    on_respond(choice);
  }

  function respond_with(option: PermissionOptionSpec): void {
    respond({ option_id: option.option_id, kind: option.kind });
  }

  function allow_everything(): void {
    if (responded || !on_allow_everything) return;
    responded = true;
    on_allow_everything();
  }
</script>

<div class="PermissionPrompt" data-testid="permission-prompt">
  <Button
    variant="ghost"
    size="sm"
    class="text-muted-foreground"
    disabled={responded}
    data-testid="permission-refuse"
    onclick={() => {
      if (refusal) respond_with(refusal);
      else respond({ kind: "cancelled" });
    }}
  >
    {refusal?.label ?? "Deny"}
  </Button>

  <div class="PermissionPrompt__grants">
    {#if is_plan}
      {#each plan_options as option, index (index)}
        <Button
          variant="outline"
          size="sm"
          disabled={responded}
          data-testid="permission-plan-option"
          onclick={() => respond_with(option)}
        >
          {option.label}
        </Button>
      {/each}
    {:else if primary}
      <Button
        bind:ref={primary_ref}
        variant="default"
        size="sm"
        disabled={responded}
        data-testid="permission-primary"
        onclick={() => respond_with(primary)}
      >
        {primary.label}
      </Button>
    {/if}

    <!-- "Allow everything" is the session-wide escape hatch, so the cluster
         must survive an agent that offers no escalation of its own. -->
    {#if !is_plan && (escalation || on_allow_everything)}
      <Popover.Root>
        <Popover.Trigger>
          {#snippet child({ props })}
            <Button
              {...props}
              variant="outline"
              size="icon-sm"
              disabled={responded}
              aria-label="More permission options"
              data-testid="permission-escalate-trigger"
            >
              <ChevronDown />
            </Button>
          {/snippet}
        </Popover.Trigger>
        <Popover.Content align="end" sideOffset={4} class="w-auto max-w-sm p-1">
          {#if escalation}
            <!-- The label is the whole scope of the grant, and a command can
                 run to many lines, so it wraps and scrolls, never truncates. -->
            <Button
              variant="ghost"
              size="sm"
              class="h-auto max-h-48 w-full items-start justify-start overflow-y-auto whitespace-pre-wrap break-words text-left"
              disabled={responded}
              data-testid="permission-escalate-option"
              onclick={() => respond_with(escalation)}
            >
              <span class="min-w-0 break-words">{escalation.label}</span>
            </Button>
          {/if}
          {#if on_allow_everything}
            <Button
              variant="ghost"
              size="sm"
              class="w-full justify-start"
              disabled={responded}
              data-testid="permission-allow-everything"
              onclick={allow_everything}
            >
              Allow everything for this session
            </Button>
          {/if}
          {#if on_manage}
            <Button
              variant="link"
              size="sm"
              class="w-full justify-start text-xs"
              data-testid="permission-manage"
              onclick={on_manage}
            >
              Manage standing permissions
            </Button>
          {/if}
        </Popover.Content>
      </Popover.Root>
    {/if}
  </div>

  {#if agent_keeps_permission}
    <p
      class="basis-full text-xs text-muted-foreground"
      data-testid="permission-standing-note"
    >
      This agent has no one-time option. It keeps this permission by its own
      rule.
    </p>
  {/if}
</div>

<style>
  .PermissionPrompt {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--space-2);
    font-size: var(--text-xs);
  }

  .PermissionPrompt__grants {
    display: flex;
    flex-wrap: wrap;
    justify-content: flex-end;
    align-items: center;
    gap: var(--space-1);
    margin-left: auto;
  }
</style>
