export { register_ai_actions } from "$lib/features/ai/application/ai_actions";
export { AiService } from "$lib/features/ai/application/ai_service";
export {
  AgenticEditRunner,
  type AgentCheckpointGit,
} from "$lib/features/ai/application/agentic_edit_runner";
export type { AiPort } from "$lib/features/ai/ports";
export {
  create_plugin_ai_host,
  type PluginAiHost,
  type PluginAiHostDeps,
} from "$lib/features/ai/application/plugin_ai_host";
export { derive_provider_hint } from "$lib/features/ai/domain/ai_provider_hint";
export { create_ai_tauri_adapter } from "$lib/features/ai/adapters/ai_tauri_adapter";
export type {
  AiStreamChunk,
  AiMessage,
  AiMessageContent,
  AiTextPart,
  AiImagePart,
} from "$lib/features/ai/domain/ai_stream_types";
export { extract_note_image_targets } from "$lib/features/ai/domain/note_image_refs";
export {
  collect_note_image_parts,
  collect_open_note_image_parts,
} from "$lib/features/ai/application/note_image_loader";
export { MarkdownJoiner } from "$lib/features/ai/domain/markdown_joiner";
export {
  acp_agent_label,
  agent_capability,
  agent_scope_copy,
  provider_supports_streaming,
  supports_vault_handoff,
  with_transport_kind,
  ACP_PRESET_LABELS,
  type AgentCapability,
  type AgentScopeCopy,
} from "$lib/features/ai/domain/ai_provider_capabilities";
export {
  chat_policy,
  inline_edit_policy,
  unattended_run_policy,
  UNATTENDED_TOOL_NAMES,
  type SurfacePolicy,
  type ToolSelector,
} from "$lib/features/ai/domain/agent_run_policy";
export {
  describe_default_provider,
  type AiProviderProbeState,
} from "$lib/features/ai/domain/ai_provider_status";
export {
  preferred_ai_backend_order,
  resolve_auto_ai_backend,
} from "$lib/features/ai/domain/ai_backend_selection";
export type {
  AiCliProbe,
  AiCliProbeStatus,
} from "$lib/features/ai/domain/ai_types";
export {
  describe_model_stall,
  describe_run_timeout,
  humanize_ai_error,
  TIMED_OUT_ERROR,
  type AiUserError,
} from "$lib/features/ai/domain/ai_error_messages";
export {
  BUILTIN_PROVIDER_PRESETS,
  type AcpAgentSpec,
  type AiApplyTarget,
  type AiTransport,
  type AiCliTransport,
  type AiApiTransport,
  type AiMode,
  type AiDialogNoteContext,
  type AiExecutionResult,
  type AiPortExecuteRequest,
  type AiProviderConfig,
  type AiProviderId,
  type AiVaultContext,
  type AiVaultContextNote,
  type VaultContextSettings,
  provider_command,
} from "$lib/features/ai/domain/ai_types";
export {
  build_ai_prompt,
  build_ai_inline_prompt,
} from "$lib/features/ai/domain/ai_prompt_builder";
export { migrate_ai_settings } from "$lib/features/ai/domain/ai_settings_migration";
// I5's before/after → Proposal producer. Exported because ambient notices
// (C3) build proposals from outside this feature; the helper itself is
// AI-agnostic and only happens to live here.
export {
  build_proposal,
  diff_lines,
  split_lines,
} from "$lib/features/ai/domain/ai_diff";
export { ai_error_remedy } from "$lib/features/ai/domain/ai_error_messages";
