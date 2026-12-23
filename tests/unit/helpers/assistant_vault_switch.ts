import { flushSync } from "svelte";
import type { AssistantSession } from "$lib/features/assistant";
import { to_assistant_session_summary } from "$lib/features/assistant/types/session";
import { create_assistant_sessions_load_reactor } from "$lib/reactors/assistant_sessions_load.reactor.svelte";
import type { VaultId } from "$lib/shared/types/ids";
import { create_test_vault } from "./test_fixtures";
import {
  settle,
  type create_assistant_run_harness,
} from "./assistant_run_harness";

type Harness = ReturnType<typeof create_assistant_run_harness>;

// The real load reactor over sessions kept for each vault, so a switch empties
// the stores and fills them again in the order of the app.
export async function with_vault_switching(
  h: Harness,
  saved: Record<string, AssistantSession[]> = {},
) {
  let list_gate: Promise<void> = Promise.resolve();
  h.save_session.mockImplementation((vault_id, session) => {
    saved[vault_id] = [
      session,
      ...(saved[vault_id] ?? []).filter((s) => s.id !== session.id),
    ];
    return Promise.resolve();
  });
  const session_service = {
    ...h.session_service,
    list_sessions: async (vault_id: string) => {
      await list_gate;
      return (saved[vault_id] ?? []).map(to_assistant_session_summary);
    },
  };
  h.session_service.load_session.mockImplementation(((
    vault_id: string,
    id: string,
  ) =>
    Promise.resolve(
      saved[vault_id]?.find((s) => s.id === id) ?? null,
    )) as never);

  const stop_reactor = create_assistant_sessions_load_reactor(
    h.sessions,
    h.chat,
    session_service as never,
    h.vault,
    h.ui,
    h.kernel,
  );
  flushSync();
  await settle();

  function open_vault(id: string) {
    h.vault.set_vault(
      create_test_vault({ id: id as VaultId, path: `/test/${id}` as never }),
    );
    flushSync();
  }

  return {
    saved,
    stop_reactor,
    open_vault,
    async switch_vault(id: string) {
      open_vault(id);
      await settle();
    },
    // The next vault is open, and its chats have not replaced these.
    hold_next_list(): () => void {
      let release!: () => void;
      list_gate = new Promise((resolve) => {
        release = resolve;
      });
      return release;
    },
  };
}
