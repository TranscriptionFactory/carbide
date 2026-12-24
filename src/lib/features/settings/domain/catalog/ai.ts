import type { EditorSettings } from "$lib/shared/types/editor_settings";
import {
  numeric_options,
  select,
  slot,
  text,
  toggle,
  type SettingEntry,
  type SettingOption,
} from "$lib/features/settings/domain/settings_schema";

const AI_OFF_HINT = "Turn on Enable AI to use this.";
const NO_CONTEXT_HINT =
  "Turn on Vault Context for Inline AI or Vault Context for Descriptions to use this.";

function ai_on(settings: EditorSettings): boolean {
  return settings.ai_enabled;
}

function vault_context_on(settings: EditorSettings): boolean {
  return (
    settings.ai_enabled &&
    (settings.ai_vault_context_enabled || settings.ai_inline_vault_context)
  );
}

function vault_context_hint_owner(settings: EditorSettings): string {
  return settings.ai_enabled ? NO_CONTEXT_HINT : AI_OFF_HINT;
}

function default_provider_options(
  settings: EditorSettings,
): SettingOption<string>[] {
  return [
    { value: "auto", label: "Auto" },
    ...settings.ai_providers.map((provider) => ({
      value: provider.id,
      label: provider.name,
    })),
  ];
}

const AI_TIMEOUT_OPTIONS = numeric_options(
  [60, 120, 300, 600],
  (n) => `${String(n / 60)} min`,
);

const AI_RAG_RETRIEVE_OPTIONS = numeric_options(
  [5, 10, 15, 25, 40],
  (n) => `${String(n)} notes`,
);

const AI_RAG_BUDGET_OPTIONS: SettingOption<number | undefined>[] = [
  { value: undefined, label: "Automatic" },
  ...numeric_options([4000, 8000, 12000, 16000], (n) => `${String(n)} tokens`),
];

const AI_RAG_HISTORY_BUDGET_OPTIONS = numeric_options(
  [500, 1500, 3000, 6000],
  (n) => `${String(n)} tokens`,
);

const SESSION_RETENTION_OPTIONS: SettingOption<number>[] = [
  { value: 7, label: "7 days" },
  { value: 30, label: "30 days" },
  { value: 90, label: "90 days" },
  { value: 0, label: "Never" },
];

export const AI_SETTINGS: SettingEntry[] = [
  toggle("ai_enabled", {
    section: "General",
    label: "Enable AI",
    description:
      "Show AI tools and allow local AI assistant execution. While off, AI tools are hidden and provider CLIs are never invoked.",
    keywords: ["ai", "assistant", "enable", "disable", "llm", "toggle"],
  }),
  select("ai_default_provider_id", {
    section: "Providers",
    label: "Default Provider",
    description: "Auto selects the first available CLI in configured order",
    keywords: ["ai", "assistant", "backend", "provider", "default", "auto"],
    options: default_provider_options,
    width: "w-36",
    resettable: true,
    enabled_when: ai_on,
    disabled_hint: AI_OFF_HINT,
  }),
  slot("ai_providers", {
    key: "ai_providers",
    section: "Providers",
    label: "Providers",
    description:
      "CLI tools used for AI assistance. Order determines auto-detection priority. Args accept {model}, {prompt} and {output_file}; omit {prompt} and Carbide sends the prompt on stdin instead.",
    keywords: [
      "ai",
      "provider",
      "cli",
      "api",
      "key",
      "model",
      "claude",
      "codex",
      "ollama",
      "args",
      "command",
    ],
  }),
  select("ai_execution_timeout_seconds", {
    section: "Providers",
    label: "Execution Timeout",
    description:
      "Maximum time for an AI text run. An agent run on an API provider stops when the model sends no output for this time. Agent runs of CLI agents have no limit.",
    keywords: ["ai", "timeout", "seconds", "duration", "cli"],
    options: AI_TIMEOUT_OPTIONS,
    width: "w-28",
    resettable: true,
    enabled_when: ai_on,
    disabled_hint: AI_OFF_HINT,
  }),
  toggle("ai_inline_vault_context", {
    section: "Inline AI",
    label: "Vault Context for Inline AI",
    description:
      "Include related-note context when running inline AI commands in the editor",
    keywords: ["ai", "inline", "vault", "context", "related", "notes"],
    enabled_when: ai_on,
    disabled_hint: AI_OFF_HINT,
  }),
  slot("ai_inline_commands", {
    key: "ai_inline_commands",
    section: "Inline AI",
    label: "Inline Commands",
    description:
      "Commands shown in the inline AI menu (Cmd+Shift+I). Override built-ins or add custom commands.",
    keywords: [
      "ai",
      "inline",
      "commands",
      "prompt",
      "rewrite",
      "custom",
      "menu",
    ],
  }),
  slot("ai_question_recipes", {
    key: "ai_question_recipes",
    section: "Chat",
    label: "Question Recipes",
    description:
      "Question chips shown above the chat input. Use {scope} where the active scope should appear.",
    keywords: [
      "ai",
      "chat",
      "question",
      "recipes",
      "chips",
      "prompt",
      "template",
    ],
  }),
  select("ai_rag_retrieve_limit", {
    section: "Chat",
    label: "Chat Retrieval Sources",
    description:
      "How many notes vault chat retrieves as candidate context per question",
    keywords: ["ai", "rag", "chat", "vault", "retrieval", "sources", "limit"],
    options: AI_RAG_RETRIEVE_OPTIONS,
    width: "w-28",
    resettable: true,
    enabled_when: ai_on,
    disabled_hint: AI_OFF_HINT,
  }),
  select("ai_rag_context_token_budget", {
    section: "Chat",
    label: "Chat Context Token Budget",
    description:
      "Approximate token budget for note context included in vault chat prompts",
    keywords: ["ai", "rag", "chat", "vault", "context", "tokens", "budget"],
    options: AI_RAG_BUDGET_OPTIONS,
    width: "w-28",
    resettable: true,
    enabled_when: ai_on,
    disabled_hint: AI_OFF_HINT,
  }),
  select("ai_rag_history_token_budget", {
    section: "Chat",
    label: "Chat History Token Budget",
    description: "Approximate token budget for prior chat messages",
    keywords: ["ai", "rag", "chat", "history", "tokens", "budget"],
    options: AI_RAG_HISTORY_BUDGET_OPTIONS,
    width: "w-28",
    enabled_when: ai_on,
    disabled_hint: AI_OFF_HINT,
  }),
  select("assistant_session_retention_days", {
    section: "Chat",
    label: "Keep Conversations For",
    description:
      "Assistant sessions older than this are removed when the vault opens",
    keywords: [
      "ai",
      "assistant",
      "chat",
      "conversations",
      "sessions",
      "history",
      "retention",
      "delete",
    ],
    options: SESSION_RETENTION_OPTIONS,
    width: "w-28",
    enabled_when: ai_on,
    disabled_hint: AI_OFF_HINT,
  }),
  toggle("ai_vault_context_enabled", {
    section: "Generated descriptions",
    label: "Vault Context for Descriptions",
    description:
      "Send semantically similar and linked notes as context when Carbide generates a note description. Inline AI is switched on separately, by Vault Context for Inline AI; vault chat reads neither.",
    keywords: [
      "ai",
      "inline",
      "vault",
      "context",
      "similar",
      "linked",
      "description",
    ],
    enabled_when: ai_on,
    disabled_hint: AI_OFF_HINT,
  }),
  select("ai_vault_context_similar_limit", {
    section: "Context for inline AI and descriptions",
    label: "Similar Notes in Context",
    description:
      "Maximum number of similar notes inline AI and generated descriptions include. Does not affect vault chat, which sizes retrieval from Chat Retrieval Sources.",
    keywords: [
      "ai",
      "inline",
      "vault",
      "context",
      "similar",
      "notes",
      "limit",
      "description",
    ],
    options: numeric_options([3, 5, 10, 15]),
    width: "w-28",
    enabled_when: vault_context_on,
    disabled_hint: vault_context_hint_owner,
  }),
  toggle("ai_vault_context_include_links", {
    section: "Context for inline AI and descriptions",
    label: "Linked Notes in Context",
    description:
      "Include backlinks and outlinks as additional context for inline AI and generated descriptions. Does not affect vault chat.",
    keywords: [
      "ai",
      "inline",
      "vault",
      "context",
      "backlinks",
      "outlinks",
      "links",
    ],
    enabled_when: vault_context_on,
    disabled_hint: vault_context_hint_owner,
  }),
  select("ai_vault_context_similarity_threshold", {
    section: "Context for inline AI and descriptions",
    label: "Max Context Distance",
    description:
      "A distance, so lower is closer: only notes whose embedding distance is at or below this value are included. Applies to inline AI and generated descriptions, not to vault chat.",
    keywords: [
      "ai",
      "inline",
      "vault",
      "context",
      "similarity",
      "threshold",
      "distance",
      "description",
    ],
    options: numeric_options([0.3, 0.4, 0.5, 0.6, 0.7]),
    width: "w-28",
    enabled_when: vault_context_on,
    disabled_hint: vault_context_hint_owner,
  }),
  slot("ai_permission_grants", {
    section: "Agent",
    label: "Agent Permission Grants",
    description:
      'Tools you allowed with "Always allow" — revoking makes the prompt reappear',
    keywords: [
      "ai",
      "agent",
      "permission",
      "grants",
      "always allow",
      "revoke",
      "tools",
    ],
  }),
  text("memory_folder", {
    section: "Agent",
    label: "Memory Folder",
    description:
      "Folder where the assistant saves new memories. Any note with memory: true frontmatter counts as a memory, wherever it lives.",
    keywords: [
      "memory",
      "memories",
      "assistant",
      "remember",
      "folder",
      "path",
      "ai",
    ],
    placeholder: "Memory",
    resettable: true,
  }),
  toggle("unattended_runs_enabled", {
    section: "Agent",
    label: "Unattended Runs",
    description:
      "Let the agent run without you: a note added to the trigger folder starts an agent run on its own. Off by default. The run proposes edits for you to review and never writes to a note.",
    keywords: [
      "unattended",
      "background",
      "trigger",
      "automatic",
      "agent",
      "inbox",
      "watcher",
      "assistant",
    ],
  }),
  text("unattended_trigger_folder", {
    section: "Agent",
    label: "Unattended Trigger Folder",
    description:
      "Folder in this vault whose new notes start an agent run without you, including notes in nested subfolders. Empty disables the folder trigger.",
    keywords: [
      "unattended",
      "trigger",
      "folder",
      "inbox",
      "watch",
      "background",
      "agent",
      "assistant",
    ],
    placeholder: "Inbox",
    resettable: true,
    enabled_when: (settings) => settings.unattended_runs_enabled,
    disabled_hint: "Turn on Unattended Runs to use this.",
  }),
  slot("mcp_server", {
    key: "mcp_enabled",
    section: "MCP server",
    label: "MCP Server",
    description:
      "Let external AI clients read and search this vault through the Model Context Protocol server",
    keywords: [
      "mcp",
      "model",
      "context",
      "protocol",
      "server",
      "enable",
      "disable",
      "claude",
    ],
  }),
];
