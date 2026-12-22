<script lang="ts">
  import type { BaseNoteRow, BaseSort } from "../ports";
  import { local_date_key } from "$lib/shared/utils/local_date";
  import ArrowUp from "@lucide/svelte/icons/arrow-up";
  import ArrowDown from "@lucide/svelte/icons/arrow-down";

  let {
    rows,
    on_note_click,
    active_sort = null,
    on_sort_toggle,
  }: {
    rows: BaseNoteRow[];
    on_note_click: (path: string) => void;
    active_sort?: BaseSort | null;
    on_sort_toggle?: (property: string) => void;
  } = $props();

  const all_keys = $derived.by(() => {
    const keys = new Set<string>();
    for (const row of rows) {
      for (const key of Object.keys(row.properties)) {
        keys.add(key);
      }
    }
    return Array.from(keys).sort();
  });

  const has_tasks = $derived(rows.some((r) => (r.stats?.task_count ?? 0) > 0));

  const sortable_class = $derived(
    on_sort_toggle ? "cursor-pointer hover:text-foreground select-none" : "",
  );

  function is_overdue(date: string | null): boolean {
    if (!date) return false;
    return date < local_date_key(new Date());
  }

  function sort_indicator(column: string) {
    if (active_sort?.property !== column) return null;
    return active_sort.descending ? "desc" : "asc";
  }
</script>

<div class="overflow-x-auto">
  <table class="w-full text-left text-xs border-collapse">
    <thead>
      <tr class="border-b border-border bg-muted/50">
        <th
          class="px-4 py-2 font-semibold text-muted-foreground uppercase tracking-wider {sortable_class}"
          onclick={() => on_sort_toggle?.("title")}
        >
          <span class="inline-flex items-center gap-1">
            Note
            {#if sort_indicator("title") === "asc"}<ArrowUp
                size={10}
              />{:else if sort_indicator("title") === "desc"}<ArrowDown
                size={10}
              />{/if}
          </span>
        </th>
        {#each all_keys as key}
          <th
            class="px-4 py-2 font-semibold text-muted-foreground uppercase tracking-wider {sortable_class}"
            onclick={() => on_sort_toggle?.(key)}
          >
            <span class="inline-flex items-center gap-1">
              {key}
              {#if sort_indicator(key) === "asc"}<ArrowUp
                  size={10}
                />{:else if sort_indicator(key) === "desc"}<ArrowDown
                  size={10}
                />{/if}
            </span>
          </th>
        {/each}
        <th
          class="px-4 py-2 font-semibold text-muted-foreground uppercase tracking-wider"
          >Tags</th
        >
        {#if has_tasks}
          <th
            class="px-4 py-2 font-semibold text-muted-foreground uppercase tracking-wider {sortable_class}"
            onclick={() => on_sort_toggle?.("task_count")}
          >
            <span class="inline-flex items-center gap-1">
              Tasks
              {#if sort_indicator("task_count") === "asc"}<ArrowUp
                  size={10}
                />{:else if sort_indicator("task_count") === "desc"}<ArrowDown
                  size={10}
                />{/if}
            </span>
          </th>
        {/if}
      </tr>
    </thead>
    <tbody>
      {#each rows as row}
        <tr
          class="border-b border-border hover:bg-muted/50 cursor-pointer"
          onclick={() => on_note_click(row.note.path)}
        >
          <td class="px-4 py-2 font-medium text-foreground">
            {row.note.title || row.note.name}
          </td>
          {#each all_keys as key}
            <td class="px-4 py-2 text-muted-foreground">
              {row.properties[key]?.value ?? ""}
            </td>
          {/each}
          <td class="px-4 py-2">
            <div class="flex flex-wrap gap-1">
              {#each row.tags as tag}
                <span class="px-1 py-0.5 rounded bg-muted text-[10px]">
                  #{tag}
                </span>
              {/each}
            </div>
          </td>
          {#if has_tasks}
            <td class="px-4 py-2 text-muted-foreground">
              {#if row.stats.task_count > 0}
                <span class="inline-flex items-center gap-1.5">
                  <span class="text-xs font-medium"
                    >{row.stats.tasks_done}/{row.stats.task_count}</span
                  >
                  {#if row.stats.next_due_date}
                    <span
                      class="text-[10px] {is_overdue(row.stats.next_due_date)
                        ? 'text-destructive'
                        : 'text-muted-foreground'}"
                    >
                      {row.stats.next_due_date}
                    </span>
                  {/if}
                </span>
              {/if}
            </td>
          {/if}
        </tr>
      {/each}
    </tbody>
  </table>
</div>
