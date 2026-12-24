import { ACTION_IDS } from "$lib/app/action_registry/action_ids";
import { toast } from "$lib/shared/ui/toast";
import { build_proposal } from "$lib/features/ai";
import { build_document_attachment } from "$lib/features/assistant/domain/document_attachment";
import { provider_for_chat } from "$lib/features/assistant/domain/chat_model";
import type { AiProviderConfig } from "$lib/shared/types/ai_provider_config";
import type { ActionRegistrationInput } from "$lib/app/action_registry/action_registration_input";
import type {
  AssistantDocumentPort,
  AssistantEditTarget,
} from "$lib/features/assistant";
import type { AssistantTurnTarget } from "$lib/features/assistant/types/session";
import type { AssistantChatStore } from "$lib/features/assistant/state/assistant_chat_store.svelte";
import type { AssistantProposalStore } from "$lib/features/assistant/state/assistant_proposal_store.svelte";
import type { AssistantKernelService } from "$lib/features/assistant/application/assistant_kernel_service";
import type { AssistantSessionService } from "$lib/features/assistant/application/assistant_session_service";
import type {
  DocumentEditService,
  EditOpenTabTarget,
} from "$lib/features/assistant/application/document_edit_service";
import type { Proposal } from "$lib/features/assistant/types/proposal";
// An edit is a turn of the same conversation, so it takes the same in-flight
// slot as ask.
import {
  claim_chat_turn,
  resolve_or_refuse,
} from "$lib/features/assistant/application/chat_actions";

function changed_hunk_count(proposal: Proposal): number {
  return proposal.hunks.filter((hunk) =>
    hunk.lines.some((line) => line.kind !== "context"),
  ).length;
}

// Pin 5: "edit the open tab". Two targets, one code path — documents (the
// unique AiStore capability being ported) and whole-note instruction edits.
// Selection editing does NOT live here; its successor is the inline menu.
export function register_assistant_edit_actions(
  input: ActionRegistrationInput & {
    chat_store: AssistantChatStore;
    assistant_proposals: AssistantProposalStore;
    assistant_kernel: AssistantKernelService;
    document_edit: DocumentEditService;
    session_service: AssistantSessionService;
    documents: AssistantDocumentPort;
    active_document_path: () => string | null;
  },
) {
  const {
    registry,
    stores,
    chat_store,
    assistant_proposals,
    assistant_kernel,
    document_edit,
    session_service,
    documents,
    active_document_path,
  } = input;

  function open_document(path: string): EditOpenTabTarget | null {
    const document = documents.read_document(path);
    return document ? { kind: "document", ...document } : null;
  }

  function open_note(): EditOpenTabTarget | null {
    const note = stores.editor.open_note;
    if (!note) return null;
    return {
      kind: "note",
      path: String(note.meta.path),
      title: String(note.meta.title || note.meta.name),
      content: note.markdown ?? "",
    };
  }

  function resolve_target(): EditOpenTabTarget | null {
    for (const path of [
      chat_store.attached_document?.path,
      active_document_path(),
    ]) {
      if (!path) continue;
      const document = open_document(path);
      if (document) return document;
    }
    return open_note();
  }

  // An edit that runs again belongs to the text it was asked for, not to the
  // tab that is open by then.
  function reopen_target(
    target: AssistantTurnTarget,
  ): EditOpenTabTarget | null {
    if (target.kind === "document") return open_document(target.path);
    const note = open_note();
    return note?.path === target.path ? note : null;
  }

  function persist_session(session_id: string, vault_id: string | null) {
    const session = chat_store.store.get_loaded(session_id);
    if (!vault_id || !session) return;
    void session_service.save_session(vault_id, session);
  }

  registry.register({
    id: ACTION_IDS.assistant_attach_document,
    label: "Attach Document to Chat",
    execute: (...args: unknown[]) => {
      const path =
        typeof args[0] === "string" && args[0]
          ? args[0]
          : active_document_path();
      if (!path) {
        toast.info("Open an editable document to attach it");
        return;
      }
      const target: AssistantEditTarget | null = documents.read_document(path);
      if (!target) {
        toast.info("Only open, editable documents can be attached");
        return;
      }
      const result = build_document_attachment(target);
      if (result.status === "too_large") {
        toast.error(
          `Document is too large to attach (${String(result.chars)} characters; limit ${String(result.max)})`,
        );
        return;
      }
      chat_store.attach_document(result.attachment);
    },
  });

  registry.register({
    id: ACTION_IDS.assistant_detach_document,
    label: "Detach Document from Chat",
    execute: () => {
      chat_store.detach_document();
    },
  });

  async function resolve_edit_provider(): Promise<AiProviderConfig | null> {
    const requested_id =
      chat_store.provider_id ||
      stores.ui.editor_settings.ai_default_provider_id;
    const provider = await assistant_kernel.resolve_provider(requested_id);
    if (provider) return provider_for_chat(provider, chat_store.model_choice);
    const check = await assistant_kernel.check_provider(requested_id);
    if (check.status === "missing") toast.error(check.reason);
    return null;
  }

  // Returns the chat of an edit that completed, or null: a failed or a stopped
  // edit is not consent to send what waited. A rerun names its target and never
  // came from the composer, so its text has nothing to go back to.
  async function run_edit(
    instructions: string,
    rerun_target: AssistantTurnTarget | null,
  ): Promise<string | null> {
    const typed = rerun_target ? null : instructions;
    const claim = claim_chat_turn(chat_store, stores);
    if (!claim) {
      if (typed !== null) chat_store.restore_to_composer(typed);
      return null;
    }

    const provider = await resolve_or_refuse(
      claim,
      typed,
      resolve_edit_provider(),
    );
    if (!provider || !claim.is_current()) {
      claim.refuse(typed);
      return null;
    }

    const target = rerun_target
      ? reopen_target(rerun_target)
      : resolve_target();
    if (!target) {
      toast.info(
        rerun_target
          ? `Open ${rerun_target.title} to run this edit again`
          : "Open a note or an editable document to edit it",
      );
      claim.refuse(typed);
      return null;
    }

    if (rerun_target) chat_store.drop_last_reply();
    const { kind, path, title } = target;
    const turn = claim.begin(typed, {
      kind: "edit",
      target: { kind, path, title },
    });
    if (!turn) return null;
    const { session_id, op_key } = turn;
    // The target and its text belong to the vault the edit started in.
    const is_live = () =>
      turn.is_live() && stores.vault.active_vault_id === claim.vault_id;
    chat_store.set_loading_stage("generating", session_id);

    let completed = false;
    const complete = (reply: string) => {
      completed = true;
      chat_store.add_assistant_message(reply, [], session_id, {
        ...chat_store.turn_duration(session_id),
        ...(run_id === null ? {} : { run_id }),
      });
      chat_store.finish_streaming(session_id);
      stores.op.succeed(op_key);
    };
    const fail = (message: string, detail?: string) => {
      chat_store.fail_streaming(message, detail, session_id);
      stores.op.fail(op_key, message);
    };

    let run_id: string | null = null;
    try {
      const result = await document_edit.edit({
        provider_config: provider,
        target,
        instructions,
        on_run_started: (handle) => {
          run_id = handle.id;
          turn.on_run_started(handle);
        },
      });
      if (!is_live()) {
        stores.op.reset(op_key);
        return null;
      }

      switch (result.status) {
        case "error":
          fail(result.message, result.detail);
          break;
        case "stopped":
          chat_store.finish_streaming(session_id);
          stores.op.succeed(op_key);
          break;
        case "no_edits":
          complete(`No changes to ${title} were proposed.\n\n${result.reply}`);
          break;
        case "empty":
          complete(
            "The provider returned nothing to apply, so no changes were proposed.",
          );
          break;
        case "done":
          complete(propose(target, result.draft, { session_id, run_id }));
          break;
      }
    } catch (err) {
      if (!is_live()) {
        stores.op.reset(op_key);
        return null;
      }
      fail(err instanceof Error ? err.message : String(err));
    }
    const continues = completed && !chat_store.is_stop_requested(session_id);
    chat_store.end_turn(session_id);
    persist_session(session_id, claim.vault_id);
    return continues ? session_id : null;
  }

  // NEVER auto-accepts (I5 two-acts): the diff lands in the review queue; the
  // transcript only gets the completion message this returns.
  function propose(
    target: EditOpenTabTarget,
    draft_text: string,
    origin: { session_id: string; run_id: string | null },
  ): string {
    const proposal = build_proposal({
      target:
        target.kind === "document"
          ? { kind: "document", file_path: target.path }
          : { kind: "note", note_path: target.path },
      original_text: target.content,
      draft_text,
      span: "full_note",
      origin,
    });
    const changes = changed_hunk_count(proposal);
    if (changes === 0) return `No changes to ${target.title} were proposed.`;
    assistant_proposals.add(proposal);
    return `Proposed ${String(changes)} change${changes === 1 ? "" : "s"} to ${target.title}.`;
  }

  registry.register({
    id: ACTION_IDS.assistant_edit_open_tab,
    label: "Edit the Open Tab",
    execute: async (...args: unknown[]) => {
      const instructions = typeof args[0] === "string" ? args[0].trim() : "";
      if (!instructions) return;
      const rerun_target = (args[1] ?? null) as AssistantTurnTarget | null;
      if (!stores.ui.editor_settings.ai_enabled) {
        toast.info("AI Assistant is disabled in settings");
        if (!rerun_target) chat_store.restore_to_composer(instructions);
        return;
      }
      const completed_in = await run_edit(instructions, rerun_target);
      if (completed_in === null || completed_in !== chat_store.active_id)
        return;
      if (chat_store.queued_prompts.length === 0) return;
      await registry.execute(ACTION_IDS.rag_send_queued_prompts);
    },
  });
}
