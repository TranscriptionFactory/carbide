<script lang="ts">
  import { submit_keydown } from "$lib/shared/utils/keyboard";
  import * as Dialog from "$lib/components/ui/dialog/index.js";
  import { Button } from "$lib/components/ui/button";
  import { Input } from "$lib/components/ui/input";
  import { tick } from "svelte";

  interface Props {
    file_type: "canvas" | "excalidraw";
    open: boolean;
    folder_path: string;
    canvas_name: string;
    on_name_change: (name: string) => void;
    on_confirm: () => void;
    on_cancel: () => void;
  }

  let {
    file_type,
    open,
    folder_path,
    canvas_name,
    on_name_change,
    on_confirm,
    on_cancel,
  }: Props = $props();

  let input_el = $state<HTMLInputElement | null>(null);

  const is_valid = $derived(canvas_name.trim().length > 0);

  $effect(() => {
    if (open && input_el) {
      const el = input_el;
      void tick().then(() => {
        el.focus();
      });
    }
  });
</script>

<Dialog.Root
  {open}
  onOpenChange={(value: boolean) => {
    if (!value) on_cancel();
  }}
>
  <Dialog.Content
    class="sm:max-w-md"
    onkeydown={submit_keydown(on_confirm, () => is_valid)}
  >
    <Dialog.Header>
      <Dialog.Title
        >New {file_type === "canvas" ? "Board" : "Drawing"}</Dialog.Title
      >
      <Dialog.Description>
        {file_type === "canvas"
          ? "Create a JSON Canvas board. Share it with an agent to add cards, or edit its JSON in Source mode."
          : "Sketch shapes and diagrams in an Excalidraw drawing."}
      </Dialog.Description>
    </Dialog.Header>

    <div class="space-y-4">
      <p class="text-sm wrap-anywhere text-muted-foreground">
        Location: {folder_path ? folder_path + "/" : "Vault root"}
      </p>
      <div class="flex items-center">
        <Input
          bind:ref={input_el}
          type="text"
          value={canvas_name}
          oninput={(e: Event & { currentTarget: HTMLInputElement }) => {
            on_name_change(e.currentTarget.value);
          }}
          placeholder="e.g., architecture-diagram"
          class="flex-1 rounded-r-none"
        />
        <span
          class="px-3 py-2 bg-muted text-muted-foreground border border-l-0 rounded-r-md text-sm"
        >
          .{file_type}
        </span>
      </div>
    </div>

    <Dialog.Footer>
      <Button variant="outline" onclick={on_cancel}>Cancel</Button>
      <Button variant="default" onclick={on_confirm} disabled={!is_valid}>
        Create
      </Button>
    </Dialog.Footer>
  </Dialog.Content>
</Dialog.Root>
