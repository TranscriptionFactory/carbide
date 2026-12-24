<script lang="ts">
  import { Switch } from "$lib/components/ui/switch";

  type Props = { enabled: boolean; on_change: (enabled: boolean) => void };

  let { enabled, on_change }: Props = $props();
</script>

<div class="flex flex-col gap-1 px-2 pt-2">
  <div class="flex items-center justify-end gap-2">
    <label
      for="assistant-follow-edits"
      class="text-xs font-medium text-muted-foreground"
    >
      Follow edits
    </label>
    <Switch
      id="assistant-follow-edits"
      checked={enabled}
      onCheckedChange={on_change}
      aria-describedby={enabled ? "assistant-follow-edits-hint" : undefined}
      data-testid="follow-edits-switch"
    />
  </div>
  {#if enabled}
    <p
      id="assistant-follow-edits-hint"
      class="text-xs text-muted-foreground"
      data-testid="follow-edits-hint"
    >
      Opens each note that the agent changes. In a vault with Git, the note goes
      back to its old text at the end of the turn, until you accept the change.
    </p>
  {/if}
</div>
