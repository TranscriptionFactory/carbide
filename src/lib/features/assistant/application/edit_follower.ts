import type { EditedNote } from "$lib/features/assistant/domain/last_edited_note";
import { paths_equal_ignore_case } from "$lib/shared/utils/path";

export type EditFollowerDeps = {
  open_note: (note_path: string) => Promise<void>;
  // The notes that the panes show now.
  shown_notes: () => string[];
  is_user_writing: () => boolean;
};

type FollowedTurn = {
  handled_edit: string | null;
  note_path: string | null;
  has_yielded: boolean;
};

// Shows the notes of a turn one after the other. It yields for the rest of the
// turn when the user leaves the note that it opened.
export class EditFollower {
  private readonly turns = new Map<string, FollowedTurn>();
  private waiting: { turn_id: string; edit: EditedNote } | null = null;
  private is_opening = false;

  constructor(private readonly deps: EditFollowerDeps) {}

  // An edit that arrives while a note opens takes the place of the one before.
  async follow(turn_id: string, edit: EditedNote): Promise<void> {
    this.waiting = { turn_id, edit };
    if (this.is_opening) return;
    this.is_opening = true;
    try {
      while (this.waiting) {
        const next: { turn_id: string; edit: EditedNote } = this.waiting;
        this.waiting = null;
        await this.show(this.turn(next.turn_id), next.edit);
      }
    } finally {
      this.is_opening = false;
    }
  }

  forget(): void {
    this.turns.clear();
    this.waiting = null;
  }

  private turn(turn_id: string): FollowedTurn {
    const known = this.turns.get(turn_id);
    if (known) return known;
    const turn = { handled_edit: null, note_path: null, has_yielded: false };
    this.turns.set(turn_id, turn);
    return turn;
  }

  private async show(turn: FollowedTurn, edit: EditedNote): Promise<void> {
    if (turn.has_yielded || turn.handled_edit === edit.edit_id) return;
    turn.handled_edit = edit.edit_id;
    if (turn.note_path !== null && !this.is_shown(turn.note_path)) {
      turn.has_yielded = true;
      return;
    }
    if (!this.is_shown(edit.note_path)) {
      if (this.deps.is_user_writing()) return;
      await this.deps.open_note(edit.note_path);
    }
    if (this.is_shown(edit.note_path)) turn.note_path = edit.note_path;
    else turn.has_yielded = true;
  }

  private is_shown(note_path: string): boolean {
    return this.deps
      .shown_notes()
      .some((shown) => paths_equal_ignore_case(shown, note_path));
  }
}
