import {
  read_stored,
  to_stored,
} from "$lib/features/assistant/domain/proposal_storage";
import type {
  ProposalPersistencePort,
  ProposalSaveOutcome,
} from "$lib/features/assistant/ports";
import type { Proposal } from "$lib/features/assistant/types/proposal";

// Both directions reject on a storage failure. The caller must know: a queue
// that was not read must not be saved over, and a queue that was not saved is
// still the only copy.
export class ProposalPersistenceService {
  constructor(
    private readonly port: ProposalPersistencePort,
    private readonly now_ms: () => number = () => Date.now(),
  ) {}

  // Rejects with a DamagedFileError after a file with invalid content was set
  // aside. The next load is then valid.
  async load_pending(vault_id: string): Promise<Proposal[]> {
    const { proposals, has_invalid } = read_stored(
      await this.port.load_proposals(vault_id),
    );
    if (!has_invalid) return proposals;
    return this.port.set_aside_proposals(
      vault_id,
      to_stored(proposals, this.now_ms()),
    );
  }

  async save_pending(
    vault_id: string,
    proposals: readonly Proposal[],
  ): Promise<ProposalSaveOutcome> {
    return this.port.save_proposals(
      vault_id,
      to_stored(proposals, this.now_ms()),
    );
  }
}
