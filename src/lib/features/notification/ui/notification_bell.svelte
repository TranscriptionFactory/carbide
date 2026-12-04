<script lang="ts">
  import { Bell, BellOff, Trash2, X } from "@lucide/svelte";
  import * as Popover from "$lib/components/ui/popover";
  import type { NotificationStore } from "../state/notification_store.svelte";
  import { format_relative_time } from "$lib/shared/utils/relative_time";

  type Props = { store: NotificationStore };

  let { store }: Props = $props();

  const CLOCK_TICK_MS = 30_000;
  let now = $state(Date.now());

  const unread = $derived(store.unread_count);
  const label = $derived(
    unread > 0 ? `Notifications, ${unread} new` : "Notifications",
  );

  $effect(() => {
    if (!store.center_open) return;
    now = Date.now();
    const timer = setInterval(() => (now = Date.now()), CLOCK_TICK_MS);
    return () => clearInterval(timer);
  });
</script>

<Popover.Root
  open={store.center_open}
  onOpenChange={(open) => store.set_center_open(open)}
>
  <Popover.Trigger
    class="text-muted-foreground hover:bg-muted hover:text-foreground data-[state=open]:bg-muted data-[state=open]:text-foreground flex h-6 items-center gap-1 px-1.5"
    aria-label={label}
  >
    <Bell class="size-3.5" aria-hidden="true" />
    {#if unread > 0}
      <span class="text-[10px] font-semibold tabular-nums">{unread}</span>
    {/if}
  </Popover.Trigger>
  <Popover.Content
    align="end"
    side="top"
    trapFocus={false}
    class="w-[350px] p-0"
    aria-label="Notifications"
  >
    <div class="flex h-9 items-center gap-0.5 pr-1.5 pl-3.5">
      <span
        class="text-muted-foreground flex-1 text-[11px] font-semibold tracking-wider uppercase"
        >Notifications</span
      >
      <button
        type="button"
        class="text-muted-foreground hover:bg-muted hover:text-foreground aria-pressed:bg-muted aria-pressed:text-foreground flex size-6 items-center justify-center rounded-sm"
        aria-label="Do not disturb"
        aria-pressed={store.do_not_disturb}
        onclick={() => store.set_do_not_disturb(!store.do_not_disturb)}
      >
        {#if store.do_not_disturb}
          <BellOff class="size-3.5" aria-hidden="true" />
        {:else}
          <Bell class="size-3.5" aria-hidden="true" />
        {/if}
      </button>
      <button
        type="button"
        class="text-muted-foreground hover:bg-muted hover:text-foreground flex size-6 items-center justify-center rounded-sm"
        aria-label="Clear all notifications"
        onclick={() => store.clear()}
      >
        <Trash2 class="size-3.5" aria-hidden="true" />
      </button>
    </div>
    <ul class="max-h-80 overflow-y-auto">
      {#each store.entries as entry (entry.key)}
        <li
          class="border-border flex flex-col gap-2 border-t px-3.5 py-3 text-[13px]"
          data-kind={entry.kind}
        >
          <div class="flex items-start gap-2">
            <div class="min-w-0 flex-1">
              <div class="break-words">{entry.title}</div>
              {#if entry.description}
                <div class="text-muted-foreground mt-0.5 break-words text-xs">
                  {entry.description}
                </div>
              {/if}
            </div>
            <span class="text-muted-foreground shrink-0 text-xs">
              {format_relative_time(entry.time, now)}
            </span>
            <button
              type="button"
              class="text-muted-foreground hover:bg-muted hover:text-foreground flex size-5 shrink-0 items-center justify-center rounded-sm"
              aria-label="Dismiss notification"
              onclick={() => store.dismiss(entry.key)}
            >
              <X class="size-3" aria-hidden="true" />
            </button>
          </div>
          {#if entry.action}
            <div class="flex gap-2">
              <button
                type="button"
                class="border-border hover:bg-muted h-6 rounded-md border px-2.5 text-xs font-medium"
                onclick={(event) => entry.action?.run(event)}
              >
                {entry.action.label}
              </button>
            </div>
          {/if}
        </li>
      {:else}
        <li
          class="text-muted-foreground border-border border-t px-3.5 py-6 text-center text-xs"
        >
          No notifications
        </li>
      {/each}
    </ul>
  </Popover.Content>
</Popover.Root>
