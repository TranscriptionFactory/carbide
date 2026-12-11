# Boards

A board is a JSON Canvas file (`.canvas`) in your vault. You can arrange cards yourself or watch an agent update the same file through MCP (Model Context Protocol). You only need MCP for the agent workflow. **New Drawing** creates an Excalidraw file (`.excalidraw`) instead.

## Create and edit a board

1. Open a vault in the Carbide desktop app. Select the folder where you want to keep the board, then choose **+ → New Board** in the tab bar. Give it a name. If no folder is selected, Carbide uses the vault root. To resume an existing board, open its `.canvas` file.
2. Choose **Add card** and type into the card. Cards show their text as formatted Markdown: double-click a card, or focus it and press Enter, to edit the source, and press Escape or click elsewhere to finish. Drag **Move** to position it or **Resize** to change its size. You can also focus either handle and use the arrow keys.
3. Add a second card. Select the first card in **Select an item…**, choose the second under **Connect to…**, enter an optional label, and click **Connect**. To remove the edge but keep both cards, select the connection and choose **Disconnect**. **Delete selection** on a card removes its connections too.
4. **Undo** and **Redo** apply to the local editing session. Choose **Save** to write now and look for **Saved**. If you see **Not saved**, use **Retry save** or open **Recover unsaved board** and copy the draft before closing. If the editor cannot safely rewrite an imported board, it shows a read-only message.

In a Git vault, choose **Board versions** and select a commit to preview that version's JSON. Checkpoint any uncommitted changes to the board before choosing **Restore This Version**. Restoring replaces the working copy of this board; it does not move the branch, change the index, or restore other files.

## Run the desktop app locally

If you have the [desktop release](https://github.com/TranscriptionFactory/carbide/releases), open it and pick a vault. No build commands are needed.

To run from a source checkout, install the [Tauri desktop prerequisites](https://v2.tauri.app/start/prerequisites/), Node.js and the pnpm version named in `package.json`. In Bash, from the repository root:

```bash
pnpm install --frozen-lockfile
pnpm exec svelte-kit sync
pnpm build:excalidraw
pnpm build:sheet
pnpm sidecar
pnpm codegen
pnpm tauri dev
```

On subsequent launches, run `pnpm tauri dev`. It starts both the frontend and the native app. Running `pnpm dev` alone starts only the web frontend, not the vault or MCP backend.

## Give an agent access to one board

On the machine that holds the vault:

1. Save your work, close other Carbide windows, and open the board in Canvas view. Choose **Share Canvas with Agent**. Carbide saves pending board edits, copies a board credential to the clipboard, marks the board **Watch-only**, and opens **Connect an agent**. If saving fails, sharing stops. Only one board can be shared at a time.
2. In **Connect an agent**, choose where the agent runs (**This machine** or **SSH host**) and the client (**Codex** or **Claude Code**). Copy each command in order; the dialog fills in the server port. If it says the MCP server is off, choose **Start MCP server**. Copying a command replaces the credential on the clipboard, so choose **Copy credential** just before you paste at the hidden prompt. Closing the dialog forgets the credential; to get a new one, revoke and share again.
3. Keep Carbide running. The board stays in your vault in both cases. Use the credential from the board, **not** the global MCP token from Settings. The sections below explain each command and how to check the connection by hand. The examples use the default port, `3457`; substitute the port shown in the dialog or in **Settings → MCP Server** if different.

The credential limits only this MCP connection. If the agent should see only the board, use a workspace without filesystem access to the vault and disable any other vault connections.

### Agent on the same machine

In a Bash terminal on the Carbide machine:

```bash
BOARD_URL=http://127.0.0.1:3457/mcp
curl --fail http://127.0.0.1:3457/health
```

Look for `"status":"ok"` and a version. Continue to **Start the MCP client** in this shell. No SSH tunnel is needed.

### Agent on an SSH host

From the **Carbide machine**, open a reverse tunnel. Replace `user@agent-host` with the SSH destination where the agent runs. Leave this terminal open:

```bash
ssh -NT -o ExitOnForwardFailure=yes \
  -R 127.0.0.1:13457:127.0.0.1:3457 user@agent-host
```

In a **second terminal**, log in to that host. Run these commands there (the listener check below is for Linux):

```bash
ss -ltn 'sport = :13457'
```

Check that port `13457` listens only on loopback. If you see a wildcard address, or if SSH denied forwarding, stop the tunnel. Do not expose MCP on a public interface. On the agent host, in Bash:

```bash
BOARD_URL=http://127.0.0.1:13457/mcp
curl --fail http://127.0.0.1:13457/health
```

Look for `"status":"ok"`. If the agent runs on a compute node, the listener must be on **that node**, not just the login host. With shellconfig and an active `smtunnel` job, you can run `fwd --reverse 13457 3457` on the node **instead of** the plain SSH command above. Run the printed `tunnel open` command on the Carbide machine, then check the listener and health on the node.

### Start the MCP client

In the **same Bash shell where you set `BOARD_URL`**, paste the board credential at the hidden prompt. Keep it out of commands, config files, and agent chat. Clear the clipboard afterward.

```bash
set +x
read -rs -p 'Board credential: ' CARBIDE_BOARD_TOKEN; printf '\n'
export CARBIDE_BOARD_TOKEN
codex mcp add carbide-board --url "$BOARD_URL" \
  --bearer-token-env-var CARBIDE_BOARD_TOKEN
codex
```

Codex stores the variable name. Start each new session from a shell with the credential set. For Claude Code, the dialog's command runs `claude mcp add-json --scope project`, which writes `.mcp.json` in the current folder with `Bearer ${CARBIDE_BOARD_TOKEN}` as the `Authorization` header; start `claude` from that folder with the variable set. For another MCP client, choose **Streamable HTTP**, use the same URL, and supply the credential as a bearer token through the client's secret settings. A successful health check tests the connection, **not** the credential.

## Instructions for the agent

You can give the agent this prompt on a blank test board:

> List the tools on carbide-board. Stop unless that server offers exactly canvas_read and canvas_apply. Read the board and tell me its filename. Use the board ID and revision from that read to add two text cards, “Question” and “Evidence”, and connect Question to Evidence. Read it again and confirm the connection. Do not use shell or filesystem tools.

For a client calling the tools directly:

1. Call `canvas_read({})`. Parse both text blocks as JSON: the first contains the board's `nodes` and `edges`; the second gives `displayName`, `boardId`, and `revision`. Neither tool takes a path or vault ID.
2. Call `canvas_apply` with the following arguments. Replace both placeholders with values from the read, and choose IDs not already used on the board:

   ```json
   {
     "expectedBoardId": "<boardId from canvas_read>",
     "expectedRevision": "<revision from canvas_read>",
     "operations": [
       { "op": "add", "id": "question", "text": "Question" },
       { "op": "add", "id": "evidence", "text": "Evidence" },
       {
         "op": "connect",
         "id": "question-evidence",
         "fromNode": "question",
         "toNode": "evidence",
         "label": "supported by"
       }
     ]
   }
   ```

3. Check the receipt: on a blank board, expect three `created` results in order and a new revision. The open board should show the cards and their connection. Use stable IDs on retry: with the current revision, the same batch returns `unchanged` rather than adding duplicates. If a guard fails or a reply is lost, **read again and reconcile**. Do not drop the guards to force a write.

Use `update` with `id` and `text` to edit a text card without moving it. On `add`, omit coordinates for automatic placement or supply both `x` and `y`. On `connect`, omit `label` to keep an existing label; an explicit label must match on replay. Use `disconnect` with an edge ID, or `remove` with a card ID to remove the card and its incident edges (listed in `removedEdgeIds`). A failed operation reports its zero-based index and ID; the batch writes nothing.

The board ID identifies the share. The revision identifies the file bytes, so even a whitespace change makes an old revision stale. Avoid editing the file in another program while an agent writes: the guards cannot lock out an external editor.

## Stop sharing

Choose **Revoke Agent Board Access** in Carbide. Closing the tab, quitting the agent, or restarting Carbide does **not** revoke the credential. With the connection still up, a fresh `canvas_read` using the old credential should now fail. Share again only if you want to issue a new credential.

Exit the agent. In its shell, run `unset CARBIDE_BOARD_TOKEN` and, if you no longer need the client entry, `codex mcp remove carbide-board`. For a plain SSH tunnel, press **Ctrl+C** in the tunnel terminal. For a shellconfig tunnel, run `tunnel list` on the Carbide machine, then `tunnel kill <exact-listed-id>`.
