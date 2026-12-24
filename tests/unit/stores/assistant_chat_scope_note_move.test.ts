import { describe, expect, it } from "vitest";
import {
  AssistantChatStore,
  AssistantSessionStore,
} from "$lib/features/assistant";
import { make_session } from "../helpers/assistant_session_fixtures";

const DRAFT = "draft:1797995357163:Untitled-1";
const SAVED = "notes/lamps.md";

function create_store() {
  const sessions = new AssistantSessionStore();
  sessions.hydrate_summaries([], "vault-a");
  return { sessions, store: new AssistantChatStore(sessions) };
}

describe("a scoped note that gets a new path", () => {
  it("keeps its place in the scope of a chat with no session", () => {
    const { store } = create_store();
    store.set_scope({ notes: ["a.md", DRAFT], tags: ["x"] });

    expect(store.move_scope_paths([{ from: DRAFT, to: SAVED }])).toEqual([]);

    expect(store.scope).toEqual({ notes: ["a.md", SAVED], tags: ["x"] });
  });

  it("moves in the open chat and in every other loaded chat", () => {
    const { store, sessions } = create_store();
    store.set_scope({ notes: [DRAFT] });
    store.add_user_message("first");
    const first = store.active_id ?? "";
    store.start_new_session();
    store.add_user_message("second");
    const second = store.active_id ?? "";
    store.start_new_session();
    store.set_scope({ notes: ["other.md"] });
    store.add_user_message("third");

    const changed = store.move_scope_paths([{ from: DRAFT, to: SAVED }]);

    expect(changed.sort()).toEqual([first, second].sort());
    expect(sessions.get(first)?.scope.notes).toEqual([SAVED]);
    expect(sessions.get(second)?.scope.notes).toEqual([SAVED]);
    expect(store.scope).toEqual({ notes: ["other.md"] });
    store.switch_session(first);
    expect(store.scope.notes).toEqual([SAVED]);
  });

  it("is listed one time when the scope holds the new path already", () => {
    const { store } = create_store();
    store.set_scope({ notes: [SAVED, DRAFT] });

    store.move_scope_paths([{ from: DRAFT, to: SAVED }]);

    expect(store.scope.notes).toEqual([SAVED]);
  });

  it("does not name a chat whose body is not loaded", () => {
    const { store, sessions } = create_store();
    sessions.hydrate_summaries([make_session({ id: "stub" })], "vault-a");

    expect(store.move_scope_paths([{ from: DRAFT, to: SAVED }])).toEqual([]);
  });

  it("moves with its folder, and a folder with a longer name stays", () => {
    const { store } = create_store();
    store.set_scope({
      notes: ["notes/a.md", "notes/deep/b.md", "notes-2/c.md"],
      folders: ["notes", "notes/deep", "notes-2"],
    });

    store.move_scope_paths([{ from: "notes", to: "papers/notes" }]);

    expect(store.scope).toEqual({
      notes: ["papers/notes/a.md", "papers/notes/deep/b.md", "notes-2/c.md"],
      folders: ["papers/notes", "papers/notes/deep", "notes-2"],
    });
  });

  it("follows a path that differs only in upper and lower case, as a tab does", () => {
    const { store } = create_store();
    store.set_scope({ notes: ["Notes/A.md"] });

    store.move_scope_paths([{ from: "notes", to: "papers" }]);

    expect(store.scope.notes).toEqual(["papers/A.md"]);
  });

  it("takes one move of a swap", () => {
    const { store } = create_store();
    store.set_scope({ notes: ["a.md"] });

    store.move_scope_paths([
      { from: "a.md", to: "b.md" },
      { from: "b.md", to: "a.md" },
    ]);

    expect(store.scope.notes).toEqual(["b.md"]);
  });

  it("does not change a chat whose scope names another path", () => {
    const { store, sessions } = create_store();
    store.set_scope({ notes: ["other.md"], tags: ["x"] });
    store.add_user_message("first");
    const before = sessions.get(store.active_id ?? "");

    expect(store.move_scope_paths([{ from: "a.md", to: "b.md" }])).toEqual([]);

    expect(sessions.get(store.active_id ?? "")).toBe(before);
  });
});
