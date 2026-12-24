<script lang="ts">
  import * as Dialog from "$lib/components/ui/dialog/index.js";
  import * as Popover from "$lib/components/ui/popover/index.js";
  import ConfirmDialog from "$lib/components/ui/confirm_dialog.svelte";

  export const open = $state({
    first: false,
    second: false,
    question: false,
    popover: false,
  });

  let draft = $state("");
</script>

<ConfirmDialog
  open={open.question}
  title="question"
  actions={[{ label: "Yes", on_select: () => (open.question = false) }]}
  on_cancel={() => (open.question = false)}
/>

<Dialog.Root bind:open={open.first}>
  <Dialog.Content>
    <Dialog.Title>first</Dialog.Title>
    <input data-testid="first-field" bind:value={draft} />
    <Popover.Root bind:open={open.popover}>
      <Popover.Trigger>More</Popover.Trigger>
      <Popover.Content data-testid="popover">
        <button>In the popover</button>
      </Popover.Content>
    </Popover.Root>
  </Dialog.Content>
</Dialog.Root>

<Dialog.Root bind:open={open.second}>
  <Dialog.Content>
    <Dialog.Title>second</Dialog.Title>
    <input data-testid="second-field" />
  </Dialog.Content>
</Dialog.Root>
