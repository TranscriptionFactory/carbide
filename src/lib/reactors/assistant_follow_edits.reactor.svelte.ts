import { untrack } from "svelte";
import type { ActionRegistry } from "$lib/app/action_registry/action_registry";
import { ACTION_IDS } from "$lib/app/action_registry/action_ids";
import {
  EditFollower,
  last_edited_note,
  type AssistantChatStore,
} from "$lib/features/assistant";
import type { TabStore } from "$lib/features/tab";
import type { VaultStore } from "$lib/features/vault";
import { hold_focus } from "$lib/shared/utils/hold_focus";

// The editor can mount, and take the focus, after the note is open.
const FOCUS_HOLD_MS = 1000;

function is_writing_in_editor(): boolean {
  const { activeElement } = document;
  return Boolean(activeElement?.closest(".ProseMirror, .cm-editor"));
}

export function create_assistant_follow_edits_reactor(
  chat_store: AssistantChatStore,
  tab_store: TabStore,
  vault_store: VaultStore,
  action_registry: ActionRegistry,
): () => void {
  let release_focus: (() => void) | null = null;
  let release_timer: ReturnType<typeof setTimeout> | undefined;

  function let_focus_go() {
    clearTimeout(release_timer);
    release_focus?.();
    release_focus = null;
  }

  function open_note(note_path: string): Promise<void> {
    let_focus_go();
    release_focus = hold_focus();
    return action_registry
      .execute(ACTION_IDS.note_open, note_path)
      .finally(() => {
        release_timer = setTimeout(let_focus_go, FOCUS_HOLD_MS);
      });
  }

  const follower = new EditFollower({
    open_note,
    shown_notes: () =>
      [tab_store.active_tab, tab_store.secondary_tab].flatMap((tab) =>
        tab?.kind === "note" ? [String(tab.note_path)] : [],
      ),
    is_user_writing: is_writing_in_editor,
  });

  const stop = $effect.root(() => {
    $effect(() => {
      if (!chat_store.follow_edits) {
        follower.forget();
        return;
      }
      const { streaming_id } = chat_store;
      if (streaming_id === null) return;
      const events = chat_store.messages.find(
        ({ id }) => id === streaming_id,
      )?.tool_events;
      const edit = last_edited_note(
        events ?? [],
        String(vault_store.vault?.path ?? ""),
      );
      if (!edit) return;
      // The tabs that the follower reads must not start this effect again.
      untrack(() => void follower.follow(streaming_id, edit));
    });
  });

  return () => {
    stop();
    let_focus_go();
  };
}
