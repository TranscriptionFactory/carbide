#[path = "../../tests/acp_translate.rs"]
mod acp_translate;
#[path = "../../tests/acp_policy.rs"]
mod acp_policy;
#[path = "../../tests/acp_agent_def.rs"]
mod acp_agent_def;
#[path = "../../tests/agent_permissions.rs"]
mod agent_permissions;

#[path = "../../tests/pipeline_node_runtime.rs"]
mod pipeline_node_runtime;

#[path = "../../tests/export_pdf_page_size.rs"]
mod export_pdf_page_size;

#[path = "../../tests/atomic_write_concurrency.rs"]
mod atomic_write_concurrency;
#[path = "../../tests/watched_board.rs"]
mod watched_board;
#[path = "../../tests/notes_service_safety.rs"]
mod notes_service_safety;

#[path = "../../tests/clip_figure_snapshots.rs"]
mod clip_figure_snapshots;

#[path = "../../tests/notes_listing_index_meta.rs"]
mod notes_listing_index_meta;
#[path = "../../tests/notes_trash.rs"]
mod notes_trash;

#[path = "../../tests/plugin_protocol.rs"]
mod plugin_protocol;

#[path = "../../tests/search_db_behavior.rs"]
mod search_db_behavior;
#[path = "../../tests/search_scan_vault_excludes.rs"]
mod search_scan_vault_excludes;
#[path = "../../tests/bases_filter_in_operator.rs"]
mod bases_filter_in_operator;
#[path = "../../tests/search_content_hash.rs"]
mod search_content_hash;
#[path = "../../tests/search_embed_gating.rs"]
mod search_embed_gating;
#[path = "../../tests/search_worker_scheduling.rs"]
mod search_worker_scheduling;
#[path = "../../tests/embedding_pooling.rs"]
mod embedding_pooling;
#[path = "../../tests/embedding_device_probe.rs"]
mod embedding_device_probe;
#[path = "../../tests/embedding_init_queue.rs"]
mod embedding_init_queue;
#[path = "../../tests/embedding_batch_fallback.rs"]
mod embedding_batch_fallback;
#[path = "../../tests/embedding_query_guard.rs"]
mod embedding_query_guard;
#[path = "../../tests/vector_ingest_guard.rs"]
mod vector_ingest_guard;
#[path = "../../tests/hnsw_compaction.rs"]
mod hnsw_compaction;
#[path = "../../tests/vector_index_memory.rs"]
mod vector_index_memory;
#[path = "../../tests/code_lsp_missing_server.rs"]
mod code_lsp_missing_server;
#[path = "../../tests/retrieval_eval.rs"]
mod retrieval_eval;
#[path = "../../tests/search_rerank.rs"]
mod search_rerank;

#[path = "../../tests/vault_settings_service_parse.rs"]
mod vault_settings_service_parse;

#[path = "../../tests/settings_read_bool.rs"]
mod settings_read_bool;

#[path = "../../tests/mcp_types.rs"]
mod mcp_types;

#[path = "../../tests/mcp_router.rs"]
mod mcp_router;

#[path = "../../tests/mcp_resources.rs"]
mod mcp_resources;

#[path = "../../tests/mcp_tools_notes.rs"]
mod mcp_tools_notes;

#[path = "../../tests/mcp_tools_search_metadata_vault.rs"]
mod mcp_tools_search_metadata_vault;

#[path = "../../tests/mcp_tools_graph_references.rs"]
mod mcp_tools_graph_references;

#[path = "../../tests/mcp_tools_git.rs"]
mod mcp_tools_git;

#[path = "../../tests/mcp_tools_memory.rs"]
mod mcp_tools_memory;

#[path = "../../tests/mcp_schema_consistency.rs"]
mod mcp_schema_consistency;
#[path = "../../tests/mcp_mutating_parity.rs"]
mod mcp_mutating_parity;
#[path = "../../tests/mcp_scoped_tokens.rs"]
mod mcp_scoped_tokens;

#[path = "../../tests/smart_links_rules.rs"]
mod smart_links_rules;

#[path = "../../tests/tag_promotion.rs"]
mod tag_promotion;

#[path = "../../tests/smart_links_config.rs"]
mod smart_links_config;

#[path = "../../tests/lsp_client_error_display.rs"]
mod lsp_client_error_display;

#[path = "../../tests/iwes_registry.rs"]
mod iwes_registry;

#[path = "../../tests/vault_path_risk.rs"]
mod vault_path_risk;

#[path = "../../tests/markdown_lsp_provider_types.rs"]
mod markdown_lsp_provider_types;

#[path = "../../tests/markdown_lsp_status_serde.rs"]
mod markdown_lsp_status_serde;

#[path = "../../tests/toolchain_registry_specs.rs"]
mod toolchain_registry_specs;
#[path = "../../tests/toolchain_paths.rs"]
mod toolchain_paths;

#[path = "../../tests/metadata_events.rs"]
mod metadata_events;

#[path = "../../tests/agent_handoff.rs"]
mod agent_handoff;
#[path = "../../tests/ai_execute_cancel.rs"]
mod ai_execute_cancel;
#[path = "../../tests/native_agent.rs"]
mod native_agent;

mod specta_export {
    use specta_typescript::{BigIntExportBehavior, Typescript};
    use tauri_specta::{collect_commands, Builder};

    #[test]
    fn export_bindings() {
        let typescript = Typescript::default().bigint(BigIntExportBehavior::Number);
        Builder::<tauri::Wry>::new()
            .commands(collect_commands![
                // Notes commands (16)
                crate::features::notes::service::list_notes,
                crate::features::notes::service::list_folders,
                crate::features::notes::service::read_note,
                crate::features::notes::service::write_note,
                crate::features::notes::service::write_and_index_note,
                crate::features::notes::service::create_note,
                crate::features::notes::service::create_folder,
                crate::features::notes::service::write_image_asset,
                crate::features::notes::service::copy_file,
                crate::features::notes::service::rename_note,
                crate::features::notes::service::delete_note,
                crate::features::notes::service::rename_folder,
                crate::features::notes::service::move_items,
                crate::features::notes::service::delete_folder,
                crate::features::notes::service::restore_trashed_entry,
                crate::features::notes::service::list_trash,
                crate::features::notes::service::delete_trashed_entries,
                crate::features::notes::service::trash_vault_file,
                crate::features::notes::service::purge_expired_trash,
                crate::features::notes::service::list_folder_contents,
                crate::features::notes::proposal_mutations::prepare_proposal_rename,
                crate::features::notes::proposal_mutations::apply_proposal_mutations,
                crate::features::notes::proposal_mutations::prepare_proposal_restore,
                crate::features::notes::service::clear_folder_cache,
                crate::features::notes::service::get_folder_stats,
                crate::features::notes::service::read_vault_file,
                crate::features::notes::service::write_vault_file,
                crate::features::notes::service::copy_vault_file_aside,
                // Search commands (26)
                crate::features::search::service::index_build,
                crate::features::search::service::index_sync_paths,
                crate::features::search::service::index_cancel,
                crate::features::search::service::index_rebuild,
                crate::features::search::service::index_search,
                crate::features::search::service::index_query_sections,
                crate::features::search::service::index_suggest,
                crate::features::search::service::index_suggest_planned,
                crate::features::search::service::index_list_note_paths_by_prefix,
                crate::features::search::service::index_upsert_note,
                crate::features::search::service::index_remove_note,
                crate::features::search::service::index_remove_notes,
                crate::features::search::service::index_remove_notes_by_prefix,
                crate::features::search::service::index_rename_folder,
                crate::features::search::service::index_rename_note,
                crate::features::search::service::semantic_search,
                crate::features::search::service::find_similar_notes,
                crate::features::search::service::find_missing_links,
                crate::features::search::service::semantic_search_batch,
                crate::features::search::service::search_blocks,
                crate::features::search::service::hybrid_search,
                crate::features::search::service::get_embedding_status,
                crate::features::search::service::rebuild_embeddings,
                crate::features::search::service::embed_sync,
                crate::features::search::service::shutdown_search_worker,
                crate::features::search::service::get_storage_stats,
                crate::features::search::service::cleanup_orphaned_dbs,
                crate::features::search::service::clear_embedding_model_cache,
                crate::shared::asset_cache::purge_all_asset_caches,
                crate::features::search::service::get_note_stats,
                crate::features::search::service::get_indexed_body,
                crate::features::search::service::query_linked_notes_by_source,
                crate::features::search::service::count_linked_notes_by_source,
                crate::features::search::service::find_note_by_citekey,
                crate::features::search::service::search_linked_notes,
                crate::features::search::service::update_linked_note_metadata,
                crate::features::search::service::index_note_links_snapshot,
                // Git commands (22)
                crate::features::git::service::git_has_repo,
                crate::features::git::service::git_init_repo,
                crate::features::git::service::git_status,
                crate::features::git::service::git_stage_and_commit,
                crate::features::git::service::git_auto_commit,
                crate::features::git::service::git_log,
                crate::features::git::service::git_diff,
                crate::features::git::service::git_show_file_at_commit,
                crate::features::git::service::git_restore_file,
                crate::features::git::service::git_discard_file,
                crate::features::git::service::git_discard_all,
                crate::features::git::service::git_create_tag,
                crate::features::git::service::git_push,
                crate::features::git::service::git_fetch,
                crate::features::git::service::git_pull,
                crate::features::git::service::git_resolve_conflict,
                crate::features::git::service::git_mark_resolved,
                crate::features::git::service::git_finish_pull,
                crate::features::git::service::git_cancel_pull,
                crate::features::git::service::git_add_remote,
                crate::features::git::service::git_set_remote_url,
                crate::features::git::service::git_push_with_upstream,
                // Vault commands (10)
                crate::features::vault::service::open_vault,
                crate::features::vault::service::approve_vault_links,
                crate::features::vault::service::open_vault_by_id,
                crate::features::vault::service::open_folder,
                crate::features::vault::service::is_vault_folder,
                crate::features::vault::service::promote_to_vault,
                crate::features::vault::service::list_vaults,
                crate::features::vault::service::remove_vault_from_registry,
                crate::features::vault::service::remember_last_vault,
                crate::features::vault::service::get_last_vault_id,
                crate::features::vault::service::resolve_file_to_vault,
                crate::features::vault::service::refresh_note_count,
                // Bases commands (5)
                crate::features::bases::service::bases_list_properties,
                crate::features::bases::service::bases_query,
                crate::features::bases::service::bases_count_many,
                crate::features::bases::service::bases_save_view,
                crate::features::bases::service::bases_load_view,
                crate::features::bases::service::list_types,
                // Watcher commands (2)
                crate::features::watcher::service::watch_vault,
                crate::features::watcher::service::unwatch_vault,
                // AI commands (5)
                crate::features::ai::service::ai_check_cli,
                crate::features::ai::service::ai_detect_cli,
                crate::features::ai::service::ai_execute_cli,
                crate::features::ai::service::ai_execute_abort,
                crate::features::ai::stream::ai_stream_start,
                crate::features::ai::stream::ai_stream_abort,
                crate::features::ai::stream::ai_test_provider,
                crate::features::ai::agent_stream::agent_run_start,
                crate::features::ai::agent_stream::agent_run_abort,
                crate::features::ai::agent_stream::agent_run_set_auto_approve,
                crate::features::ai::permissions::agent_permission_decide,
                crate::features::ai::permissions::agent_permission_grants,
                crate::features::ai::permissions::agent_permission_revoke,
                crate::features::ai::agent_handoff::open_vault_in_agent,
                crate::features::ai::key_store::ai_set_api_key,
                crate::features::ai::key_store::ai_delete_api_key,
                crate::features::ai::key_store::ai_has_api_key,
                // Canvas commands (4)
                crate::features::canvas::extract_canvas_links,
                crate::features::canvas::extract_canvas_text,
                crate::features::canvas::rewrite_canvas_file_refs,
                crate::features::canvas::rewrite_canvas_refs_for_moves,
                crate::features::canvas::watched_board::watched_board_status,
                crate::features::canvas::watched_board::watched_board_issue,
                crate::features::canvas::watched_board::watched_board_revoke,
                // Tasks commands (5)
                crate::features::tasks::tasks_query,
                crate::features::tasks::tasks_get_for_note,
                crate::features::tasks::tasks_update_state,
                crate::features::tasks::tasks_create,
                crate::features::tasks::tasks_update_due_date,
                // Pipeline commands (1)
                crate::features::pipeline::service::pipeline_execute,
                // Export commands (3)
                crate::features::export::export_html_to_pdf,
                crate::features::export::export_write_html,
                crate::features::export::export_write_epub,
                // Buffer commands (5)
                crate::shared::buffer::open_buffer,
                crate::shared::buffer::update_buffer,
                crate::shared::buffer::save_buffer,
                crate::shared::buffer::read_buffer_window,
                crate::shared::buffer::close_buffer,
                // App commands (3)
                crate::app::get_pending_file_open,
                crate::app::tray::confirm_window_close,
                crate::app::menu::set_menu_accelerators,
                // Marksman commands (17)
                crate::features::markdown_lsp::service::markdown_lsp_start,
                crate::features::markdown_lsp::service::markdown_lsp_stop,
                crate::features::markdown_lsp::service::markdown_lsp_did_open,
                crate::features::markdown_lsp::service::markdown_lsp_did_change,
                crate::features::markdown_lsp::service::markdown_lsp_did_save,
                crate::features::markdown_lsp::service::markdown_lsp_hover,
                crate::features::markdown_lsp::service::markdown_lsp_references,
                crate::features::markdown_lsp::service::markdown_lsp_definition,
                crate::features::markdown_lsp::service::markdown_lsp_code_actions,
                crate::features::markdown_lsp::service::markdown_lsp_code_action_resolve,
                crate::features::markdown_lsp::service::markdown_lsp_workspace_symbols,
                crate::features::markdown_lsp::service::markdown_lsp_rename,
                crate::features::markdown_lsp::service::markdown_lsp_prepare_rename,
                crate::features::markdown_lsp::service::markdown_lsp_completion,
                crate::features::markdown_lsp::service::markdown_lsp_formatting,
                crate::features::markdown_lsp::service::markdown_lsp_inlay_hints,
                crate::features::markdown_lsp::service::markdown_lsp_document_symbols,
                crate::features::markdown_lsp::service::iwe_config_status,
                crate::features::markdown_lsp::service::iwe_config_reset,
                crate::features::markdown_lsp::service::iwe_config_rewrite_provider,
                crate::features::markdown_lsp::service::iwe_config_review,
                crate::features::markdown_lsp::service::iwe_config_approve,
                crate::features::markdown_lsp::service::markdown_lsp_config_status,
                crate::features::markdown_lsp::service::markdown_lsp_config_reset,
                crate::features::search::service::tags_list_all,
                crate::features::search::service::tags_get_notes_for_tag,
                crate::features::search::service::tags_get_notes_for_tag_prefix,
                crate::features::code_lsp::code_lsp_open_file,
                crate::features::code_lsp::code_lsp_close_file,
                crate::features::code_lsp::code_lsp_stop_vault,
                crate::features::code_lsp::code_lsp_available_languages,
                crate::features::code_lsp::code_lsp_get_status,
                // Lint commands (10)
                crate::features::lint::lint_start,
                crate::features::lint::lint_stop,
                crate::features::lint::lint_open_file,
                crate::features::lint::lint_update_file,
                crate::features::lint::lint_close_file,
                crate::features::lint::lint_format_file,
                crate::features::lint::lint_fix_all,
                crate::features::lint::lint_check_vault,
                crate::features::lint::lint_format_vault,
                crate::features::lint::lint_get_status,
                // Smart Links commands (3)
                crate::features::smart_links::smart_links_load_rules,
                crate::features::smart_links::smart_links_save_rules,
                crate::features::smart_links::smart_links_compute_suggestions,
                // Trusted HTML commands
                crate::features::trusted_html::trusted_html_get_level,
                crate::features::trusted_html::trusted_html_list,
                crate::features::trusted_html::trusted_html_grant,
                crate::features::trusted_html::trusted_html_revoke,
                crate::features::trusted_html::trusted_html_parent_folder,
                // Reading position (EPUB)
                crate::features::reading_position::reading_position_get,
                crate::features::reading_position::reading_position_set,
                // Live HTML scheme
                crate::shared::live_html::html_live_register,
                crate::shared::live_html::html_live_release,
                // Clip commands (3)
                crate::features::clip::service::clip_fetch_page,
                crate::features::clip::service::clip_fetch_asset,
                crate::features::clip::service::clip_write_epub,
crate::features::clip::capture::clip_capture_start,
crate::features::clip::capture::clip_capture_finish,
crate::features::clip::capture::clip_capture_cancel,
crate::features::clip::capture::clip_render_page,
                // Note: settings and vault_settings commands are excluded because they use
                // serde_json::Value which cannot be statically typed in TypeScript
            ])
            // Event payloads that cross the wire via emit rather than a
            // command signature; exported so the TS mirror can be checked
            // against the generated shape.
            .typ::<crate::features::ai::agent_stream::AgentEvent>()
            .export(typescript, "../src/lib/generated/bindings.ts")
            .expect("Failed to export typescript bindings");
    }
}

#[path = "../../tests/git_history.rs"]
mod git_history;

#[path = "../../tests/proposal_mutations.rs"]
mod proposal_mutations;

#[path = "../../tests/tag_grammar_fixture.rs"]
mod tag_grammar_fixture;

#[path = "../../tests/section_multi_vector.rs"]
mod section_multi_vector;

#[path = "../../tests/ai_text_run_lockdown.rs"]
mod ai_text_run_lockdown;

#[path = "../../tests/acp_session.rs"]
mod acp_session;

#[path = "../../tests/mcp_note_path_guard.rs"]
mod mcp_note_path_guard;

#[path = "../../tests/mcp_note_frontmatter.rs"]
mod mcp_note_frontmatter;

#[path = "../../tests/notes_move_conflicts.rs"]
mod notes_move_conflicts;

#[path = "../../tests/link_rewrite_line_endings.rs"]
mod link_rewrite_line_endings;

#[path = "../../tests/iwe_text_run_lockdown.rs"]
mod iwe_text_run_lockdown;

#[path = "../../tests/buffer_for_missing_note.rs"]
mod buffer_for_missing_note;

#[path = "../../tests/context_search.rs"]
mod context_search;

#[path = "../../tests/ai_stream_endings.rs"]
mod ai_stream_endings;

#[path = "../../tests/ai_cli_model.rs"]
mod ai_cli_model;

#[path = "../../tests/acp_session_resume.rs"]
mod acp_session_resume;

#[path = "../../tests/mcp_note_guard_gaps.rs"]
mod mcp_note_guard_gaps;

#[path = "../../tests/mcp_property_existence.rs"]
mod mcp_property_existence;

#[path = "../../tests/mcp_edit_note_clients.rs"]
mod mcp_edit_note_clients;

#[path = "../../tests/git_turn_diff_new_notes.rs"]
mod git_turn_diff_new_notes;

#[path = "../../tests/native_agent_note_reads.rs"]
mod native_agent_note_reads;

#[path = "../../tests/context_inputs.rs"]
mod context_inputs;

#[path = "../../tests/git_pull_conflict.rs"]
mod git_pull_conflict;

#[path = "../../tests/vault_folder_mode.rs"]
mod vault_folder_mode;

#[path = "../../tests/mcp_note_concurrent_changes.rs"]
mod mcp_note_concurrent_changes;

#[path = "../../tests/mcp_frontmatter_local_day.rs"]
mod mcp_frontmatter_local_day;

#[path = "../../tests/note_buffers_per_vault.rs"]
mod note_buffers_per_vault;

#[path = "../../tests/context_question_search.rs"]
mod context_question_search;

#[path = "../../tests/executable_script.rs"]
mod executable_script;

#[path = "../../tests/bases_write_file_types.rs"]
mod bases_write_file_types;

#[path = "../../tests/git_diff_no_final_newline.rs"]
mod git_diff_no_final_newline;

#[path = "../../tests/menu_recording_accelerators.rs"]
mod menu_recording_accelerators;

#[path = "../../tests/note_text_guard.rs"]
mod note_text_guard;

#[path = "../../tests/mcp_note_stale_writes.rs"]
mod mcp_note_stale_writes;

#[path = "../../tests/mcp_note_old_text.rs"]
mod mcp_note_old_text;

#[path = "../../tests/mcp_note_index_after_write.rs"]
mod mcp_note_index_after_write;

#[path = "../../tests/note_lock_app_writes.rs"]
mod note_lock_app_writes;

#[path = "../../tests/cli_run_io.rs"]
mod cli_run_io;

#[path = "../../tests/git_diff_many_files.rs"]
mod git_diff_many_files;

#[path = "../../tests/vault_file_copy_aside.rs"]
mod vault_file_copy_aside;

#[path = "../../tests/iwe_config_provider_change.rs"]
mod iwe_config_provider_change;

#[path = "../../tests/iwe_config_approval.rs"]
mod iwe_config_approval;

#[path = "../../tests/link_rename_forms.rs"]
mod link_rename_forms;

#[path = "../../tests/link_rename_sources.rs"]
mod link_rename_sources;

#[path = "../../tests/mcp_note_index_wait.rs"]
mod mcp_note_index_wait;

#[path = "../../tests/mcp_note_paged_reads.rs"]
mod mcp_note_paged_reads;

#[path = "../../tests/iwe_vault_writes.rs"]
mod iwe_vault_writes;

#[path = "../../tests/atomic_write_staging.rs"]
mod atomic_write_staging;

#[cfg(unix)]
#[path = "../../tests/vault_config_links.rs"]
mod vault_config_links;

#[path = "../../tests/link_repair_boards.rs"]
mod link_repair_boards;

#[path = "../../tests/index_rename_after_upsert.rs"]
mod index_rename_after_upsert;

#[path = "../../tests/edit_note_heading.rs"]
mod edit_note_heading;

#[path = "../../tests/native_agent_run_limits.rs"]
mod native_agent_run_limits;

#[path = "../../tests/context_search_errors.rs"]
mod context_search_errors;

#[path = "../../tests/blank_properties.rs"]
mod blank_properties;

#[path = "../../tests/cjk_search.rs"]
mod cjk_search;

#[path = "../../tests/cli_run_lifecycle.rs"]
mod cli_run_lifecycle;

#[path = "../../tests/ai_provider_test_request.rs"]
mod ai_provider_test_request;

#[path = "../../tests/toolchain_install_binary.rs"]
mod toolchain_install_binary;

#[path = "../../tests/link_index_targets.rs"]
mod link_index_targets;

#[path = "../../tests/search_hit_line.rs"]
mod search_hit_line;

#[path = "../../tests/model_load_reason.rs"]
mod model_load_reason;

#[path = "../../tests/mcp_hidden_link_targets.rs"]
mod mcp_hidden_link_targets;

#[path = "../../tests/mcp_note_lists.rs"]
mod mcp_note_lists;

#[path = "../../tests/mcp_tool_texts.rs"]
mod mcp_tool_texts;

#[path = "../../tests/mcp_move_events.rs"]
mod mcp_move_events;

#[path = "../../tests/fake_key_store.rs"]
pub(crate) mod fake_key_store;

#[path = "../../tests/key_store_failures.rs"]
mod key_store_failures;

#[path = "../../tests/search_index_repair.rs"]
mod search_index_repair;

#[path = "../../tests/block_search_window.rs"]
mod block_search_window;

#[path = "../../tests/trash_links.rs"]
mod trash_links;

#[path = "../../tests/tag_prefix_scope.rs"]
mod tag_prefix_scope;

#[path = "../../tests/trash_partial_delete.rs"]
mod trash_partial_delete;

#[path = "../../tests/cli_probe_processes.rs"]
mod cli_probe_processes;

#[path = "../../tests/vault_link_approval.rs"]
mod vault_link_approval;

#[path = "../../tests/section_vectors.rs"]
mod section_vectors;

#[path = "../../tests/search_embed_pass_writes.rs"]
mod search_embed_pass_writes;
