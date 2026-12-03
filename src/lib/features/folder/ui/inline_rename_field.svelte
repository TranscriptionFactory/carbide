<script lang="ts">
  import { onMount } from "svelte";

  type Props = {
    draft: string;
    original: string;
    error: string | null;
    on_input: (draft: string) => void;
    on_commit: () => Promise<void> | void;
    on_cancel: () => void;
  };

  let { draft, original, error, on_input, on_commit, on_cancel }: Props =
    $props();

  let input_el: HTMLInputElement | undefined;
  let settled = false;
  let committing = false;

  onMount(() => {
    input_el?.focus();
    if (draft === original) {
      input_el?.select();
    }
    return () => {
      settled = true;
    };
  });

  function is_unchanged() {
    const trimmed = draft.trim();
    return trimmed.length === 0 || trimmed === original;
  }

  async function commit() {
    if (committing || settled) return;
    if (is_unchanged()) {
      cancel();
      return;
    }
    committing = true;
    try {
      await on_commit();
    } finally {
      committing = false;
    }
  }

  function cancel() {
    if (settled) return;
    settled = true;
    on_cancel();
  }

  function handle_keydown(event: KeyboardEvent) {
    event.stopPropagation();
    if (event.key === "Enter") {
      event.preventDefault();
      void commit();
    } else if (event.key === "Escape") {
      event.preventDefault();
      cancel();
    }
  }
</script>

<input
  bind:this={input_el}
  class="min-w-0 flex-1 rounded-sm border bg-background px-1 text-foreground outline-none focus-visible:border-ring {error
    ? 'border-destructive'
    : 'border-input'}"
  type="text"
  value={draft}
  aria-label="Name"
  aria-invalid={error !== null}
  spellcheck="false"
  autocomplete="off"
  oninput={(event) => on_input(event.currentTarget.value)}
  onkeydown={handle_keydown}
  onclick={(event) => event.stopPropagation()}
  onblur={() => void commit()}
/>
{#if error}
  <span
    role="alert"
    class="absolute top-full left-2 z-10 rounded-sm border bg-popover px-2 py-0.5 text-xs text-destructive shadow-md"
    >{error}</span
  >
{/if}
