import type { CommandDefinition } from "$lib/features/search";
import type {
  PluginManifest,
  PluginEventType,
  PluginSettingSchema,
  PluginSettingsTab,
  SlashCommandContribution,
  PluginHttpFetchRequest,
  PluginHttpFetchResponse,
} from "../ports";
import { resolve_plugin_icon } from "./plugin_icon_registry";
import { as_markdown_text, as_note_path } from "$lib/shared/types/ids";
import PluginStatusBarItem from "../ui/plugin_status_bar_item.svelte";
import PluginSidebarPanel from "../ui/plugin_sidebar_panel.svelte";
import { toast } from "$lib/shared/ui/toast";
import type { PluginEventBus } from "./plugin_event_bus";
import type { PluginSettingsService } from "./plugin_settings_service";
import type { PluginService } from "./plugin_service";
import type { Diagnostic, DiagnosticSeverity } from "$lib/features/diagnostics";
import type { ExternalMcpAdapter } from "../adapters/external_mcp_tauri_adapter";
import { create_logger } from "$lib/shared/utils/logger";

const log = create_logger("plugin_rpc_handler");

export interface RpcRequest {
  id: string;
  method: string;
  params: unknown[];
}

export interface RpcResponse {
  id: string;
  result?: unknown;
  error?: string;
}

type RpcParams = unknown[];
type RpcRecord = Record<string, unknown>;

type PluginRpcNoteService = {
  read_note(note_path: string): Promise<unknown>;
  create_note(note_path: string, markdown: string): Promise<unknown>;
  write_note(note_path: string, markdown: string): Promise<unknown>;
  delete_note(note_path: string): Promise<unknown>;
  read_asset(asset_path: string): Promise<{ data: string; mime_type: string }>;
  list_notes(): Promise<string[]>;
};

type PluginRpcEditorService = {
  apply_ai_output(
    scope: "full_note" | "selection",
    text: string,
    snapshot: unknown,
  ): void;
  get_ai_context(): {
    selection?: { text?: string | null } | null;
  } | null;
};

type PluginStatusBarItemInput = {
  id: string;
  priority: number;
  initial_text?: string | undefined;
};

type PluginSidebarPanelInput = {
  id: string;
  label: string;
  icon?: string | undefined;
};

type PluginNoticeInput = {
  message: string;
  duration?: number | undefined;
};

type PluginRibbonIconInput = {
  id: string;
  icon: string;
  tooltip: string;
  command: string;
};

type PluginSettingsTabInput = {
  label?: string | undefined;
  icon?: string | undefined;
  settings_schema: PluginSettingSchema[];
};

type PluginRpcSearchBackend = {
  fts(
    query: string,
    limit?: number,
  ): Promise<{ path: string; score: number }[]>;
  tags(): Promise<{ tag: string; count: number }[]>;
  notes_for_tag(tag: string): Promise<string[]>;
};

type PluginRpcDiagnosticsBackend = {
  push(source_id: string, file_path: string, diagnostics: Diagnostic[]): void;
  clear(source_id: string, file_path?: string): void;
};

type PluginRpcMetadataBackend = {
  query(query: unknown): Promise<unknown>;
  list_properties(): Promise<unknown>;
  get_backlinks(note_path: string): Promise<{ path: string }[]>;
  get_stats(note_path: string): Promise<unknown>;
  get_file_cache(note_path: string): Promise<unknown>;
};

type PluginRpcTasksBackend = {
  query(query: unknown): Promise<unknown>;
};

type PluginRpcSectionsBackend = {
  query(filter: unknown): Promise<unknown>;
};

type McpToolDefinition = {
  name: string;
  description: string;
  mutating?: boolean;
  inputSchema: unknown;
};

type McpToolResult = {
  content: Array<{ type: string; text: string }>;
  isError: boolean;
};

type PluginRpcMcpBackend = {
  list_tool_definitions(): Promise<McpToolDefinition[]>;
  call_tool(
    tool_name: string,
    tool_arguments?: Record<string, unknown>,
  ): Promise<McpToolResult>;
};

type PluginRpcNetworkBackend = {
  fetch(request: PluginHttpFetchRequest): Promise<PluginHttpFetchResponse>;
};

export type AiProviderHint = {
  provider: "anthropic" | "openai" | "ollama" | "unknown";
  model: string | null;
  api_key_env: string | null;
  base_url: string | null;
};

export type PluginRpcAiBackend = {
  execute(input: {
    prompt: string;
    mode?: "edit" | "ask";
    plugin_name: string;
    signal: AbortSignal;
  }): Promise<{ success: boolean; output: string; error: string | null }>;
  get_provider_hint(): Promise<AiProviderHint>;
};

type PluginRpcExportBackend = {
  save_binary(
    data: number[],
    default_filename: string,
    filters?: { name: string; extensions: string[] }[],
  ): Promise<{ success: boolean; path: string | null }>;
};

export type PluginRpcActionsBackend = {
  list(): Array<{ id: string; label: string; shortcut?: string }>;
  available(): Array<{ id: string; label: string; shortcut?: string }>;
  execute(id: string, args: unknown[]): Promise<void>;
};

export type PluginRpcContext = {
  services: {
    note: PluginRpcNoteService;
    editor: PluginRpcEditorService;
    plugin: Pick<
      PluginService,
      | "register_command"
      | "unregister_command"
      | "register_slash_command"
      | "unregister_slash_command"
      | "register_status_bar_item"
      | "update_status_bar_item"
      | "unregister_status_bar_item"
      | "register_sidebar_view"
      | "unregister_sidebar_view"
      | "register_ribbon_icon"
      | "unregister_ribbon_icon"
      | "register_settings_tab"
    >;
  };
  stores: {
    notes: { notes: Array<{ path: string }> };
    editor: {
      open_note: {
        markdown: string;
        meta: { path: string; name: string };
      } | null;
    };
    tab: {
      active_tab: {
        kind: string;
        file_path?: string;
        file_type?: string;
      } | null;
    };
    vault: {
      vault: { path: string } | null;
    };
  };
  search?: PluginRpcSearchBackend;
  diagnostics?: PluginRpcDiagnosticsBackend;
  metadata?: PluginRpcMetadataBackend;
  tasks?: PluginRpcTasksBackend;
  sections?: PluginRpcSectionsBackend;
  network?: PluginRpcNetworkBackend;
  ai?: PluginRpcAiBackend;
  mcp?: PluginRpcMcpBackend;
  export?: PluginRpcExportBackend;
  actions?: PluginRpcActionsBackend;
  sidecar?: ExternalMcpAdapter;
};

function is_record(value: unknown): value is RpcRecord {
  return typeof value === "object" && value !== null;
}

function read_record(value: unknown, label: string): RpcRecord {
  if (!is_record(value)) {
    throw new Error(`Invalid ${label}`);
  }
  return value;
}

function read_string(value: unknown, label: string): string {
  if (typeof value !== "string") {
    throw new Error(`Invalid ${label}`);
  }
  return value;
}

function read_optional_string(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function read_number(value: unknown, label: string): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new Error(`Invalid ${label}`);
  }
  return value;
}

function read_optional_number(
  value: unknown,
  label: string,
): number | undefined {
  if (value === undefined) {
    return undefined;
  }
  return read_number(value, label);
}

function read_string_array(value: unknown, label: string): string[] {
  if (
    !Array.isArray(value) ||
    value.some((entry) => typeof entry !== "string")
  ) {
    throw new Error(`Invalid ${label}`);
  }
  return value.map((entry) => read_string(entry, label));
}

function read_param_string(
  params: RpcParams,
  index: number,
  label: string,
): string {
  return read_string(params[index], label);
}

function read_command_definition(input: unknown): CommandDefinition {
  const record = read_record(input, "command");
  return {
    id: read_string(record.id, "command.id") as CommandDefinition["id"],
    label: read_string(record.label, "command.label"),
    description: read_optional_string(record.description) ?? "",
    keywords: Array.isArray(record.keywords)
      ? read_string_array(record.keywords, "command.keywords")
      : [],
    icon: (read_optional_string(record.icon) ??
      "puzzle") as CommandDefinition["icon"],
  };
}

function read_slash_command_input(input: unknown): SlashCommandContribution {
  const record = read_record(input, "slash command");
  const result: SlashCommandContribution = {
    id: read_string(record.id, "slash_command.id"),
    name: read_string(record.name, "slash_command.name"),
    description: read_string(record.description, "slash_command.description"),
  };
  const icon = read_optional_string(record.icon);
  if (icon !== undefined) result.icon = icon;
  if (Array.isArray(record.keywords)) {
    result.keywords = read_string_array(
      record.keywords,
      "slash_command.keywords",
    );
  }
  const permission = read_optional_string(record.permission);
  if (permission !== undefined) result.permission = permission;
  return result;
}

function read_status_bar_item_input(input: unknown): PluginStatusBarItemInput {
  const record = read_record(input, "status bar item");
  return {
    id: read_string(record.id, "status bar item id"),
    priority: read_number(record.priority, "status bar item priority"),
    initial_text: read_optional_string(record.initial_text),
  };
}

function read_sidebar_panel_input(input: unknown): PluginSidebarPanelInput {
  const record = read_record(input, "sidebar panel");
  return {
    id: read_string(record.id, "sidebar panel id"),
    label: read_string(record.label, "sidebar panel label"),
    icon: read_optional_string(record.icon),
  };
}

const TASK_QUERY_DEFAULT_LIMIT = 200;
const TASK_QUERY_MAX_LIMIT = 500;

function read_task_query(input: unknown): RpcRecord {
  const query = read_record(input, "task query");
  const raw_limit = query.limit;
  const limit =
    typeof raw_limit === "number" && Number.isFinite(raw_limit)
      ? Math.min(Math.max(Math.trunc(raw_limit), 1), TASK_QUERY_MAX_LIMIT)
      : TASK_QUERY_DEFAULT_LIMIT;
  return {
    filter: query.filter ?? null,
    sort: query.sort ?? [],
    limit,
    offset: typeof query.offset === "number" ? query.offset : 0,
  };
}

const SECTION_QUERY_DEFAULT_LIMIT = 200;
const SECTION_QUERY_MAX_LIMIT = 500;

function read_heading_level(value: unknown, label: string): number | null {
  const level = read_optional_number(value, label);
  if (level === undefined) return null;
  return Math.min(Math.max(Math.trunc(level), 1), 6);
}

function read_section_filter(input: unknown): RpcRecord {
  const filter = read_record(input, "section filter");
  const raw_limit = filter.limit;
  const limit =
    typeof raw_limit === "number" && Number.isFinite(raw_limit)
      ? Math.min(Math.max(Math.trunc(raw_limit), 1), SECTION_QUERY_MAX_LIMIT)
      : SECTION_QUERY_DEFAULT_LIMIT;
  return {
    title: read_optional_string(filter.title) ?? null,
    title_is_regex: filter.title_is_regex === true,
    level_min: read_heading_level(filter.level_min, "section filter level_min"),
    level_max: read_heading_level(filter.level_max, "section filter level_max"),
    path_prefix: read_optional_string(filter.path_prefix) ?? null,
    heading_path_under: read_optional_string(filter.heading_path_under) ?? null,
    min_words:
      read_optional_number(filter.min_words, "section filter min_words") ??
      null,
    limit,
  };
}

function read_notice_input(input: unknown): PluginNoticeInput {
  const record = read_record(input, "notice");
  const message = read_optional_string(record.message);
  if (!message) {
    throw new Error("Missing message parameter");
  }
  return {
    message,
    duration: read_optional_number(record.duration, "notice duration"),
  };
}

function read_ribbon_icon_input(input: unknown): PluginRibbonIconInput {
  const record = read_record(input, "ribbon icon");
  return {
    id: read_string(record.id, "ribbon icon id"),
    icon: read_string(record.icon, "ribbon icon name"),
    tooltip: read_string(record.tooltip, "ribbon tooltip"),
    command: read_string(record.command, "ribbon command"),
  };
}

function read_settings_tab_input(input: unknown): PluginSettingsTabInput {
  if (input === undefined) {
    return { settings_schema: [] };
  }

  const record = read_record(input, "settings tab");
  return {
    label: read_optional_string(record.label),
    icon: read_optional_string(record.icon),
    settings_schema: [
      ...read_settings_tab_settings(record),
      ...read_settings_tab_properties(record),
    ],
  };
}

function read_setting_type(
  value: unknown,
  label: string,
): PluginSettingSchema["type"] {
  if (
    value === "string" ||
    value === "number" ||
    value === "boolean" ||
    value === "select" ||
    value === "textarea"
  ) {
    return value;
  }

  throw new Error(`Invalid ${label}`);
}

function read_setting_options(
  value: unknown,
  label: string,
): { label: string; value: string }[] | undefined {
  if (value === undefined) {
    return undefined;
  }

  if (!Array.isArray(value)) {
    throw new Error(`Invalid ${label}`);
  }

  return value.map((option, index) => {
    const option_label = `${label}[${String(index)}]`;

    if (typeof option === "string") {
      return {
        label: option,
        value: option,
      };
    }

    const record = read_record(option, option_label);
    const option_value = read_string(record.value, `${option_label}.value`);

    return {
      label: read_optional_string(record.label) ?? option_value,
      value: option_value,
    };
  });
}

function read_setting_schema(
  key: string,
  input: unknown,
  label: string,
): PluginSettingSchema {
  const record = read_record(input, label);
  const schema: PluginSettingSchema = {
    key,
    type: read_setting_type(record.type, `${label}.type`),
    label: read_optional_string(record.label) ?? key,
  };

  const description = read_optional_string(record.description);
  if (description !== undefined) {
    schema.description = description;
  }

  if ("default" in record) {
    schema.default = record.default;
  }

  const options = read_setting_options(record.options, `${label}.options`);
  if (options !== undefined) {
    schema.options = options;
  }

  const placeholder = read_optional_string(record.placeholder);
  if (placeholder !== undefined) {
    schema.placeholder = placeholder;
  }

  const min = read_optional_number(record.min, `${label}.min`);
  if (min !== undefined) {
    schema.min = min;
  }

  const max = read_optional_number(record.max, `${label}.max`);
  if (max !== undefined) {
    schema.max = max;
  }

  return schema;
}

function read_settings_tab_settings(record: RpcRecord): PluginSettingSchema[] {
  const settings = record.settings;
  if (settings === undefined) {
    return [];
  }

  if (!Array.isArray(settings)) {
    throw new Error("Invalid settings tab settings");
  }

  return settings.map((entry, index) => {
    const schema_label = `settings tab settings[${String(index)}]`;
    const schema_record = read_record(entry, schema_label);
    return read_setting_schema(
      read_string(schema_record.key, `${schema_label}.key`),
      schema_record,
      schema_label,
    );
  });
}

function read_settings_tab_properties(
  record: RpcRecord,
): PluginSettingSchema[] {
  const properties = record.properties;
  if (properties === undefined) {
    return [];
  }

  const properties_record = read_record(properties, "settings tab properties");
  return Object.entries(properties_record).map(([key, value]) =>
    read_setting_schema(key, value, `settings tab properties.${key}`),
  );
}

export class PluginRpcHandler {
  private event_bus: PluginEventBus | null = null;
  private settings_service: PluginSettingsService | null = null;
  private sidecar_servers: Map<string, Set<string>> = new Map();
  private unloaded_plugins = new Set<string>();
  private ai_calls = new Map<string, Set<AbortController>>();

  constructor(private readonly context: PluginRpcContext) {}

  set_event_bus(event_bus: PluginEventBus) {
    this.event_bus = event_bus;
  }

  set_settings_service(settings_service: PluginSettingsService) {
    this.settings_service = settings_service;
  }

  private is_permission_granted(
    plugin_id: string,
    permission: string,
  ): boolean {
    return (
      this.settings_service?.is_permission_granted(plugin_id, permission) ??
      false
    );
  }

  private require_permission(plugin_id: string, permission: string) {
    if (!this.is_permission_granted(plugin_id, permission)) {
      throw new Error(`Missing ${permission} permission`);
    }
  }

  private require_any_permission(plugin_id: string, permissions: string[]) {
    if (
      permissions.some((permission) =>
        this.is_permission_granted(plugin_id, permission),
      )
    ) {
      return;
    }

    throw new Error(
      `Missing one of required permissions: ${permissions.join(", ")}`,
    );
  }

  async handle_request(
    plugin_id: string,
    manifest: PluginManifest,
    request: RpcRequest,
  ): Promise<RpcResponse> {
    const { method, params, id } = request;

    try {
      const result = await this.dispatch(plugin_id, manifest, method, params);
      return { id, result };
    } catch (e) {
      return {
        id,
        error: e instanceof Error ? e.message : String(e),
      };
    }
  }

  private dispatch(
    plugin_id: string,
    manifest: PluginManifest,
    method: string,
    params: RpcParams,
  ) {
    const parts = method.split(".");
    const namespace = parts[0];
    const action = parts[1];

    if (!namespace || !action) {
      throw new Error(`Invalid method format: ${method}`);
    }

    switch (namespace) {
      case "vault":
        return this.handle_vault(plugin_id, action, params);
      case "editor":
        return this.handle_editor(plugin_id, action, params);
      case "commands":
        return this.handle_commands(plugin_id, action, params);
      case "ui":
        return this.handle_ui(plugin_id, action, params);
      case "settings":
        return this.handle_settings(plugin_id, manifest, action, params);
      case "events":
        return this.handle_events(plugin_id, action, params);
      case "search":
        return this.handle_search(plugin_id, action, params);
      case "diagnostics":
        return this.handle_diagnostics(plugin_id, action, params);
      case "metadata":
        return this.handle_metadata(plugin_id, action, params);
      case "tasks":
        return this.handle_tasks(plugin_id, action, params);
      case "sections":
        return this.handle_sections(plugin_id, action, params);
      case "network":
        return this.handle_network(plugin_id, manifest, action, params);
      case "ai":
        return this.handle_ai(plugin_id, manifest, action, params);
      case "mcp":
        return this.handle_mcp(plugin_id, action, params);
      case "export":
        return this.handle_export(plugin_id, action, params);
      case "actions":
        return this.handle_actions(plugin_id, action, params);
      case "sidecar":
        return this.handle_sidecar(plugin_id, action, params);
      case "render":
        return this.handle_render(plugin_id, action, params);
      default:
        throw new Error(`Unknown namespace: ${namespace}`);
    }
  }

  private async handle_vault(
    plugin_id: string,
    action: string,
    params: RpcParams,
  ) {
    this.require_any_permission(plugin_id, ["fs:read", "fs:write"]);

    switch (action) {
      case "read": {
        const doc = await this.context.services.note.read_note(
          as_note_path(read_param_string(params, 0, "note path")),
        );
        return (doc as { markdown: string }).markdown;
      }
      case "create":
        this.require_permission(plugin_id, "fs:write");
        return this.context.services.note.create_note(
          as_note_path(read_param_string(params, 0, "note path")),
          as_markdown_text(read_string(params[1] ?? "", "markdown")),
        );
      case "modify":
        this.require_permission(plugin_id, "fs:write");
        return this.context.services.note.write_note(
          as_note_path(read_param_string(params, 0, "note path")),
          as_markdown_text(read_param_string(params, 1, "markdown")),
        );
      case "delete":
        this.require_permission(plugin_id, "fs:write");
        return this.context.services.note.delete_note(
          read_param_string(params, 0, "note path"),
        );
      case "list":
        return this.context.services.note.list_notes();
      case "read_asset":
        return this.context.services.note.read_asset(
          read_param_string(params, 0, "asset path"),
        );
      case "get_root": {
        const vault = this.context.stores.vault.vault;
        if (!vault) throw new Error("No active vault");
        return vault.path;
      }
      default:
        throw new Error(`Unknown vault action: ${action}`);
    }
  }

  private handle_editor(plugin_id: string, action: string, params: RpcParams) {
    this.require_any_permission(plugin_id, ["editor:read", "editor:modify"]);

    const open_note = this.context.stores.editor.open_note;

    if (action === "get_info") {
      if (open_note) {
        return { path: open_note.meta.path, name: open_note.meta.name };
      }
      const active_tab = this.context.stores.tab.active_tab;
      if (active_tab?.kind === "document" && active_tab.file_path) {
        const fp = active_tab.file_path;
        const last_slash = fp.lastIndexOf("/");
        const name = last_slash >= 0 ? fp.slice(last_slash + 1) : fp;
        return { path: fp, name };
      }
      throw new Error("No active editor");
    }

    if (!open_note) throw new Error("No active editor");

    switch (action) {
      case "get_value":
        return open_note.markdown;
      case "set_value": {
        this.require_permission(plugin_id, "editor:modify");
        this.context.services.editor.apply_ai_output(
          "full_note",
          read_param_string(params, 0, "editor text"),
          null,
        );
        return { success: true };
      }
      case "get_selection": {
        const ctx = this.context.services.editor.get_ai_context();
        return ctx?.selection?.text ?? "";
      }
      case "replace_selection": {
        this.require_permission(plugin_id, "editor:modify");
        const snapshot =
          this.context.services.editor.get_ai_context()?.selection;
        this.context.services.editor.apply_ai_output(
          "selection",
          read_param_string(params, 0, "editor text"),
          snapshot ?? null,
        );
        return { success: true };
      }
      default:
        throw new Error(`Unknown editor action: ${action}`);
    }
  }

  private handle_commands(
    plugin_id: string,
    action: string,
    params: RpcParams,
  ) {
    this.require_permission(plugin_id, "commands:register");

    switch (action) {
      case "register": {
        const command = read_command_definition(params[0]);
        command.id = `${plugin_id}:${command.id}`;
        this.context.services.plugin.register_command(command);
        return { success: true };
      }
      case "remove": {
        const namespaced_id = `${plugin_id}:${read_param_string(params, 0, "command id")}`;
        this.context.services.plugin.unregister_command(namespaced_id);
        return { success: true };
      }
      case "register_slash": {
        const slash_cmd = read_slash_command_input(params[0]);
        const namespaced: SlashCommandContribution & { plugin_id: string } = {
          ...slash_cmd,
          id: `${plugin_id}:${slash_cmd.id}`,
          plugin_id,
        };
        this.context.services.plugin.register_slash_command(namespaced);
        return { success: true };
      }
      case "remove_slash": {
        const remove_id = `${plugin_id}:${read_param_string(params, 0, "slash command id")}`;
        this.context.services.plugin.unregister_slash_command(remove_id);
        return { success: true };
      }
      default:
        throw new Error(`Unknown commands action: ${action}`);
    }
  }

  private handle_ui(plugin_id: string, action: string, params: RpcParams) {
    switch (action) {
      case "add_statusbar_item": {
        this.require_permission(plugin_id, "ui:statusbar");
        const { id, priority, initial_text } = read_status_bar_item_input(
          params[0],
        );
        const namespaced_id = `${plugin_id}:${id}`;
        this.context.services.plugin.register_status_bar_item({
          id: namespaced_id,
          priority,
          component: PluginStatusBarItem,
          props: { id: namespaced_id, text: initial_text ?? "" },
        });
        return { success: true };
      }
      case "update_statusbar_item": {
        this.require_permission(plugin_id, "ui:statusbar");
        const target_id = `${plugin_id}:${read_param_string(params, 0, "status bar item id")}`;
        this.context.services.plugin.update_status_bar_item(target_id, {
          text: read_param_string(params, 1, "status bar text"),
        });
        return { success: true };
      }
      case "remove_statusbar_item": {
        this.require_permission(plugin_id, "ui:statusbar");
        const remove_id = `${plugin_id}:${read_param_string(params, 0, "status bar item id")}`;
        this.context.services.plugin.unregister_status_bar_item(remove_id);
        return { success: true };
      }
      case "add_sidebar_panel": {
        this.require_permission(plugin_id, "ui:panel");
        const {
          id: panel_id,
          label,
          icon,
        } = read_sidebar_panel_input(params[0]);
        const namespaced_panel_id = `${plugin_id}:${panel_id}`;
        this.context.services.plugin.register_sidebar_view({
          id: namespaced_panel_id,
          label,
          icon: resolve_plugin_icon(icon),
          panel: PluginSidebarPanel,
          panel_props: {
            plugin_id,
            label,
          },
        });
        return { success: true };
      }
      case "remove_sidebar_panel": {
        this.require_permission(plugin_id, "ui:panel");
        const remove_panel_id = `${plugin_id}:${read_param_string(params, 0, "sidebar panel id")}`;
        this.context.services.plugin.unregister_sidebar_view(remove_panel_id);
        return { success: true };
      }
      case "show_notice": {
        const { message, duration } = read_notice_input(params[0]);
        toast.info(message, { duration: duration ?? 4000 });
        return { success: true };
      }
      case "add_ribbon_icon": {
        this.require_permission(plugin_id, "ui:ribbon");
        const {
          id: ribbon_id,
          icon: ribbon_icon,
          tooltip,
          command: cmd_id,
        } = read_ribbon_icon_input(params[0]);
        const namespaced_ribbon_id = `${plugin_id}:${ribbon_id}`;
        this.context.services.plugin.register_ribbon_icon({
          id: namespaced_ribbon_id,
          icon: ribbon_icon,
          tooltip,
          command: `${plugin_id}:${cmd_id}`,
        });
        return { success: true };
      }
      case "remove_ribbon_icon": {
        this.require_permission(plugin_id, "ui:ribbon");
        const remove_ribbon_id = `${plugin_id}:${read_param_string(params, 0, "ribbon icon id")}`;
        this.context.services.plugin.unregister_ribbon_icon(remove_ribbon_id);
        return { success: true };
      }
      default:
        throw new Error(`Unknown ui action: ${action}`);
    }
  }

  private async handle_settings(
    plugin_id: string,
    manifest: PluginManifest,
    action: string,
    params: RpcParams,
  ) {
    if (!this.settings_service) {
      throw new Error("Settings service not initialized");
    }

    switch (action) {
      case "get":
        return this.settings_service.get_setting(
          plugin_id,
          read_param_string(params, 0, "setting key"),
        );
      case "set":
        await this.settings_service.set_setting(
          plugin_id,
          read_param_string(params, 0, "setting key"),
          params[1],
        );
        return { success: true };
      case "get_all":
        return this.settings_service.get_all_settings(plugin_id);
      case "register_tab": {
        this.require_permission(plugin_id, "settings:register");
        const { label, icon, settings_schema } = read_settings_tab_input(
          params[0],
        );
        const tab: PluginSettingsTab = {
          plugin_id,
          label: label ?? manifest.name,
          settings_schema,
        };
        if (icon !== undefined) {
          tab.icon = icon;
        }
        this.context.services.plugin.register_settings_tab(tab);
        return { success: true };
      }
      default:
        throw new Error(`Unknown settings action: ${action}`);
    }
  }

  private handle_events(plugin_id: string, action: string, params: RpcParams) {
    this.require_permission(plugin_id, "events:subscribe");

    if (!this.event_bus) {
      throw new Error("Event bus not initialized");
    }

    switch (action) {
      case "on": {
        const event_type = read_param_string(
          params,
          0,
          "event type",
        ) as PluginEventType;
        const callback_id = read_param_string(params, 1, "callback id");
        this.event_bus.subscribe(plugin_id, event_type, callback_id);
        return { success: true };
      }
      case "off": {
        const callback_id = read_param_string(params, 0, "callback id");
        this.event_bus.unsubscribe(plugin_id, callback_id);
        return { success: true };
      }
      default:
        throw new Error(`Unknown events action: ${action}`);
    }
  }

  private async handle_search(
    plugin_id: string,
    action: string,
    params: RpcParams,
  ) {
    this.require_permission(plugin_id, "search:read");

    if (!this.context.search) {
      throw new Error("Search backend not initialized");
    }

    switch (action) {
      case "fts": {
        const query = read_param_string(params, 0, "search query");
        const limit = read_optional_number(params[1], "search limit");
        return this.context.search.fts(query, limit);
      }
      case "tags": {
        if (params[0] !== undefined) {
          const tag = read_param_string(params, 0, "tag pattern");
          return this.context.search.notes_for_tag(tag);
        }
        return this.context.search.tags();
      }
      default:
        throw new Error(`Unknown search action: ${action}`);
    }
  }

  private async handle_metadata(
    plugin_id: string,
    action: string,
    params: RpcParams,
  ): Promise<unknown> {
    this.require_permission(plugin_id, "metadata:read");

    if (!this.context.metadata) {
      throw new Error("Metadata backend not initialized");
    }

    switch (action) {
      case "query": {
        const query = params[0];
        if (!query || typeof query !== "object") {
          throw new Error("Invalid query object");
        }
        return this.context.metadata.query(query);
      }
      case "list_properties":
        return this.context.metadata.list_properties();
      case "get_backlinks": {
        const note_path = read_param_string(params, 0, "note path");
        return this.context.metadata.get_backlinks(note_path);
      }
      case "get_stats": {
        const note_path = read_param_string(params, 0, "note path");
        return this.context.metadata.get_stats(note_path);
      }
      case "get_file_cache": {
        const note_path = read_param_string(params, 0, "note path");
        return this.context.metadata.get_file_cache(note_path);
      }
      default:
        throw new Error(`Unknown metadata action: ${action}`);
    }
  }

  private async handle_tasks(
    plugin_id: string,
    action: string,
    params: RpcParams,
  ): Promise<unknown> {
    this.require_permission(plugin_id, "tasks:read");

    if (!this.context.tasks) {
      throw new Error("Task backend not initialized");
    }

    switch (action) {
      case "query":
        return this.context.tasks.query(read_task_query(params[0]));
      default:
        throw new Error(`Unknown tasks action: ${action}`);
    }
  }

  private async handle_sections(
    plugin_id: string,
    action: string,
    params: RpcParams,
  ): Promise<unknown> {
    this.require_permission(plugin_id, "sections:read");

    if (!this.context.sections) {
      throw new Error("Section backend not initialized");
    }

    switch (action) {
      case "query":
        return this.context.sections.query(read_section_filter(params[0]));
      default:
        throw new Error(`Unknown sections action: ${action}`);
    }
  }

  private handle_diagnostics(
    plugin_id: string,
    action: string,
    params: RpcParams,
  ) {
    this.require_permission(plugin_id, "diagnostics:write");

    if (!this.context.diagnostics) {
      throw new Error("Diagnostics backend not initialized");
    }

    const source_id = `plugin:${plugin_id}`;

    switch (action) {
      case "push": {
        const file_path = read_param_string(params, 0, "file path");
        const raw_diagnostics = params[1];
        if (!Array.isArray(raw_diagnostics)) {
          throw new Error("Invalid diagnostics array");
        }
        const diagnostics = raw_diagnostics.map((d, i) =>
          read_plugin_diagnostic(d, source_id, i),
        );
        this.context.diagnostics.push(source_id, file_path, diagnostics);
        return { success: true };
      }
      case "clear": {
        const file_path = read_optional_string(params[0]);
        this.context.diagnostics.clear(source_id, file_path);
        return { success: true };
      }
      default:
        throw new Error(`Unknown diagnostics action: ${action}`);
    }
  }

  private async handle_ai(
    plugin_id: string,
    manifest: PluginManifest,
    action: string,
    params: RpcParams,
  ) {
    this.require_permission(plugin_id, "ai:execute");

    if (!this.context.ai) {
      throw new Error("AI backend not initialized");
    }

    switch (action) {
      case "execute": {
        const opts = read_record(params[0], "ai.execute options");
        const prompt = read_string(opts.prompt, "prompt");
        const mode = read_optional_string(opts.mode);
        if (mode !== undefined && mode !== "edit" && mode !== "ask") {
          throw new Error('Invalid mode: must be "edit" or "ask"');
        }
        return this.execute_ai(this.context.ai, plugin_id, {
          prompt,
          mode: mode ?? "ask",
          plugin_name: manifest.name,
        });
      }
      case "get_provider_hint":
        return this.context.ai.get_provider_hint();
      default:
        throw new Error(`Unknown ai action: ${action}`);
    }
  }

  private async execute_ai(
    ai: PluginRpcAiBackend,
    plugin_id: string,
    input: { prompt: string; mode: "edit" | "ask"; plugin_name: string },
  ) {
    if (this.unloaded_plugins.has(plugin_id)) {
      throw new Error(`ai.execute is refused: ${plugin_id} is not loaded`);
    }
    const call = new AbortController();
    const calls = this.ai_calls.get(plugin_id) ?? new Set<AbortController>();
    this.ai_calls.set(plugin_id, calls.add(call));
    try {
      return await ai.execute({ ...input, signal: call.signal });
    } finally {
      calls.delete(call);
    }
  }

  private async handle_mcp(
    plugin_id: string,
    action: string,
    params: RpcParams,
  ): Promise<unknown> {
    this.require_permission(plugin_id, "mcp:access");

    if (!this.context.mcp) {
      throw new Error("MCP backend not initialized");
    }

    switch (action) {
      case "list_tools":
        return this.context.mcp.list_tool_definitions();
      case "call_tool": {
        const tool_name = read_param_string(params, 0, "tool name");
        const args =
          params[1] !== undefined
            ? (read_record(params[1], "tool arguments") as Record<
                string,
                unknown
              >)
            : undefined;
        await this.require_mcp_tool_permission(plugin_id, tool_name);
        return this.context.mcp.call_tool(tool_name, args);
      }
      default:
        throw new Error(`Unknown mcp action: ${action}`);
    }
  }

  private async require_mcp_tool_permission(
    plugin_id: string,
    tool_name: string,
  ) {
    const definitions = await this.context.mcp?.list_tool_definitions();
    const definition = definitions?.find((tool) => tool.name === tool_name);
    if (!definition) {
      throw new Error(`Unknown tool: ${tool_name}`);
    }
    if (definition.mutating === false) {
      this.require_any_permission(plugin_id, ["fs:read", "fs:write"]);
    } else {
      this.require_permission(plugin_id, "fs:write");
    }
  }

  private async handle_network(
    plugin_id: string,
    manifest: PluginManifest,
    action: string,
    params: RpcParams,
  ) {
    this.require_permission(plugin_id, "network:fetch");

    if (!this.context.network) {
      throw new Error("Network backend not initialized");
    }

    switch (action) {
      case "fetch": {
        const url = read_param_string(params, 0, "url");
        const opts = params[1] ? read_record(params[1], "options") : {};

        const origin = extract_origin(url);
        if (origin && manifest.allowed_origins?.length) {
          if (!manifest.allowed_origins.includes(origin)) {
            throw new Error(
              `Origin "${origin}" is not in this plugin's allowed_origins`,
            );
          }
        }

        const method =
          read_optional_string(opts.method)?.toUpperCase() ?? "GET";
        const headers = opts.headers
          ? read_string_record(opts.headers, "headers")
          : undefined;
        const body = read_optional_string(opts.body);

        return this.context.network.fetch({
          url,
          method,
          headers,
          body,
        });
      }
      default:
        throw new Error(`Unknown network action: ${action}`);
    }
  }
  private async handle_export(
    plugin_id: string,
    action: string,
    params: RpcParams,
  ) {
    this.require_permission(plugin_id, "export:save");

    if (!this.context.export) {
      throw new Error("Export backend not initialized");
    }

    switch (action) {
      case "save_binary": {
        const data = params[0];
        if (!Array.isArray(data)) {
          throw new Error("Invalid data: expected number array");
        }
        const default_filename = read_param_string(
          params,
          1,
          "default filename",
        );
        const filters = params[2] as
          | { name: string; extensions: string[] }[]
          | undefined;
        return this.context.export.save_binary(
          data as number[],
          default_filename,
          filters,
        );
      }
      default:
        throw new Error(`Unknown export action: ${action}`);
    }
  }

  private async handle_actions(
    plugin_id: string,
    action: string,
    params: RpcParams,
  ) {
    this.require_permission(plugin_id, "actions:execute");

    if (!this.context.actions) {
      throw new Error("Actions backend not initialized");
    }

    switch (action) {
      case "list":
        return this.context.actions.list();
      case "available":
        return this.context.actions.available();
      case "execute": {
        const action_id = read_param_string(params, 0, "action id");
        const args = Array.isArray(params[1]) ? (params[1] as unknown[]) : [];
        await this.context.actions.execute(action_id, args);
        return { success: true };
      }
      default:
        throw new Error(`Unknown actions action: ${action}`);
    }
  }

  allow_plugin_work(plugin_id: string) {
    this.unloaded_plugins.delete(plugin_id);
  }

  stop_plugin_work(plugin_id: string) {
    for (const call of this.ai_calls.get(plugin_id) ?? []) call.abort();
    this.stop_sidecars(plugin_id);
  }

  // Returns before the servers have stopped: a stop can take seconds, and an
  // unload must not wait for it. The iframe of the plugin outlives the start of
  // the unload, so no server and no AI run can start until the next load.
  stop_sidecars(plugin_id: string) {
    this.unloaded_plugins.add(plugin_id);
    const server_ids = this.sidecar_servers.get(plugin_id) ?? [];
    this.sidecar_servers.delete(plugin_id);
    for (const server_id of server_ids) void this.stop_sidecar(server_id);
  }

  private async stop_sidecar(server_id: string) {
    try {
      await this.context.sidecar?.stop(server_id);
    } catch (error) {
      log.warn("Failed to stop a plugin sidecar", { server_id, error });
    }
  }

  private track_sidecar(plugin_id: string, server_id: string): Set<string> {
    const servers = this.sidecar_servers.get(plugin_id) ?? new Set<string>();
    servers.add(server_id);
    this.sidecar_servers.set(plugin_id, servers);
    return servers;
  }

  private async handle_sidecar(
    plugin_id: string,
    action: string,
    params: RpcParams,
  ): Promise<unknown> {
    this.require_permission(plugin_id, "sidecar:access");

    if (!this.context.sidecar) {
      throw new Error("Sidecar backend not initialized");
    }

    const namespace_server_id = (user_id: string) => `${plugin_id}:${user_id}`;

    switch (action) {
      case "start": {
        if (this.unloaded_plugins.has(plugin_id)) {
          throw new Error(
            `sidecar.start is refused: ${plugin_id} is not loaded`,
          );
        }
        const server_id = namespace_server_id(
          read_param_string(params, 0, "server id"),
        );
        const binary = read_param_string(params, 1, "binary path");
        const args = Array.isArray(params[2])
          ? read_string_array(params[2], "args")
          : [];
        const env_vars = params[3]
          ? read_string_record(params[3], "env vars")
          : {};
        const working_dir = read_optional_string(params[4]);
        const servers = this.track_sidecar(plugin_id, server_id);
        await this.context.sidecar.start(
          server_id,
          binary,
          args,
          env_vars,
          working_dir,
        );
        // The stop of an unload can reach the backend before this start does.
        if (this.sidecar_servers.get(plugin_id) !== servers) {
          await this.stop_sidecar(server_id);
          throw new Error(`${plugin_id} was unloaded during sidecar.start`);
        }
        return { success: true };
      }
      case "stop": {
        const server_id = namespace_server_id(
          read_param_string(params, 0, "server id"),
        );
        this.sidecar_servers.get(plugin_id)?.delete(server_id);
        await this.context.sidecar.stop(server_id);
        return { success: true };
      }
      case "call_tool": {
        const server_id = read_param_string(params, 0, "server id");
        const tool_name = read_param_string(params, 1, "tool name");
        const tool_args =
          params[2] !== undefined
            ? (read_record(params[2], "tool arguments") as Record<
                string,
                unknown
              >)
            : undefined;
        return this.context.sidecar.call_tool(
          namespace_server_id(server_id),
          tool_name,
          tool_args,
        );
      }
      case "status": {
        const server_id = read_param_string(params, 0, "server id");
        return this.context.sidecar.status(namespace_server_id(server_id));
      }
      default:
        throw new Error(`Unknown sidecar action: ${action}`);
    }
  }

  private async handle_render(
    _plugin_id: string,
    action: string,
    params: RpcParams,
  ) {
    switch (action) {
      case "mermaid": {
        const code = read_param_string(params, 0, "mermaid code");
        const theme_param =
          typeof params[1] === "string" ? params[1] : undefined;
        const mermaid = await import("mermaid");
        const theme =
          theme_param === "dark"
            ? "dark"
            : theme_param === "default"
              ? "default"
              : document.documentElement.getAttribute("data-color-scheme") ===
                  "dark"
                ? "dark"
                : "default";
        mermaid.default.initialize({
          startOnLoad: false,
          theme,
          securityLevel: "strict",
        });
        await mermaid.default.parse(code);
        const id = `plugin-mermaid-${String(Date.now())}`;
        const { svg } = await mermaid.default.render(id, code);
        try {
          const { rasterize_svg_to_png } =
            await import("$lib/shared/domain/svg_rasterizer");
          const png = await rasterize_svg_to_png(svg);
          return { svg, png };
        } catch {
          return { svg };
        }
      }
      default:
        throw new Error(`Unknown render action: ${action}`);
    }
  }
}

function extract_origin(url: string): string | null {
  try {
    const parsed = new URL(url);
    return parsed.origin;
  } catch {
    return null;
  }
}

function read_string_record(
  value: unknown,
  label: string,
): Record<string, string> {
  const record = read_record(value, label);
  const result: Record<string, string> = {};
  for (const [k, v] of Object.entries(record)) {
    if (typeof v !== "string") {
      throw new Error(`Invalid ${label}.${k}: expected string`);
    }
    result[k] = v;
  }
  return result;
}

const VALID_SEVERITIES = new Set<DiagnosticSeverity>([
  "error",
  "warning",
  "info",
  "hint",
]);

function read_plugin_diagnostic(
  input: unknown,
  source_id: string,
  index: number,
): Diagnostic {
  const label = `diagnostics[${String(index)}]`;
  const record = read_record(input, label);
  const severity = read_string(
    record.severity,
    `${label}.severity`,
  ) as DiagnosticSeverity;
  if (!VALID_SEVERITIES.has(severity)) {
    throw new Error(`Invalid ${label}.severity: ${severity}`);
  }
  return {
    source: source_id as Diagnostic["source"],
    line: read_number(record.line, `${label}.line`),
    column: read_number(record.column, `${label}.column`),
    end_line: read_number(record.end_line, `${label}.end_line`),
    end_column: read_number(record.end_column, `${label}.end_column`),
    severity,
    message: read_string(record.message, `${label}.message`),
    rule_id: read_optional_string(record.rule_id) ?? null,
    fixable: record.fixable === true,
  };
}
