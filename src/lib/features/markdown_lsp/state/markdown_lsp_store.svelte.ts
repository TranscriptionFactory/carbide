import type {
  IweActionInfo,
  IweConfigReview,
  MarkdownLspCapabilities,
  MarkdownLspCodeAction,
  MarkdownLspCompletionItem,
  MarkdownLspDocumentSymbol,
  MarkdownLspHoverResult,
  MarkdownLspInlayHint,
  MarkdownLspLocation,
  MarkdownLspProvider,
  MarkdownLspServerCapabilities,
  MarkdownLspStatus,
  MarkdownLspSymbol,
} from "$lib/features/markdown_lsp/types";
import { markdown_lsp_capabilities } from "$lib/features/markdown_lsp/types";

export class MarkdownLspStore {
  status = $state<MarkdownLspStatus>("stopped");
  last_hover = $state<MarkdownLspHoverResult | null>(null);
  references = $state<MarkdownLspLocation[]>([]);
  code_actions = $state<MarkdownLspCodeAction[]>([]);
  symbols = $state<MarkdownLspSymbol[]>([]);
  completions = $state<MarkdownLspCompletionItem[]>([]);
  inlay_hints = $state<MarkdownLspInlayHint[]>([]);
  document_symbols = $state<MarkdownLspDocumentSymbol[]>([]);
  completion_trigger_characters = $state<string[]>([]);
  transform_actions = $state<IweActionInfo[]>([]);
  effective_provider = $state<MarkdownLspProvider | null>(null);
  server_capabilities = $state<MarkdownLspServerCapabilities | null>(null);
  loading = $state(false);
  iwe_config_review = $state<IweConfigReview | null>(null);
  iwe_approval_vault_id = $state<string | null>(null);
  awaiting_iwe_approval = $derived(this.iwe_approval_vault_id !== null);

  is_running = $derived(this.status === "running");
  capabilities = $derived<MarkdownLspCapabilities | null>(
    this.server_capabilities && this.effective_provider
      ? markdown_lsp_capabilities(
          this.server_capabilities,
          this.effective_provider,
        )
      : null,
  );

  set_status(status: MarkdownLspStatus) {
    this.status = status;
  }

  set_hover(result: MarkdownLspHoverResult | null) {
    this.last_hover = result;
  }

  set_references(refs: MarkdownLspLocation[]) {
    this.references = refs;
  }

  set_code_actions(actions: MarkdownLspCodeAction[]) {
    this.code_actions = actions;
  }

  set_symbols(symbols: MarkdownLspSymbol[]) {
    this.symbols = symbols;
  }

  set_completions(items: MarkdownLspCompletionItem[]) {
    this.completions = items;
  }

  set_inlay_hints(hints: MarkdownLspInlayHint[]) {
    this.inlay_hints = hints;
  }

  set_document_symbols(symbols: MarkdownLspDocumentSymbol[]) {
    this.document_symbols = symbols;
  }

  set_completion_trigger_characters(chars: string[]) {
    this.completion_trigger_characters = chars;
  }

  set_transform_actions(actions: IweActionInfo[]) {
    this.transform_actions = actions;
  }

  set_effective_provider(provider: MarkdownLspProvider | null) {
    this.effective_provider = provider;
  }

  set_server_capabilities(caps: MarkdownLspServerCapabilities | null) {
    this.server_capabilities = caps;
  }

  set_loading(loading: boolean) {
    this.loading = loading;
  }

  ask_iwe_approval(review: IweConfigReview, vault_id: string) {
    this.iwe_config_review = review;
    this.iwe_approval_vault_id = vault_id;
  }

  close_iwe_config_review() {
    this.iwe_config_review = null;
  }

  clear_iwe_approval() {
    this.iwe_config_review = null;
    this.iwe_approval_vault_id = null;
  }

  reset() {
    this.clear_iwe_approval();
    this.status = "stopped";
    this.last_hover = null;
    this.references = [];
    this.code_actions = [];
    this.symbols = [];
    this.completions = [];
    this.completion_trigger_characters = [];
    this.inlay_hints = [];
    this.document_symbols = [];
    this.transform_actions = [];
    this.effective_provider = null;
    this.server_capabilities = null;
    this.loading = false;
  }
}
