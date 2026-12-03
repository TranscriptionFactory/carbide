<script lang="ts">
  import { onDestroy } from "svelte";
  import { use_app_context } from "$lib/app/context/app_context.svelte";
  import { ACTION_IDS } from "$lib/app";
  import {
    compute_active_heading_id,
    compute_pinned_headings,
    find_section_index,
  } from "$lib/features/outline/domain/outline_view";
  import StickyHeadings from "./sticky_headings.svelte";

  const MAX_PINNED_LEVELS = 3;

  const { stores, services, action_registry } = use_app_context();

  const headings = $derived(stores.outline.headings);
  const tracking = $derived(
    stores.outline.holds_headings_for(stores.editor.open_note?.meta.path),
  );
  const sticky_enabled = $derived(
    stores.ui.editor_settings.sticky_headings && tracking,
  );

  let anchor = $state<HTMLElement>();
  let container = $state.raw<HTMLElement | null>(null);
  let heading_tops = $state.raw<number[]>([]);
  let section_index = $state(-1);
  let band = $state.raw({ top: 0, left: 0, width: 0 });

  let scroll_raf: number | undefined;
  let measure_raf: number | undefined;

  const pinned = $derived(
    sticky_enabled
      ? compute_pinned_headings(headings, section_index, MAX_PINNED_LEVELS)
      : [],
  );

  function measure_band(scroller: HTMLElement) {
    const host = anchor?.parentElement;
    if (!host) return;
    const host_rect = host.getBoundingClientRect();
    const rect = scroller.getBoundingClientRect();
    const next = {
      top: rect.top - host_rect.top,
      left: rect.left - host_rect.left,
      width: scroller.clientWidth,
    };
    if (
      next.top !== band.top ||
      next.left !== band.left ||
      next.width !== band.width
    ) {
      band = next;
    }
  }

  function update_active_heading() {
    if (!tracking) return;
    if (!container) {
      stores.outline.set_active_heading(null);
      return;
    }
    const scroll_top = container.scrollTop;
    section_index = find_section_index(heading_tops, scroll_top);
    stores.outline.set_active_heading(
      compute_active_heading_id(
        headings,
        heading_tops,
        scroll_top,
        container.scrollHeight - container.clientHeight,
      ),
    );
  }

  function measure() {
    measure_raf = undefined;
    heading_tops =
      container && headings.length > 0
        ? services.editor.measure_heading_tops(headings)
        : [];
    if (container) measure_band(container);
    update_active_heading();
  }

  function queue_measure() {
    if (measure_raf) cancelAnimationFrame(measure_raf);
    measure_raf = requestAnimationFrame(measure);
  }

  function handle_scroll() {
    if (scroll_raf) return;
    scroll_raf = requestAnimationFrame(() => {
      scroll_raf = undefined;
      update_active_heading();
    });
  }

  $effect(() => {
    void headings;
    void stores.editor.editor_mode;
    void stores.editor.split_view;
    container = tracking ? services.editor.heading_scroll_container() : null;
  });

  $effect(() => {
    void headings;
    void container;
    queue_measure();
  });

  $effect(() => {
    const scroller = container;
    if (!scroller) return;
    scroller.addEventListener("scroll", handle_scroll, { passive: true });
    const resize_observer = new ResizeObserver(queue_measure);
    resize_observer.observe(scroller);
    const content = scroller.querySelector(".NoteEditor__content, .cm-content");
    if (content) resize_observer.observe(content);
    return () => {
      scroller.removeEventListener("scroll", handle_scroll);
      resize_observer.disconnect();
    };
  });

  onDestroy(() => {
    if (scroll_raf) cancelAnimationFrame(scroll_raf);
    if (measure_raf) cancelAnimationFrame(measure_raf);
  });

  function select_heading(heading_id: string) {
    void action_registry.execute(
      ACTION_IDS.outline_scroll_to_heading,
      heading_id,
    );
  }
</script>

<span class="HeadingTracker" bind:this={anchor} aria-hidden="true"></span>
<StickyHeadings {pinned} {band} on_select={select_heading} />

<style>
  .HeadingTracker {
    display: none;
  }
</style>
