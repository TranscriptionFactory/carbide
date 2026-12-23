<script lang="ts">
  import { onDestroy, onMount } from "svelte";
  import { getCurrentWindow } from "@tauri-apps/api/window";
  import { create_prod_ports } from "$lib/app/create_prod_ports";
  import { create_app_context } from "$lib/app/di/create_app_context";
  import { provide_app_context } from "$lib/app/context/app_context.svelte";
  import { as_vault_path } from "$lib/shared/types/ids";
  import { AppShell, ViewerShell, ACTION_IDS } from "$lib/app";
  import { VersionHistoryDialog } from "$lib/features/git";
  import { parse_window_init } from "$lib/features/window";
  import { to_editor_slash_commands } from "$lib/features/plugin";
  import { resolve_instructions } from "$lib/shared/domain/prompt_recipes";
  import { is_tag_promoted, tag_color_for } from "$lib/features/tags";

  const url_params = new URLSearchParams(window.location.search);
  const vault_path_param = url_params.get("vault_path");
  const file_path_param = url_params.get("file_path");

  const window_init = parse_window_init(url_params);

  const ports = create_prod_ports();

  const app = create_app_context({
    ports,
    now_ms: () => Date.now(),
    default_mount_config: {
      reset_app_state: false,
      bootstrap_default_vault_path: vault_path_param
        ? as_vault_path(vault_path_param)
        : null,
      open_file_after_mount: file_path_param,
      window_kind: window_init.kind,
    },
  });

  ports.slash_command_provider.set_provider(() => [
    ...to_editor_slash_commands(
      app.stores.plugin.slash_commands,
      (plugin_id, command_name, context) =>
        app.services.plugin.execute_slash_command(
          plugin_id,
          command_name,
          context,
        ),
      (plugin_id) =>
        app.stores.plugin.plugins.get(plugin_id)?.manifest.name ?? plugin_id,
    ),
    {
      id: "paste_html_artifact",
      label: "Paste HTML Artifact",
      description: "Paste clipboard HTML as an embedded artifact",
      icon: "📋",
      keywords: ["paste", "html"],
      insert: (view, slash_from) => {
        const cursor = view.state.selection.from;
        const tr = view.state.tr.delete(slash_from, cursor);
        view.dispatch(tr);
        view.focus();
        void app.action_registry.execute(
          ACTION_IDS.document_paste_html_artifact,
        );
      },
    },
  ]);

  ports.ai_inline_handler.execute = (p) =>
    void app.action_registry.execute(ACTION_IDS.ai_execute_inline, p);

  ports.ai_inline_handler.get_commands = () =>
    resolve_instructions(app.stores.ui.editor_settings.ai_inline_commands);

  ports.ai_inline_handler.on_open_settings = () =>
    void app.action_registry.execute(ACTION_IDS.settings_open, "ai");

  ports.ai_inline_handler.on_accept = () =>
    void app.action_registry.execute(ACTION_IDS.ai_accept_inline);

  ports.ai_inline_handler.on_reject = () =>
    void app.action_registry.execute(ACTION_IDS.ai_reject_inline);

  ports.ai_inline_handler.on_preview_change = (active) =>
    void app.action_registry.execute(ACTION_IDS.ai_set_inline_preview, active);

  ports.ai_inline_handler.get_runs = () => app.stores.assistant_runs.all;

  ports.ai_inline_handler.on_stop = (run_id) =>
    void app.action_registry.execute(ACTION_IDS.assistant_stop_run, run_id);

  ports.query_runner.run = (text) => app.services.query.run(text);

  ports.frontmatter_widget.metadata_store = app.stores.metadata;
  ports.frontmatter_widget.is_enabled = () =>
    app.stores.ui.editor_settings.show_inline_frontmatter;
  ports.frontmatter_widget.on_update = (key, value) =>
    void app.action_registry.execute(
      ACTION_IDS.metadata_update_property,
      key,
      value,
    );
  ports.frontmatter_widget.on_add = (key, value) =>
    void app.action_registry.execute(
      ACTION_IDS.metadata_add_property,
      key,
      value,
    );
  ports.frontmatter_widget.on_remove = (key) =>
    void app.action_registry.execute(ACTION_IDS.metadata_delete_property, key);
  ports.frontmatter_widget.on_load_suggestions = () =>
    void app.action_registry.execute(ACTION_IDS.metadata_load_suggestions);

  ports.tag_pill_menu.get_color = (tag) =>
    tag_color_for(app.stores.tag.tag_colors, tag);
  ports.tag_pill_menu.on_set_color = (tag, color) =>
    void app.action_registry.execute(ACTION_IDS.tags_set_color, tag, color);
  ports.tag_pill_menu.on_clear_color = (tag) =>
    void app.action_registry.execute(ACTION_IDS.tags_clear_color, tag);
  ports.tag_pill_menu.is_promoted = (tag) =>
    is_tag_promoted(tag, app.stores.tag.promoted_setting) ||
    app.stores.tag.promoted_tags.some((t) => t.tag === tag);
  ports.tag_pill_menu.can_demote = (tag) =>
    app.stores.tag.promoted_setting.some(
      (entry) => entry.toLowerCase() === tag.toLowerCase(),
    );
  ports.tag_pill_menu.on_promote = (tag) =>
    void app.action_registry.execute(ACTION_IDS.tags_promote, tag);
  ports.tag_pill_menu.on_demote = (tag) =>
    void app.action_registry.execute(ACTION_IDS.tags_demote, tag);

  // In-note HTML (`![[x.html]]` and ```html fences) reads and requests the same
  // per-file trust grants the HTML tab viewer uses.
  ports.inline_html_trust.get_level = (path) =>
    app.services.document.refresh_trust_level(path);
  ports.inline_html_trust.request = (path) =>
    app.services.document.request_trust_grant(path);

  provide_app_context(app);

  let destroyed = false;

  onMount(() => {
    const current_window = getCurrentWindow();
    const unlisten_promise = current_window.onCloseRequested((event) => {
      if (window_init.kind !== "viewer") {
        event.preventDefault();
        // The backend answers a close of "main": it hides the window to the
        // tray or sends the close request back to the frontend.
        if (current_window.label !== "main") {
          void app.action_registry.execute(ACTION_IDS.app_close_requested);
        }
        return;
      }
      if (!destroyed) {
        destroyed = true;
        app.destroy();
      }
    });
    return () => {
      void unlisten_promise.then((unlisten) => unlisten());
    };
  });

  onDestroy(() => {
    if (!destroyed) {
      destroyed = true;
      app.destroy();
    }
  });
</script>

{#if window_init.kind === "viewer"}
  <ViewerShell />
{:else}
  <AppShell />
{/if}

<VersionHistoryDialog
  open={app.stores.ui.version_history_dialog.open}
  note_path={app.stores.ui.version_history_dialog.note_path}
  commits={app.stores.git.history}
  is_loading={app.stores.git.is_loading_history}
  has_more={app.stores.git.has_more_history}
  is_loading_more={app.stores.git.is_loading_more_history}
  is_restoring={app.stores.op.is_pending("git.restore")}
  selected_commit={app.stores.git.selected_commit}
  diff={app.stores.git.selected_diff}
  file_content={app.stores.git.selected_file_content}
  on_close={() =>
    void app.action_registry.execute(ACTION_IDS.git_close_history)}
  on_select_commit={(commit) =>
    void app.action_registry.execute(ACTION_IDS.git_select_commit, commit)}
  on_load_more={() =>
    void app.action_registry.execute(ACTION_IDS.git_load_more_history)}
  on_restore={(commit) =>
    void app.action_registry.execute(ACTION_IDS.git_restore_version, commit)}
/>
