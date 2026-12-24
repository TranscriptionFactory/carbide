<script lang="ts">
  import { decode_href } from "$lib/shared/utils/decode_href";
  import { outlink_open_payload } from "$lib/features/links/domain/outlink_open_payload";
  import type { LocalOutlink } from "$lib/features/links/types/link";
  import LinkSection from "$lib/features/links/ui/link_section.svelte";
  import LinkItem from "$lib/features/links/ui/link_item.svelte";
  import { use_app_context } from "$lib/app/context/app_context.svelte";
  import { ACTION_IDS } from "$lib/app";

  const { stores, action_registry } = use_app_context();

  const current_title = $derived(
    stores.editor.open_note?.meta.title ||
      stores.editor.open_note?.meta.name ||
      "",
  );

  const global_status = $derived(stores.links.global_status);
  const global_error = $derived(stores.links.global_error);

  const backlinks = $derived(stores.links.backlinks);
  const global_outlinks = $derived(stores.links.outlinks);
  const local_outlinks = $derived(stores.links.local_outlinks);
  const orphan_links = $derived(stores.links.orphan_links);
  const external_links = $derived(stores.links.external_links);
  const outlink_count = $derived(
    global_status === "ready" ? global_outlinks.length : local_outlinks.length,
  );

  const attachments = $derived.by(() => {
    if (global_status === "ready") {
      return stores.links.attachments.map((a) => ({
        path: a.target_path,
        title: a.display_text || file_name_from_path(a.target_path),
      }));
    }
    return stores.links.local_attachment_paths.map((p) => ({
      path: decode_href(p),
      title: file_name_from_path(p),
    }));
  });

  function open_existing_note(path: string) {
    void action_registry.execute(ACTION_IDS.note_open, path);
  }

  function open_outlink(link: LocalOutlink) {
    void action_registry.execute(
      ACTION_IDS.note_open_wiki_link,
      outlink_open_payload(link, stores.links.active_note_path ?? ""),
    );
  }

  // A planned row has a path from the vault root, whatever the form of its link.
  function open_planned(target_path: string) {
    void action_registry.execute(ACTION_IDS.note_open_wiki_link, {
      raw_path: target_path,
      base_note_path: "",
      source: "markdown",
    });
  }

  function open_url(url: string) {
    void action_registry.execute(ACTION_IDS.shell_open_url, url);
  }

  function open_attachment(path: string) {
    void action_registry.execute(ACTION_IDS.note_open_wiki_link, {
      raw_path: path,
      base_note_path: stores.links.active_note_path ?? "",
      source: "markdown",
    });
  }

  function insert_link(title: string) {
    void action_registry.execute(ACTION_IDS.links_insert_suggested_link, title);
  }

  function title_from_path(path: string): string {
    const leaf = path.split("/").pop() ?? path;
    return leaf.endsWith(".md") ? leaf.slice(0, -3) : leaf;
  }

  function file_name_from_path(path: string): string {
    return path.split("/").pop() ?? path;
  }
</script>

<div class="LinksPanel">
  <LinkSection title="Backlinks" count={backlinks.length}>
    {#if global_status === "loading"}
      <p class="LinksPanel__loading">Loading backlinks...</p>
    {:else if global_status === "error"}
      <p class="LinksPanel__error">
        {global_error ?? "Backlinks unavailable"}
      </p>
    {:else if backlinks.length === 0}
      <p class="LinksPanel__empty">No backlinks</p>
    {:else}
      {#each backlinks as link (link.path)}
        <LinkItem
          title={link.title}
          path={link.path}
          backlink
          onclick={() => open_existing_note(link.path)}
          on_insert={() => insert_link(link.title)}
          insert_disabled={!current_title}
        />
      {/each}
    {/if}
  </LinkSection>

  <LinkSection title="Outlinks" count={outlink_count}>
    {#if outlink_count === 0}
      <p class="LinksPanel__empty">No outlinks</p>
    {:else if global_status === "ready"}
      {#each global_outlinks as link (link.path)}
        <LinkItem
          title={link.title}
          path={link.path}
          onclick={() => open_existing_note(link.path)}
        />
      {/each}
    {:else}
      {#each local_outlinks as link (`${link.source}:${link.target}`)}
        <LinkItem
          title={title_from_path(link.target)}
          path={link.target}
          onclick={() => open_outlink(link)}
        />
      {/each}
    {/if}
  </LinkSection>

  <LinkSection
    title="Planned"
    count={orphan_links.length}
    default_expanded={true}
  >
    {#if global_status === "loading"}
      <p class="LinksPanel__loading">Loading planned notes...</p>
    {:else if global_status === "error"}
      <p class="LinksPanel__error">
        {global_error ?? "Planned notes unavailable"}
      </p>
    {:else if orphan_links.length === 0}
      <p class="LinksPanel__empty">No planned notes</p>
    {:else}
      {#each orphan_links as link (link.target_path)}
        <LinkItem
          title={title_from_path(link.target_path)}
          path={link.target_path}
          meta={`${String(link.ref_count)} refs`}
          onclick={() => open_planned(link.target_path)}
        />
      {/each}
    {/if}
  </LinkSection>

  <LinkSection
    title="Attachments"
    count={attachments.length}
    default_expanded={false}
  >
    {#if attachments.length === 0}
      <p class="LinksPanel__empty">No attachments</p>
    {:else}
      {#each attachments as item (item.path)}
        <LinkItem
          title={item.title}
          path={item.path}
          attachment
          onclick={() => open_attachment(item.path)}
        />
      {/each}
    {/if}
  </LinkSection>

  <LinkSection
    title="External"
    count={external_links.length}
    default_expanded={false}
  >
    {#if external_links.length === 0}
      <p class="LinksPanel__empty">No external links</p>
    {:else}
      {#each external_links as link (link.url)}
        <LinkItem
          title={link.text}
          path={link.url}
          external
          onclick={() => open_url(link.url)}
        />
      {/each}
    {/if}
  </LinkSection>
</div>

<style>
  .LinksPanel {
    display: flex;
    flex-direction: column;
    overflow-y: auto;
    height: 100%;
  }

  .LinksPanel__empty {
    font-size: var(--text-xs);
    color: var(--muted-foreground);
    padding: var(--space-1) var(--space-3) var(--space-1) var(--space-6);
    margin: 0;
  }

  .LinksPanel__loading {
    font-size: var(--text-xs);
    color: var(--muted-foreground);
    padding: var(--space-1) var(--space-3) var(--space-1) var(--space-6);
    margin: 0;
  }

  .LinksPanel__error {
    font-size: var(--text-xs);
    color: var(--destructive);
    padding: var(--space-1) var(--space-3) var(--space-1) var(--space-6);
    margin: 0;
  }
</style>
