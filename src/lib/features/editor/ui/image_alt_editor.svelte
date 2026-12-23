<script lang="ts">
  import { onMount } from "svelte";
  import type { EditorView } from "prosemirror-view";
  import { X } from "@lucide/svelte/icons";
  import { contain_focus } from "$lib/components/ui/contain_focus";

  let {
    view,
    get_pos,
    current_alt,
    x,
    y,
    on_close,
  }: {
    view: EditorView;
    get_pos: () => number;
    current_alt: string;
    x: number;
    y: number;
    on_close: () => void;
  } = $props();

  let editor_el: HTMLElement | undefined;
  let input_el: HTMLInputElement | undefined;
  // svelte-ignore state_referenced_locally
  let value = $state(current_alt);

  onMount(() => {
    input_el?.focus();
    input_el?.select();
  });

  let is_finished = false;

  function finish(should_save: boolean) {
    if (is_finished) return;
    is_finished = true;
    if (should_save) save();
    on_close();
  }

  function save() {
    const pos = get_pos();
    const node = pos < 0 ? null : view.state.doc.nodeAt(pos);
    if (!node || value === current_alt) return;
    view.dispatch(
      view.state.tr.setNodeMarkup(pos, undefined, {
        ...node.attrs,
        alt: value,
      }),
    );
  }

  function save_on_focus_out(e: FocusEvent & { currentTarget: HTMLElement }) {
    const next = e.relatedTarget;
    if (next instanceof Node && e.currentTarget.contains(next)) return;
    finish(true);
  }

  // A press in the note closes the image menu before the focus moves, so the
  // text is saved in the capture phase.
  function save_on_press_outside(e: MouseEvent) {
    if (e.target instanceof Node && editor_el?.contains(e.target)) return;
    finish(true);
  }

  function save_on_enter(e: KeyboardEvent) {
    if (e.key !== "Enter") return;
    e.preventDefault();
    finish(true);
  }

  function discard_on_escape(e: KeyboardEvent) {
    if (e.key !== "Escape") return;
    e.preventDefault();
    finish(false);
  }
</script>

<svelte:window onmousedowncapture={save_on_press_outside} />

<!-- svelte-ignore a11y_click_events_have_key_events -->
<!-- svelte-ignore a11y_no_static_element_interactions -->
<div
  bind:this={editor_el}
  class="fixed rounded-md border bg-popover p-3 shadow-md"
  style="left: min({x}px, calc(100vw - 19rem)); top: min({y}px, calc(100vh - 7rem)); z-index: 70; width: 280px"
  role="dialog"
  aria-label="Edit alt text"
  tabindex="-1"
  data-testid="image-alt-editor"
  use:contain_focus={() => view.focus()}
  onclick={(e) => e.stopPropagation()}
  onmousedown={(e) => e.stopPropagation()}
  onkeydown={discard_on_escape}
  onfocusout={save_on_focus_out}
>
  <div class="mb-2 flex items-center justify-between">
    <span class="text-sm font-medium">Edit Alt Text</span>
    <button
      type="button"
      class="rounded-sm opacity-70 ring-offset-background transition-opacity hover:opacity-100 focus:outline-none focus:ring-2 focus:ring-ring focus:ring-offset-2"
      onmousedown={(e) => e.preventDefault()}
      onclick={() => finish(false)}
      aria-label="Close alt text editor"
      data-testid="image-alt-close"
    >
      <X class="h-4 w-4" />
    </button>
  </div>
  <input
    bind:this={input_el}
    bind:value
    class="flex h-9 w-full rounded-md border border-input bg-transparent px-3 py-1 text-sm shadow-sm transition-colors file:border-0 file:bg-transparent file:text-sm file:font-medium placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50"
    placeholder="Describe the image..."
    data-testid="image-alt-input"
    onkeydown={save_on_enter}
  />
</div>
