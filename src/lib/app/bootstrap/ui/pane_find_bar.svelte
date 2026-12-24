<script lang="ts">
  import { ACTION_IDS } from "$lib/app";
  import { use_app_context } from "$lib/app/context/app_context.svelte";
  import { FindInFileBar } from "$lib/features/search";
  import type { Pane } from "$lib/features/tab";

  let { pane }: { pane: Pane } = $props();

  const { stores, action_registry } = use_app_context();
</script>

<FindInFileBar
  open={stores.ui.find_in_file.open && stores.ui.find_in_file.pane === pane}
  query={stores.ui.find_in_file.query}
  match_count={stores.search.find_match_count}
  selected_match_index={stores.ui.find_in_file.selected_match_index}
  show_replace={stores.ui.find_in_file.show_replace}
  replace_text={stores.ui.find_in_file.replace_text}
  case_sensitive={stores.ui.find_in_file.case_sensitive}
  whole_word={stores.ui.find_in_file.whole_word}
  scope={stores.ui.find_in_file.scope}
  scope_available={stores.ui.find_in_file.scope_range !== null}
  on_query_change={(query: string) =>
    void action_registry.execute(ACTION_IDS.find_in_file_set_query, query)}
  on_next={() => void action_registry.execute(ACTION_IDS.find_in_file_next)}
  on_prev={() => void action_registry.execute(ACTION_IDS.find_in_file_prev)}
  on_close={() => void action_registry.execute(ACTION_IDS.find_in_file_close)}
  on_toggle_replace={() =>
    void action_registry.execute(ACTION_IDS.find_in_file_toggle_replace)}
  on_toggle_case={() =>
    void action_registry.execute(ACTION_IDS.find_in_file_toggle_case)}
  on_toggle_whole_word={() =>
    void action_registry.execute(ACTION_IDS.find_in_file_toggle_whole_word)}
  on_toggle_scope={() =>
    void action_registry.execute(ACTION_IDS.find_in_file_toggle_scope)}
  on_replace_text_change={(text: string) =>
    void action_registry.execute(
      ACTION_IDS.find_in_file_set_replace_text,
      text,
    )}
  on_replace_one={() =>
    void action_registry.execute(ACTION_IDS.find_in_file_replace_one)}
  on_replace_all={() =>
    void action_registry.execute(ACTION_IDS.find_in_file_replace_all)}
/>
