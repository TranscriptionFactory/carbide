type WaitingRun = {
  vault_id: string;
  session_id: string;
  admit: (is_admitted: boolean) => void;
};

// An agent run rolls the notes it wrote back to its own checkpoint, so two runs
// in one vault would each take the other's edits for their own. One run at a
// time holds a vault; the others wait in the order they came.
export class AgentRunQueue {
  private readonly held_vaults = new Set<string>();
  private waiting: WaitingRun[] = [];

  is_held(vault_id: string): boolean {
    return this.held_vaults.has(vault_id);
  }

  // True once the run holds the vault, false when its wait was stopped. A run
  // that got true must call release.
  enter(vault_id: string, session_id: string): Promise<boolean> {
    if (!this.is_held(vault_id)) {
      this.held_vaults.add(vault_id);
      return Promise.resolve(true);
    }
    return new Promise((admit) => {
      this.waiting.push({ vault_id, session_id, admit });
    });
  }

  release(vault_id: string): void {
    const next = this.waiting.find((run) => run.vault_id === vault_id);
    if (!next) {
      this.held_vaults.delete(vault_id);
      return;
    }
    this.waiting = this.waiting.filter((run) => run !== next);
    next.admit(true);
  }

  stop_waiting(session_id: string): void {
    const stopped = this.waiting.filter((run) => run.session_id === session_id);
    this.waiting = this.waiting.filter((run) => run.session_id !== session_id);
    for (const run of stopped) run.admit(false);
  }
}
