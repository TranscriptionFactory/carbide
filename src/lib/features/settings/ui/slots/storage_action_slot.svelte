<script lang="ts">
  import { Button } from "$lib/components/ui/button";
  import RefreshCwIcon from "@lucide/svelte/icons/refresh-cw";
  import SettingsRow from "$lib/features/settings/ui/rows/settings_row.svelte";
  import type { StorageStats } from "$lib/features/settings/ports";
  import type { SettingEntry } from "$lib/features/settings/domain/settings_schema";
  import { format_bytes } from "$lib/shared/utils/format_bytes";

  type StorageActionId =
    | "disk_usage"
    | "orphaned_databases"
    | "rebuild_search_index"
    | "rebuild_embeddings"
    | "embedding_model_cache"
    | "asset_cache";

  type Props = {
    setting: SettingEntry;
    action: StorageActionId;
    storage_stats: StorageStats | null;
    storage_loading: boolean;
    is_reindexing: boolean;
    is_rebuilding_embeddings: boolean;
    on_refresh_storage_stats: () => void;
    on_cleanup_orphaned_dbs: () => void;
    on_clear_embedding_cache: () => void;
    on_purge_asset_caches: () => void;
    on_reindex_vault: () => void;
    on_rebuild_embeddings: () => void;
  };

  let {
    setting,
    action,
    storage_stats,
    storage_loading,
    is_reindexing,
    is_rebuilding_embeddings,
    on_refresh_storage_stats,
    on_cleanup_orphaned_dbs,
    on_clear_embedding_cache,
    on_purge_asset_caches,
    on_reindex_vault,
    on_rebuild_embeddings,
  }: Props = $props();

  function count_noun(count: number): string {
    return count === 1 ? "database" : "databases";
  }

  const live_description = $derived.by(() => {
    if (action === "disk_usage") {
      if (storage_loading) return "Loading...";
      if (!storage_stats) return "Click refresh to load storage stats";
      const db_count = storage_stats.vault_dbs.length;
      return `Search indexes: ${format_bytes(storage_stats.total_db_bytes)} (${String(db_count)} ${count_noun(db_count)}) · Embedding models: ${format_bytes(storage_stats.embedding_cache_bytes)}`;
    }
    if (action === "orphaned_databases") {
      if (!storage_stats || storage_stats.orphaned_count === 0)
        return "No orphaned databases found";
      const orphaned = storage_stats.orphaned_count;
      return `${String(orphaned)} orphaned ${count_noun(orphaned)} (${format_bytes(storage_stats.orphaned_bytes)}) from removed vaults`;
    }
    if (action === "embedding_model_cache" && storage_stats) {
      return `${format_bytes(storage_stats.embedding_cache_bytes)} used by downloaded models`;
    }
    return setting.description;
  });
</script>

<SettingsRow label={setting.label}>
  {#snippet description()}{live_description}{/snippet}

  {#if action === "disk_usage"}
    <Button
      variant="outline"
      size="sm"
      disabled={storage_loading}
      onclick={on_refresh_storage_stats}
    >
      <RefreshCwIcon class="size-3.5 mr-1" />
      Refresh
    </Button>
  {:else if action === "orphaned_databases"}
    <Button
      variant="destructive"
      size="sm"
      disabled={!storage_stats || storage_stats.orphaned_count === 0}
      onclick={on_cleanup_orphaned_dbs}
    >
      Clean Up
    </Button>
  {:else if action === "rebuild_search_index"}
    <Button
      variant="outline"
      size="sm"
      disabled={is_reindexing}
      onclick={on_reindex_vault}
    >
      {is_reindexing ? "Reindexing..." : "Reindex"}
    </Button>
  {:else if action === "rebuild_embeddings"}
    <Button
      variant="outline"
      size="sm"
      disabled={is_rebuilding_embeddings}
      onclick={on_rebuild_embeddings}
    >
      {is_rebuilding_embeddings ? "Rebuilding..." : "Rebuild"}
    </Button>
  {:else if action === "embedding_model_cache"}
    <Button
      variant="destructive"
      size="sm"
      disabled={!storage_stats || storage_stats.embedding_cache_bytes === 0}
      onclick={on_clear_embedding_cache}
    >
      Clear
    </Button>
  {:else}
    <Button variant="outline" size="sm" onclick={on_purge_asset_caches}>
      Purge
    </Button>
  {/if}
</SettingsRow>
