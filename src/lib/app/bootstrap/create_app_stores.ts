import { VaultStore } from "$lib/features/vault";
import { NotesStore } from "$lib/features/note";
import { EditorStore } from "$lib/features/editor";
import { UIStore } from "$lib/app/orchestration/ui_store.svelte";
import { OpStore } from "$lib/app/orchestration/op_store.svelte";
import { SearchStore } from "$lib/features/search";
import { TabStore } from "$lib/features/tab";
import { GitStore } from "$lib/features/git";
import { LinksStore } from "$lib/features/links";
import { NotificationStore } from "$lib/features/notification";
import { OutlineStore } from "$lib/features/outline";
import { TerminalStore } from "$lib/features/terminal";
import { DocumentStore } from "$lib/features/document";
import { GraphStore } from "$lib/features/graph";
import { BasesStore, BaseCountsStore } from "$lib/features/bases";
import { TypesStore } from "$lib/features/types";
import { RecentsStore } from "$lib/features/folder";
import { DailyNotesStore } from "$lib/features/daily_notes";
import { TaskStore } from "$lib/features/task";
import {
  PluginStore,
  PluginSettingsStore,
  PluginMarketplaceStore,
} from "$lib/features/plugin";
import { CanvasStore } from "$lib/features/canvas";
import { TagStore } from "$lib/features/tags";
import { LintStore, LogStore } from "$lib/features/lint";
import { MarkdownLspStore } from "$lib/features/markdown_lsp";
import { LspStore } from "$lib/features/lsp";
import { DiagnosticsStore } from "$lib/features/diagnostics";
import { MetadataStore } from "$lib/features/metadata";
import { ToolchainStore } from "$lib/features/toolchain";
import { CodeLspStore } from "$lib/features/code_lsp";
import { QueryStore } from "$lib/features/query";
import { ParsedNoteCache } from "$lib/features/note";
import { ReferenceStore } from "$lib/features/reference";
import { VimNavStore } from "$lib/features/vim_nav";
import { McpStore } from "$lib/features/mcp";
import { SmartLinksStore } from "$lib/features/smart_links";
import { SearchGraphStore } from "$lib/features/graph";
import {
  AssistantChatStore,
  AssistantProposalStore,
  AssistantNoticeStore,
  AssistantRunStore,
  AssistantSessionStore,
  AssistantUnattendedStore,
} from "$lib/features/assistant";
// STT removed — archived on archive/stt-main
// import { SttStore } from "$lib/features/stt";

export type AppStores = {
  vault: VaultStore;
  notes: NotesStore;
  editor: EditorStore;
  ui: UIStore;
  op: OpStore;
  search: SearchStore;
  tab: TabStore;
  git: GitStore;
  links: LinksStore;
  outline: OutlineStore;
  notification: NotificationStore;
  terminal: TerminalStore;
  document: DocumentStore;
  graph: GraphStore;
  bases: BasesStore;
  bases_counts: BaseCountsStore;
  types: TypesStore;
  recents: RecentsStore;
  daily_notes: DailyNotesStore;
  task: TaskStore;
  plugin: PluginStore;
  plugin_settings: PluginSettingsStore;
  plugin_marketplace: PluginMarketplaceStore;
  canvas: CanvasStore;
  tag: TagStore;
  lint: LintStore;
  log: LogStore;
  markdown_lsp: MarkdownLspStore;
  lsp: LspStore;
  diagnostics: DiagnosticsStore;
  metadata: MetadataStore;
  toolchain: ToolchainStore;
  code_lsp: CodeLspStore;
  query: QueryStore;
  parsed_note_cache: ParsedNoteCache;
  reference: ReferenceStore;
  vim_nav: VimNavStore;
  mcp: McpStore;
  smart_links: SmartLinksStore;
  search_graph: SearchGraphStore;
  assistant_chat: AssistantChatStore;
  assistant_runs: AssistantRunStore;
  assistant_sessions: AssistantSessionStore;
  assistant_proposals: AssistantProposalStore;
  assistant_notices: AssistantNoticeStore;
  assistant_unattended: AssistantUnattendedStore;
  // stt: SttStore;
};

export function create_app_stores(): AppStores {
  // I4: one session store behind every conversational surface. RagStore holds
  // no sessions of its own, so it is handed this rather than owning one.
  const assistant_sessions = new AssistantSessionStore();

  return {
    vault: new VaultStore(),
    notes: new NotesStore(),
    editor: new EditorStore(),
    ui: new UIStore(),
    op: new OpStore(),
    search: new SearchStore(),
    tab: new TabStore(),
    git: new GitStore(),
    links: new LinksStore(),
    outline: new OutlineStore(),
    notification: new NotificationStore(),
    terminal: new TerminalStore(),
    document: new DocumentStore(),
    graph: new GraphStore(),
    bases: new BasesStore(),
    bases_counts: new BaseCountsStore(),
    types: new TypesStore(),
    recents: new RecentsStore(),
    daily_notes: new DailyNotesStore(),
    task: new TaskStore(),
    plugin: new PluginStore(),
    plugin_settings: new PluginSettingsStore(),
    plugin_marketplace: new PluginMarketplaceStore(),
    canvas: new CanvasStore(),
    tag: new TagStore(),
    lint: new LintStore(),
    log: new LogStore(),
    markdown_lsp: new MarkdownLspStore(),
    lsp: new LspStore(),
    diagnostics: new DiagnosticsStore(),
    metadata: new MetadataStore(),
    toolchain: new ToolchainStore(),
    code_lsp: new CodeLspStore(),
    query: new QueryStore(),
    parsed_note_cache: new ParsedNoteCache(),
    reference: new ReferenceStore(),
    vim_nav: new VimNavStore(),
    mcp: new McpStore(),
    smart_links: new SmartLinksStore(),
    search_graph: new SearchGraphStore(),
    assistant_chat: new AssistantChatStore(assistant_sessions),
    assistant_runs: new AssistantRunStore(),
    assistant_sessions,
    assistant_proposals: new AssistantProposalStore(),
    assistant_notices: new AssistantNoticeStore(),
    assistant_unattended: new AssistantUnattendedStore(),
    // stt: new SttStore(),
  };
}
