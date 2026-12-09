# AI & Vault Chat

Carbide's AI surface has three parts: **provider configuration**, **inline ask/edit** in
the editor, and the **assistant** — sessions, runs, proposals, editing the open tab, and a
multi-turn, citation-backed chat over your vault. The same retrieval pipeline that powers
chat is also exposed to external agents over MCP.

All AI features are local-first: they run through whatever provider you configure (a local
CLI or a local HTTP server). Nothing is sent anywhere you haven't pointed Carbide at.

**How the code is split.** `rag` owns retrieval and index readiness and nothing else — it is
session-blind, and the assistant reaches it through a port. `assistant` owns sessions, the
run kernel, proposals, ambient notices, the chat turn and editing the open tab. `ai` owns
providers and inline edit/ask with its diff. Anything a conversation knows lives in
`assistant`; anything about finding notes lives in `rag`.

## AI providers

Providers are configured under **Settings → AI**. The master **Enable AI** toggle
(`ai_enabled`) gates every AI feature; the **Default Provider** is used when no per-session
provider is chosen.

Two transport kinds are supported:

- **CLI** — Carbide spawns a command and streams its output.
- **API** — Carbide calls an OpenAI-compatible HTTP server.

Built-in presets:

| Preset                     | ID             | Transport | Endpoint / command                | Agent capability    |
| -------------------------- | -------------- | --------- | --------------------------------- | ------------------- |
| Claude Code                | `claude`       | CLI       | `claude`                          | Claude Code harness |
| Codex                      | `codex`        | CLI       | `codex`                           | Codex harness       |
| opencode                   | `opencode`     | CLI       | `opencode`                        | opencode harness    |
| pi                         | `pi`           | CLI       | `pi`                              | pi harness          |
| Ollama                     | `ollama`       | CLI       | `ollama run <model>` (`qwen3:8b`) | none (text only)    |
| LM Studio (server)         | `lmstudio`     | API       | `http://localhost:1234/v1`        | native loop         |
| llama.cpp (`llama-server`) | `llama-server` | API       | `http://localhost:8080/v1`        | native loop         |

**Agent capability is derived from the transport, not chosen.** API providers always get the
native OpenAI-compatible agent loop. CLI providers are agent-capable only when their transport
names the harness protocol the CLI speaks (Claude Code, Codex, opencode, or pi); a plain CLI — e.g.
`lms chat <model> -p <prompt>` — is text-only. The settings UI shows the computed capability
under each provider, and custom CLI providers get a **Harness** select.

**Auto-resolution.** When the default provider is set to `auto`, Carbide resolves to the
first available provider in the list. CLI presets are probed for the command on `PATH`; API
presets (LM Studio, llama.cpp) are treated as always-available, since reachability can only be
confirmed by an actual request. You can also add custom providers with your own command/args
or base URL.

### Placeholders in CLI args

A CLI provider's **Args** (and its optional streaming args) are a template. Carbide substitutes
three single-braced tokens before spawning the command:

| Token           | Expands to                              | Accepted in             |
| --------------- | --------------------------------------- | ----------------------- |
| `{model}`       | the resolved model id                   | args and streaming args |
| `{prompt}`      | the fully assembled prompt              | args and streaming args |
| `{output_file}` | a temp path Carbide reads after the run | args only               |

Two of them change behaviour by their presence alone:

- **Omitting `{prompt}` is not "no prompt" — it selects stdin.** When no argument contains
  `{prompt}`, Carbide pipes the assembled prompt to the command's standard input instead. A CLI
  that reads a trailing positional prompt needs the token; one that reads stdin must not have it.
- **`{output_file}` opts the provider out of IWE transforms.** A provider whose args name it is
  rejected for IWE transforms and does not appear in the **AI Provider** dropdown under
  **Settings → Tools & Maintenance → Markdown language server**, because those transforms read the CLI's stdout.

Anything else is left alone. An unrecognised token such as `{foo}` is passed through to the
command's argv verbatim — Carbide does not validate or warn.

**Two other brace tokens exist and are unrelated.** `{scope}` belongs to chat **Question
Recipes** and is substituted only there; it does nothing in provider args, and `{prompt}` does
nothing in a recipe. The double-braced `{{context}}` seen in a generated `.iwe/config.toml` is
**IWE's** token, not Carbide's: Carbide writes it verbatim and never resolves it. The `{prompt}`
of an IWE transform is resolved when that config is generated, so it never reaches the file.

### ACP adapters and the Node runtime

Three of the four ACP presets — `claude`, `codex`, `pi` — do not speak ACP themselves. Carbide
launches them through an adapter package fetched with `npx`, so **agent mode for those presets
requires Node.js 20 or newer on `PATH`**. `opencode` implements ACP directly and needs no Node.

Carbide does not install Node — it checks for it. Starting one of those presets probes `npx`,
then reads the version of the `node` sitting **beside the resolved `npx`** (a bare PATH lookup
would be unreliable, since Carbide prepends every installed nvm/fnm/mise Node to `PATH` and
could answer for a different install than the one `npx` came from). Too old, and the session
fails immediately with the found version and the minimum; without the check, `npx` resolves
fine and the adapter instead dies mid-`initialize`, surfacing as nothing but a closed channel.
A Node that cannot be found or whose version cannot be read never blocks a launch.

Adapter versions are **pinned** in `src-tauri/src/features/ai/acp/agent_def.rs`:

| Preset   | Package                                 | Pinned version |
| -------- | --------------------------------------- | -------------- |
| `claude` | `@agentclientprotocol/claude-agent-acp` | `0.66.0`       |
| `codex`  | `@agentclientprotocol/codex-acp`        | `1.1.14`       |
| `pi`     | `pi-acp`                                | `0.0.33`       |

Pinning is deliberate. An unpinned `npx -y <pkg>` resolves `latest` on every cold launch, which
makes first-run latency network-dependent and — more importantly — lets a third-party release
we have never run execute with the ACP agent's full system access, breaking agent mode for
every user at once with no rollback.

**To bump an adapter:** check the new version (`npm view <package> version`), update the
matching `*_ACP_VERSION` constant, update the asserted arg vector in
`src-tauri/tests/acp_agent_def.rs`, update the table above, and launch an agent session against
the preset to confirm the `initialize` round-trip still succeeds.

## Inline ask / edit

From the editor, open the inline AI menu (`Cmd/Ctrl+Shift+I`) to **ask** a question or
**edit** the current selection. Edits arrive as a diff with an **accept / reject** flow, so
nothing changes until you approve it.

Prompts are composed with vault and editor context: the active note, the selection, and —
when **vault context** is enabled — semantically similar notes and their links. Inline
commands are customizable under **Settings → AI → Inline AI → Inline Commands**, where you can override
the built-ins or add new ones.

An accepted inline edit is recorded as an **inline session** (⌁), so it appears in the same
session list as your chats and can be reopened.

## Assistant panel (bottom tab)

The bottom **Assistant** tab is a projection of the one assistant chat — the same
conversation as the sidebar **Chat** view, mounted where a drafting surface used to live.
Open it with `Cmd/Ctrl+Shift+A`, from the **Assistant** command in the omnibar, from the
**Tools** menu, or by picking the **Assistant** tab in the bottom panel.

Opening it seeds an untouched conversation with what you are looking at: an open note
becomes a "This note" scope; an open editable document is attached. A conversation already
in progress is never re-scoped.

### Editing the open tab

The composer's secondary **Edit** button proposes a rewrite of the open tab — a whole note,
or an editable document such as an `.html` artifact. You can also attach the document with
the **This document** button and ask questions about it.

- The result is never applied directly: it lands as a **proposal** in the review centre,
  exactly like an agent turn's edits (two explicit acts, never one).
- Accepting a **document** proposal stages the change into the open tab's buffer and marks
  the tab dirty; saving the tab is what writes disk. Document-only batches take no
  checkpoint — the checkpoint is a disk undo unit.
- A stopped, errored or empty run proposes nothing — a partial stream never becomes a
  whole-file rewrite.
- Selection-scoped edits live in the inline menu, not here.

## Ambient notices

Carbide can surface **notices** about the note you are editing — a link pointing at a note
that does not exist, or a note nothing links to.

Notices are **opt-in and offer-only**. Nothing here edits a note. Accepting a notice produces
a **proposal**, and that proposal still has to be accepted in review before anything reaches
disk — two explicit acts, never one. Notices are in-memory: restarting clears them.

## Vault Chat

Vault Chat is a sidebar **Chat** view that answers questions by retrieving across your vault
and citing the notes it used.

**Open it** from the sidebar **Chat** icon, or run the **Chat with Vault** command from the
omnibar/command palette.

### Ask and agent modes

The composer has two modes:

- **Ask** — retrieval-backed question answering. The model reads; it does not write.
- **Agent** — the model can use tools to change notes in your vault. Available only for
  providers with a tool-capable backend; the mode toggle is disabled otherwise.

Agent mode has two permission levels. **Safe** limits the agent to note tools; **power**
lifts that limit. The panel shows which backend is in play — _vault-scoped_ for the native
loop, _full access_ for a harness agent (Claude Code, Codex, opencode, or pi) with system access. Opening
the vault in an agent terminal (vault handoff) is Claude Code-only.

Agent edits do not land directly. They arrive as **proposals** with per-hunk accept/reject,
reviewable in the proposals tab as well as in the conversation.

### How retrieval works

Each question runs through a retrieval pipeline before the model ever sees it:

1. **`@`-mentions** in your question pin specific notes — those are always included as
   context, ranked above retrieved results.
2. The question is **rewritten** using the conversation history (so follow-ups resolve
   pronouns and dangling references) and **analyzed** for a topic and any date range.
3. **Hybrid retrieval** runs two searches in parallel — SQLite FTS5 + note-level embeddings
   fused by Reciprocal Rank Fusion, and section-level embeddings fused into the same
   ranking — so a note found only by one relevant section still surfaces.
4. **Scope filters** (notes / folders / tags / Bases views) restrict the candidate set. Every
   dimension you add narrows further — they intersect, they do not widen.
5. Notes already cited earlier in the conversation get a small ranking **boost** for
   continuity.
6. The top results are assembled into a **token-budgeted context** (deduplicated by note,
   truncated to fit the budget), then sent to your provider. Each source is capped to a
   share of the budget, so one long note cannot crowd out the rest; `@`-mentioned notes
   are exempt. Linked sources (PDFs, HTML) enter chat context only when **Include Sources
   in Search** is on.

The answer streams back with inline numbered markers (`[1]`, `[2]`, …). Each marker maps to a
source in the citation list; **click a citation to open that note**.

### Sessions

Every conversational AI surface produces **sessions** from one model, persisted per vault
and distinguished by kind:

| Kind   | Glyph | Comes from                    |
| ------ | ----- | ----------------------------- |
| chat   | ◈     | the sidebar Chat panel        |
| note   | ▤     | a thread anchored to one note |
| inline | ⌁     | an inline editor ask/edit     |

- **Auto-titled** from your first message (trimmed to ~60 characters).
- **Rename** or **delete** any session; the list is sorted by most-recently-updated, and can
  be filtered by kind.
- **Start a new chat** at any time; switching sessions restores its full history.

**Runs** are the in-flight half of the same model. A run in progress is listed in the runs
popover with its elapsed time and a stop button, whatever surface started it.

### Scope, templates, and provider

- **Scope chips** — narrow a conversation to **this note**, one or more **folders**,
  **tags**, or **Bases** saved views. The active scope is stored with the session.
- **This note** — scopes the chat to the note you have open. It **snapshots** that note
  rather than following the active tab: the chip reads _This note_ while they are the same
  note and switches to the note's own title once you navigate away, so a saved conversation
  never silently restates what its earlier turns searched. Click it again to retarget, or
  dismiss the chip to clear it.
- **Templates** — scope-aware quick-starts: **Summarize**, **Action items**,
  **Open questions**, and **Timeline**. They expand into a prompt phrased against the current
  scope.
- **Per-session provider** — pick which configured provider answers this session,
  independent of the global default.

## Chat over MCP

Carbide's MCP server exposes the Vault Chat pipeline to external agents (Claude Desktop,
Claude Code) through two tools:

- **`rag_query`** — ask a question and get a cited answer retrieved across the whole vault,
  using the same retrieval and citation pipeline as in-app Vault Chat. Accepts an optional
  `folder` or `tag` to scope retrieval. Returns the answer with `[N]` markers followed by a
  **Sources** list mapping each marker to a note path. **Requires the Carbide desktop app to
  be running** — the retrieval pipeline is not available in headless mode.
- **`rag_status`** — report RAG readiness for a vault: embedding model version, how many notes
  are embedded, whether indexing is in progress, and whether the in-app query bridge is
  available.

See the MCP setup flows in [Plugin How-To](./plugin_howto.md).

## Watch an agent update a JSON Canvas

The laptop keeps the file. A board credential lets one remote MCP client read and update that
board without access to other tools, resources, CLI routes, or a path selector. Closing the
tab does not revoke the credential. Reopening it or restarting Carbide does not rotate it.

1. On the laptop, turn on **Enable MCP Server** in Settings and check that **Server Status**
   says it is running. The default laptop port is 3457.
2. On the agent's compute node, with a running `smtunnel` job on that node, run
   `fwd --reverse 13457 3457` (shellconfig). Run the printed **tunnel open** command on the
   laptop. On the compute node, run `ss -ltn 'sport = :13457'`: proceed only if the listener
   is on `127.0.0.1:13457`, never a wildcard. Check that
   `curl --fail http://127.0.0.1:13457/health` reaches Carbide. If forwarding is denied or
   the listener is not private, stop the tunnel; do not relax SSH or MCP security settings.
3. Save edits and close other Carbide windows. Choose **New Board** in the empty workspace or from
   the tab-bar **+** menu to create a `.canvas` in the selected vault folder (the vault root if none is selected).
   You can also open an existing board. In Canvas view, **Add card** inserts a text card; type into it and drag **Move** to position it. **Undo** and **Redo** apply to the local editing session. **Save** writes the board immediately.
   In a Git vault, **Board versions** lists commits that changed this file. Select a commit to preview its JSON. Checkpoint any uncommitted board changes, then use **Restore This Version** to replace the working board without changing other files, the index, or commit history.
   Choose **Share Canvas with Agent** to flush pending edits and copy the board credential. If saving fails, sharing stops and the draft stays open. While shared, the board is watch-only on the laptop. Do not
   use the global token from MCP settings. Over an authenticated SSH session to the node,
   enter the following in Bash (with shell tracing off). Paste the credential only at the
   hidden prompt, not into the command or agent chat. Clear the laptop clipboard afterward.

   ```bash
   set +x
   read -rs -p 'Board credential: ' CARBIDE_BOARD_TOKEN; printf '\n'
   export CARBIDE_BOARD_TOKEN
   codex mcp add carbide-board --url http://127.0.0.1:13457/mcp \
     --bearer-token-env-var CARBIDE_BOARD_TOKEN
   codex
   ```

   The client config names the environment variable; it does not contain its value. Start
   each new client from a shell with that variable set. For a different client, use its
   Streamable HTTP transport and a secret-backed bearer header.

4. In the client, check that this server advertises only `canvas_read` and `canvas_apply`.
   On a test board with unused IDs, ask it to apply this batch twice:

   ```json
   {
     "operations": [
       { "op": "add", "id": "smoke-a", "text": "First" },
       { "op": "add", "id": "smoke-b", "text": "Second" },
       {
         "op": "connect",
         "id": "smoke-edge",
         "fromNode": "smoke-a",
         "toNode": "smoke-b",
         "label": "depends on"
       }
     ]
   }
   ```

   In the first receipt, `results` lists `smoke-a`, `smoke-b`, and `smoke-edge` in order,
   each with its original `op` and status `created`. Replay reports three `unchanged`
   results without rewriting the file. Removing a card reports its `removedEdgeIds`.
   A conflicting operation identifies its zero-based index and ID; nothing in that batch
   is written.

   Omit `label` to create an unlabeled edge or keep an existing label. If you supply a
   label for an existing edge, it must match; otherwise the entire batch fails.

   Then apply `{"operations":[{"op":"update","id":"smoke-a","text":"Done"}]}`.
   The open board should show two new cards, one edge, and the changed text, with no
   duplicates or movement. Compare the first `canvas_read({})` text block with the file and reopen the tab.
   The second text block contains `displayName` (the filename), `boardId` and `revision`.
   To guard a batch, copy the ID into `expectedBoardId` and the revision into `expectedRevision`.
   Either guard can be omitted. The receipt includes the resulting revision, unchanged for a no-op.
   If the response is lost, read again and reconcile rather than dropping the guards.

   The board ID identifies the share: restarting Carbide or replacing the regular file at the
   same path keeps the ID; revoking and sharing again changes it. The revision hashes the exact
   file bytes, including whitespace. Carbide checks guards and writes under one process-local lock.
   It detects an external edit present at the check, but cannot lock out another application.

   Use `disconnect` with an edge ID and `remove` with a card ID to clean up.

5. Choose **Revoke Agent Board Access** on the laptop. A new `canvas_read` using the old
   credential should fail even while the tunnel is up. On the laptop, run `tunnel list`
   and `tunnel kill <exact-listed-id>`. On the node, exit the client and run
   `unset CARBIDE_BOARD_TOKEN`; remove the client entry with `codex mcp remove carbide-board`
   if you no longer need it.

## Storage

- **Assistant sessions** live under `<VAULT>/.carbide/assistant/` — an `index.json` summary
  plus one `sessions/<id>.json` file per conversation, covering every session kind. Sessions
  written before the assistant slice existed are read from the legacy
  `<VAULT>/.carbide/rag/` and rewritten into the new location on the next save.
- **Embeddings and the search index** live in the per-vault SQLite cache database
  (`~/.carbide/caches/vaults/{VAULT_ID}.db`), shared with omnibar and semantic search.

See [Data Storage](./data_storage_locations.md) for the full layout.
