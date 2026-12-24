import type { VaultStore } from "$lib/features/vault";
import type {
  AssistantProposalStore,
  Proposal,
  ProposalPersistenceService,
} from "$lib/features/assistant";
import {
  create_storage_problem_notice,
  DamagedFileError,
  load_assistant_proposals,
} from "$lib/features/assistant";
import { create_persisted_snapshot_controller } from "$lib/reactors/persisted_snapshot";

const PROPOSALS_PERSIST_DELAY_MS = 400;
const STORAGE_RETRY_DELAY_MS = 30_000;

type ProposalsSnapshot = {
  vault_id: string;
  reviewable: Proposal[];
};

// ONE reactor owns both load and save: the save effect is gated on
// hydrated_vault_id, and two separate reactors could not order that guard —
// a save racing an unfinished load would clobber the file with an empty
// store.
//
// Two save tiers: a NEW reviewable id persists immediately (agent-turn rollback
// makes the proposal the only copy of the turn's work, so a crash inside a
// debounce window would lose it); status flips and hunk toggles are review
// churn and debounce.
export function create_assistant_proposals_sync_reactor(
  proposals: AssistantProposalStore,
  persistence: ProposalPersistenceService,
  vault_store: VaultStore,
): () => void {
  let loading_vault_id: string | null = null;
  let hydrated_vault_id: string | null = null;
  let known_ids = new Set<string>();
  let load_generation = 0;
  let load_retry: ReturnType<typeof setTimeout> | null = null;
  const notice = create_storage_problem_notice("proposed edits");

  const persist = create_persisted_snapshot_controller<ProposalsSnapshot>({
    delay_ms: PROPOSALS_PERSIST_DELAY_MS,
    // Dedup key, not the payload: everything on a proposal except its
    // review state, hunk selection and paths is immutable per id (the store only
    // ever changes those, and a hunk header holds the destination of a rename), so
    // these fields identify the persisted content without serializing every diff
    // line on each store change.
    serialize: ({ reviewable }) =>
      JSON.stringify(
        reviewable.map((p) => [
          p.id,
          p.target,
          p.status,
          p.stale_reason,
          p.conflict,
          p.hunks.map((h) => [h.header, h.selected]),
        ]),
      ),
    save: ({ vault_id, reviewable }) =>
      persistence.save_pending(vault_id, reviewable).then((outcome) => {
        notice.recovered("save", vault_id);
        if (outcome === "joined") load_joined_file(vault_id);
      }),
    retry: {
      delay_ms: STORAGE_RETRY_DELAY_MS,
      on_error: ({ vault_id }, error) => {
        notice.failed("save", vault_id, error);
      },
    },
  });

  function cancel_load() {
    load_generation += 1;
    if (load_retry) clearTimeout(load_retry);
    load_retry = null;
  }

  // The file holds more than the store. A save that waits has only the store's
  // part, so it is dropped, and the load saves the joined queue.
  function load_joined_file(vault_id: string) {
    if (vault_id !== hydrated_vault_id) return;
    hydrated_vault_id = null;
    persist.clear_pending();
    load(vault_id, true);
  }

  function finish_load(
    vault_id: string,
    loaded: Proposal[],
    must_save: boolean,
  ) {
    hydrated_vault_id = vault_id;
    known_ids = new Set(loaded.map((p) => p.id));
    const reviewable = proposals.reviewable;
    const has_early = reviewable.some((p) => !known_ids.has(p.id));
    if ((must_save || has_early) && vault_store.is_vault_mode) {
      save_reviewable(vault_id, reviewable);
    }
  }

  // A file that cannot be read keeps the vault unhydrated, so no save replaces
  // it. A damaged file already has a copy and a valid file in its place, so the
  // next load reads what is left.
  function load(vault_id: string, must_save = false) {
    const generation = load_generation;
    const is_current = () => load_generation === generation;
    load_assistant_proposals(proposals, persistence, vault_id, is_current).then(
      (loaded) => {
        notice.recovered("read", vault_id);
        if (is_current()) finish_load(vault_id, loaded, must_save);
      },
      (error: unknown) => {
        notice.failed("read", vault_id, error);
        if (!is_current()) return;
        if (error instanceof DamagedFileError) {
          load(vault_id, must_save);
          return;
        }
        load_retry = setTimeout(() => {
          load(vault_id, must_save);
        }, STORAGE_RETRY_DELAY_MS);
      },
    );
  }

  function save_reviewable(vault_id: string, reviewable: Proposal[]) {
    const has_new = reviewable.some((p) => !known_ids.has(p.id));
    known_ids = new Set(reviewable.map((p) => p.id));
    const snapshot: ProposalsSnapshot = { vault_id, reviewable };
    if (has_new) {
      persist.persist_now(snapshot);
    } else {
      persist.schedule(snapshot);
    }
  }

  return $effect.root(() => {
    $effect(() => {
      const vault_id = vault_store.active_vault_id;
      if (vault_id === loading_vault_id) return;
      // Vault switch: flush the outgoing vault's pending write while the
      // store still holds its proposals, then clear before the new load.
      persist.flush_pending();
      persist.reset_saved();
      cancel_load();
      loading_vault_id = vault_id;
      hydrated_vault_id = null;
      known_ids = new Set();
      proposals.hydrate([]);
      if (!vault_id) return;
      load(vault_id);
    });

    $effect(() => {
      const reviewable = proposals.reviewable;
      const vault_id = vault_store.active_vault_id;
      const is_vault_mode = vault_store.is_vault_mode;
      // hydrated gate = the empty-store-clobber guard: before the load
      // resolves, the store is empty and a save would erase the file.
      if (!vault_id || vault_id !== hydrated_vault_id) return;
      // Browse mode rejects `.carbide/` writes; don't queue what cannot land.
      if (!is_vault_mode) return;
      save_reviewable(vault_id, reviewable);
    });

    return () => {
      cancel_load();
      persist.flush_pending();
    };
  });
}
