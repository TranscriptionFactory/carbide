import { expect, vi } from "vitest";
import { OpStore } from "$lib/app/orchestration/op_store.svelte";
import {
  AgentRunner,
  AssistantChatStore,
  AssistantProposalStore,
  AssistantSessionStore,
  type Proposal,
  type RunEvent,
} from "$lib/features/assistant";
import type { ToolKind } from "$lib/features/assistant/types/agent_events";
import { AgentProposalService } from "$lib/features/assistant/application/agent_proposal_service";
import type {
  GitDiffHunk,
  GitDiffLine,
} from "$lib/features/assistant/domain/agent_turn_proposals";
import type { PathMove } from "$lib/features/assistant/domain/follow_moves";
import type { GitDiff } from "$lib/features/git";
import type { NativeProposal } from "$lib/generated/bindings";
import { VaultStore } from "$lib/features/vault";
import type { AiProviderConfig } from "$lib/shared/types/ai_provider_config";
import { create_test_run_starter } from "../../adapters/test_run_starter";
import { create_test_vault } from "./test_fixtures";
import { require_fixture } from "./require_fixture";

const provider: AiProviderConfig = {
  id: "claude",
  name: "Claude Code",
  transport: { kind: "cli", command: "claude", args: ["-p"] },
};

// A vault directory. Each write gives the note a new mtime, a rename keeps it.
export class Disk {
  private clock = 0;
  readonly notes = new Map<string, { text: string; mtime: number }>();

  constructor(files: Record<string, string>) {
    for (const [path, text] of Object.entries(files)) this.set(path, text);
  }

  get(path: string): string | undefined {
    return this.notes.get(path)?.text;
  }

  set(path: string, text: string): void {
    this.clock += 1;
    this.notes.set(path, { text, mtime: this.clock });
  }

  delete(path: string): void {
    this.notes.delete(path);
  }

  move(from: string, to: string): void {
    this.notes.set(to, require_fixture(this.notes.get(from)));
    this.notes.delete(from);
  }

  files(): Record<string, string> {
    return Object.fromEntries(
      [...this.notes].map(([path, { text }]) => [path, text]),
    );
  }
}

// The part of rewrite_links in link_rewrite.rs that these tests need: a bare
// wiki link between notes in the vault root. All moves apply at the same time.
export function rewrite_bare_links(
  text: string,
  target_map: Readonly<Record<string, string>>,
): string {
  return text.replace(/\[\[([^\]|#]+)/g, (link, name: string) => {
    const moved = target_map[`${name}.md`];
    return moved === undefined ? link : `[[${moved.replace(/\.md$/, "")}`;
  });
}

export type Step = {
  tool: string;
  paths: string[];
  ok?: boolean;
  run?: (disk: Disk) => void;
  // What a call that reports a failure left on disk.
  fail?: (disk: Disk) => void;
  before_end?: (
    chat: AssistantChatStore,
    proposals: AssistantProposalStore,
  ) => void;
  // How the backend let the call run. Default: a prompt the user answered when
  // auto-approve is off, and nothing when it is on.
  consent?: "answered" | "flipped" | "unasked" | "denied";
  kind?: ToolKind;
  mutating?: boolean;
  proposals?: NativeProposal[];
};

function text_lines(text: string): string[] {
  return text.match(/[^\n]*\n|[^\n]+$/g) ?? [];
}

function numbered(
  type: "addition" | "deletion",
  content: string,
  line_number: number,
): GitDiffLine[] {
  const is_addition = type === "addition";
  const line = {
    type,
    content,
    old_line: is_addition ? null : line_number,
    new_line: is_addition ? line_number : null,
  };
  if (content.endsWith("\n")) return [line];
  return [
    line,
    {
      type: "no_newline",
      content: "\\ No newline at end of file",
      old_line: null,
      new_line: null,
    },
  ];
}

// The shape of collect_diff_hunks in features/git/service.rs: one line for each
// line of text, with its line end, and no rename detection. The header of the
// next file is a context line with no numbers at the end of the previous hunk.
export function diff_against(
  anchor: Record<string, string>,
  disk: Record<string, string>,
): GitDiff {
  const hunks: GitDiffHunk[] = [];
  for (const file_path of new Set(
    [...Object.keys(anchor), ...Object.keys(disk)].sort(),
  )) {
    if (anchor[file_path] === disk[file_path]) continue;
    const before = text_lines(anchor[file_path] ?? "");
    const after = text_lines(disk[file_path] ?? "");
    let same = 0;
    while (same < before.length && before[same] === after[same]) same += 1;
    hunks.at(-1)?.lines.push({
      type: "context",
      content: `diff --git a/${file_path} b/${file_path}\n`,
      old_line: null,
      new_line: null,
    });
    hunks.push({
      file_path,
      header: "@@ @@",
      lines: [
        ...before.slice(0, same).map((content, index) => ({
          type: "context" as const,
          content,
          old_line: index + 1,
          new_line: index + 1,
        })),
        ...before
          .slice(same)
          .flatMap((content, index) =>
            numbered("deletion", content, same + index + 1),
          ),
        ...after
          .slice(same)
          .flatMap((content, index) =>
            numbered("addition", content, same + index + 1),
          ),
      ],
    });
  }
  return { additions: 0, deletions: 0, hunks };
}

export async function run_turn(
  files: Record<string, string>,
  steps: Step[],
  auto_approve = false,
  backend: "acp" | "native" = "acp",
  rewrite_links: (
    text: string,
    target_map: Readonly<Record<string, string>>,
    vault: VaultStore,
  ) => Promise<string> = (text, target_map) =>
    Promise.resolve(rewrite_bare_links(text, target_map)),
  has_repo = true,
  queued: readonly Proposal[] = [],
  read_diff: (disk: Disk) => Promise<GitDiff> = (now) =>
    Promise.resolve(diff_against(files, now.files())),
) {
  const disk = new Disk(files);
  const chat = new AssistantChatStore(new AssistantSessionStore());
  chat.set_mode("agent");
  chat.add_user_message("organize my notes");
  chat.set_auto_approve(auto_approve);
  const vault = new VaultStore();
  vault.set_vault(create_test_vault());
  const proposals = new AssistantProposalStore();
  proposals.add_many([...queued]);

  async function* events(): AsyncIterable<RunEvent> {
    for (const [index, step] of steps.entries()) {
      const id = `call-${String(index)}`;
      yield {
        type: "tool_start",
        id,
        name: step.tool,
        kind: step.kind ?? "other",
        input_summary: "",
        paths: step.paths,
        mutating: step.mutating ?? true,
        locations: [],
      };
      await Promise.resolve();
      const consent = step.consent ?? (auto_approve ? "unasked" : "answered");
      if (consent !== "unasked") {
        yield {
          type: "permission_request",
          request_id: `ask-${id}`,
          tool_call_id: id,
          name: step.tool,
          kind: step.kind ?? "other",
          input_summary: "",
          paths: step.paths,
          mutating: step.mutating ?? true,
          options: [],
        };
      }
      step.before_end?.(chat, proposals);
      if (consent !== "unasked") {
        yield {
          type: "permission_resolved",
          request_id: `ask-${id}`,
          outcome:
            consent === "denied"
              ? "selected:reject_once"
              : "selected:allow_once",
          auto: consent === "flipped",
        };
      }
      if (step.ok === false) step.fail?.(disk);
      else step.run?.(disk);
      yield {
        type: "tool_end",
        id,
        name: step.tool,
        ok: step.ok !== false,
        paths: step.paths,
        mutating: step.mutating ?? true,
        ...(step.proposals ? { proposals: step.proposals } : {}),
      };
    }
    yield { type: "done", stats: {} };
  }

  const moved: PathMove[] = [];
  const producer = new AgentProposalService(
    {
      get_working_diff: () => read_diff(disk),
      get_file_at_commit: (path) =>
        files[path] === undefined
          ? Promise.reject(new Error("file not found at commit"))
          : Promise.resolve(files[path]),
    },
    {
      write_note: (path, content, expected_mtime) => {
        if (
          expected_mtime !== undefined &&
          disk.notes.get(path)?.mtime !== expected_mtime
        ) {
          return Promise.reject(new Error("conflict:mtime_mismatch"));
        }
        disk.set(path, content);
        return Promise.resolve();
      },
    },
    proposals,
    () => 1700,
    {
      rewrite_links_in_text: (_vault_id, text, _old, _new, target_map) =>
        rewrite_links(text, target_map, vault),
    },
    (moves) => {
      moved.push(...moves);
    },
  );
  const refresh_vault = vi.fn();
  const runner = new AgentRunner(
    create_test_run_starter(events),
    chat,
    vault,
    {
      create_checkpoint: () =>
        Promise.resolve(
          has_repo
            ? { status: "created" as const, sha: "anchor-sha" }
            : { status: "no_repo" as const },
        ),
    },
    refresh_vault,
    vi.fn(),
    producer,
    (path) => {
      const note = disk.notes.get(path);
      return Promise.resolve(
        note ? { mtime_ms: note.mtime, markdown: note.text } : null,
      );
    },
    { proposals, ops: new OpStore() },
    () => Promise.resolve(),
    () => [],
  );
  const result = await runner.run_turn(provider, "organize my notes", backend);
  expect(result.status).toBe("done");
  const notice = (chat.active?.messages ?? [])
    .map((message) => message.content)
    .filter((content) => /^(Not everything|No proposals)/.test(content))
    .join("\n");
  return { files: disk.files(), notice, proposals, chat, refresh_vault, moved };
}

export function rename(
  from: string,
  to: string,
  extra: Partial<Step> = {},
): Step {
  return {
    tool: "mcp__carbide__rename_note",
    paths: [from, to],
    run: (disk) => {
      disk.move(from, to);
    },
    ...extra,
  };
}

// What rename_note_and_update_links leaves on disk.
export function rename_and_repair(from: string, to: string): Step {
  return rename(from, to, {
    run: (disk) => {
      disk.move(from, to);
      for (const [path, text] of Object.entries(disk.files())) {
        const repaired = rewrite_bare_links(text, { [from]: to });
        if (repaired !== text) disk.set(path, repaired);
      }
    },
  });
}

export function remove(path: string, extra: Partial<Step> = {}): Step {
  return {
    tool: "mcp__carbide__delete_note",
    paths: [path],
    run: (disk) => {
      disk.delete(path);
    },
    ...extra,
  };
}

export function update(path: string, content: string): Step {
  return {
    tool: "mcp__carbide__update_note",
    paths: [path],
    run: (disk) => {
      disk.set(path, content);
    },
  };
}

export function create(path: string, content: string): Step {
  return { ...update(path, content), tool: "mcp__carbide__create_note" };
}

// The events that the ACP bridge sends for a shell command: the kind says that it
// is one, and neither a path nor a write is stated.
export function shell(
  run: (disk: Disk) => void,
  extra: Partial<Step> = {},
): Step {
  return {
    tool: "Terminal",
    paths: [],
    kind: "execute",
    mutating: false,
    run,
    ...extra,
  };
}
