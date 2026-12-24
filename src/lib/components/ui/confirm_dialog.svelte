<script lang="ts" module>
  import type { ButtonVariant } from "$lib/components/ui/button";

  export type ConfirmAction = {
    label: string;
    on_select: () => void;
    variant?: ButtonVariant;
    busy_label?: string;
  };
</script>

<script lang="ts">
  import { AlertDialog } from "bits-ui";
  import type { Snippet } from "svelte";
  import * as Dialog from "$lib/components/ui/dialog/index.js";
  import {
    focus_dialog_below,
    set_dialog_open,
  } from "$lib/components/ui/dialog/dialog_layer";
  import { Button } from "$lib/components/ui/button";

  type Props = {
    open: boolean;
    title: string;
    actions: ConfirmAction[];
    on_cancel: () => void;
    description?: Snippet;
    children?: Snippet;
    busy?: boolean;
    initial_focus?: "cancel" | "primary";
    class?: string;
  };

  let {
    open,
    title,
    actions,
    on_cancel,
    description,
    children,
    busy = false,
    initial_focus,
    class: class_name = "max-w-md",
  }: Props = $props();

  set_dialog_open(() => open);

  let content_el = $state<HTMLElement | null>(null);

  const primary = $derived(actions.at(-1));
  const focus_target = $derived(
    initial_focus ??
      (primary?.variant === "destructive" ? "cancel" : "primary"),
  );

  function focus_initial_button(event: Event) {
    event.preventDefault();
    content_el
      ?.querySelector<HTMLElement>(`[data-confirm-button="${focus_target}"]`)
      ?.focus();
  }
</script>

<AlertDialog.Root
  {open}
  onOpenChange={(value: boolean) => {
    if (!value && !busy) on_cancel();
  }}
>
  <Dialog.Portal>
    <Dialog.Overlay />
    <AlertDialog.Content
      bind:ref={content_el}
      data-slot="dialog-content"
      class="bg-background data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 data-[state=closed]:zoom-out-95 data-[state=open]:zoom-in-95 fixed top-[50%] left-[50%] z-50 grid w-full max-w-[calc(100%-2rem)] translate-x-[-50%] translate-y-[-50%] gap-4 rounded-lg border p-6 shadow-lg duration-200 {class_name}"
      onOpenAutoFocus={focus_initial_button}
      onCloseAutoFocus={() => focus_dialog_below(content_el)}
    >
      <Dialog.Header>
        <Dialog.Title>{title}</Dialog.Title>
        {#if description}
          <Dialog.Description>{@render description()}</Dialog.Description>
        {/if}
      </Dialog.Header>
      {@render children?.()}
      <Dialog.Footer>
        <Button
          variant="outline"
          data-confirm-button="cancel"
          onclick={on_cancel}
          disabled={busy}
        >
          Cancel
        </Button>
        {#each actions as action (action.label)}
          <Button
            variant={action.variant ?? "default"}
            data-confirm-button={action === primary ? "primary" : "secondary"}
            onclick={action.on_select}
            disabled={busy}
          >
            {busy && action.busy_label ? action.busy_label : action.label}
          </Button>
        {/each}
      </Dialog.Footer>
    </AlertDialog.Content>
  </Dialog.Portal>
</AlertDialog.Root>
