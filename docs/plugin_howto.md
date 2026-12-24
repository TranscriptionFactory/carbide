# Carbide Plugin How-To

## Quick Start

1. Create a folder at `<vault>/.carbide/plugins/<your-plugin-id>/`
2. Add a `manifest.json` (plugin metadata + permissions)
3. Add an `index.html` (plugin code, runs in a sandboxed iframe)
4. Open the plugin manager (sidebar > Blocks icon) and enable your plugin

---

## manifest.json

Every plugin needs a `manifest.json` in its folder:

```json
{
  "id": "my-plugin",
  "name": "My Plugin",
  "version": "1.0.0",
  "author": "Your Name",
  "description": "What your plugin does.",
  "api_version": "1",
  "permissions": ["editor:read", "commands:register", "network:fetch"],
  "activation_events": ["on_startup"],
  "allowed_origins": ["https://api.example.com"],
  "contributes": {
    "settings": [
      {
        "key": "some_option",
        "type": "string",
        "label": "Some Option",
        "description": "Configures something.",
        "default": "default value",
        "placeholder": "Enter a value..."
      },
      {
        "key": "api_key",
        "type": "textarea",
        "label": "API Key",
        "description": "Paste your key here.",
        "default": "",
        "placeholder": "sk-..."
      },
      {
        "key": "max_results",
        "type": "number",
        "label": "Max Results",
        "description": "Number of results to show.",
        "default": 10,
        "min": 1,
        "max": 100
      }
    ]
  }
}
```

### Required Fields

| Field         | Type       | Description                     |
| ------------- | ---------- | ------------------------------- |
| `id`          | `string`   | Unique plugin ID (kebab-case)   |
| `name`        | `string`   | Display name                    |
| `version`     | `string`   | Semver version                  |
| `author`      | `string`   | Author name                     |
| `description` | `string`   | Short description               |
| `api_version` | `string`   | Plugin API version (use `"1"`)  |
| `permissions` | `string[]` | Permissions the plugin requires |

### Optional Fields

| Field               | Type       | Description                                                                                                                                                                                                |
| ------------------- | ---------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `activation_events` | `string[]` | When the plugin loads. Default: `["on_startup"]`                                                                                                                                                           |
| `contributes`       | `object`   | Static contributions (settings schema, ribbon icons)                                                                                                                                                       |
| `allowed_origins`   | `string[]` | Origins the plugin can fetch via `network.fetch` (e.g. `["https://api.example.com"]`). If omitted, all origins are allowed (with `network:fetch` permission). If present, only listed origins are allowed. |
| `docs`              | `string`   | Markdown help file, relative to the plugin folder. Default: `README.md`. See [Plugin Help](#plugin-help).                                                                                                  |

### Activation Events

- `"on_startup"` — load when vault opens (default)
- `"on_command:<id>"` — load when a specific command is invoked
- `"on_file_open:<glob>"` — load when a matching file is opened
- `"on_settings_open"` — load when user opens plugin settings

---

## Permissions

Declare all permissions your plugin needs in `manifest.json`. Users must approve them before the plugin activates.

| Permission          | Grants                                                                        |
| ------------------- | ----------------------------------------------------------------------------- |
| `fs:read`           | Read files in the vault (`vault.read`, `vault.list`)                          |
| `fs:write`          | Create, modify, delete files (`vault.create`, `vault.modify`, `vault.delete`) |
| `editor:read`       | Read active editor content (`editor.get_value`, `editor.get_selection`)       |
| `editor:modify`     | Modify editor content (`editor.set_value`, `editor.replace_selection`)        |
| `commands:register` | Add commands to the command palette                                           |
| `ui:statusbar`      | Add/update status bar items                                                   |
| `ui:panel`          | Add side bar views (primary side bar by default; users can move them)         |
| `ui:ribbon`         | Add ribbon icons                                                              |
| `events:subscribe`  | Receive vault/editor event notifications                                      |
| `metadata:read`     | Query bases, list properties, get backlinks, get note stats                   |
| `tasks:read`        | Query tasks (to-do items) from the task index                                 |
| `sections:read`     | Query heading sections from the section index (`sections.query`)              |
| `diagnostics:write` | Push/clear diagnostics for files                                              |
| `search:read`       | Full-text search and tag queries                                              |
| `network:fetch`     | Make HTTP requests to external URLs via host-side proxy (`network.fetch`)     |
| `ai:execute`        | Run AI prompts through the configured provider (`ai.execute`)                 |
| `mcp:access`        | List Carbide's MCP tools; a call also needs `fs:read` or `fs:write` (`mcp.*`) |
| `sidecar:access`    | Start/stop/call external MCP servers as sidecar processes (`sidecar.*`)       |

`settings.get`, `settings.set`, `settings.get_all`, and `ui.show_notice` require no permission.

---

## TypeScript SDK

Instead of writing raw `postMessage` RPC calls, use the built-in SDK. Add this to your `index.html`:

```html
<script src="carbide-plugin-api.js"></script>
```

The SDK is served automatically — no file needed on disk. It exposes a global `carbide` object:

```js
// Lifecycle
carbide.onload(() => {
  /* plugin activated */
});
carbide.onunload(() => {
  /* plugin deactivating */
});

// Vault
await carbide.vault.read("path/to/note.md");
await carbide.vault.list();
await carbide.vault.create("new.md", "# Title");
await carbide.vault.modify("note.md", "updated content");
await carbide.vault.delete("note.md");

// Editor
const md = await carbide.editor.getValue();
const sel = await carbide.editor.getSelection();
await carbide.editor.replaceSelection("inserted text");

// Commands
await carbide.commands.register({ id: "do-thing", label: "Do Thing" });
await carbide.commands.remove("do-thing");

// UI
await carbide.ui.addStatusBarItem({
  id: "my-item",
  priority: 100,
  initial_text: "Ready",
});
await carbide.ui.updateStatusBarItem("my-item", "Updated");
await carbide.ui.addSidebarPanel({
  id: "my-panel",
  label: "My Panel",
  icon: "layout-dashboard",
});
await carbide.ui.showNotice("Done!", 3000);

// Search
const hits = await carbide.search.fts("query", 10);
const tags = await carbide.search.tags();

// Metadata
const results = await carbide.metadata.query({
  filters: [],
  sort: [],
  limit: 50,
  offset: 0,
});
const props = await carbide.metadata.listProperties();
const backlinks = await carbide.metadata.getBacklinks("note.md");
const stats = await carbide.metadata.getStats("note.md");

// Tasks (requires tasks:read permission)
const tasks = await carbide.tasks.query({
  filter: {
    type: "atom",
    filter: { property: "status", operator: "neq", value: "done" },
  },
  sort: [],
  limit: 200,
  offset: 0,
});

// Sections (requires sections:read permission) — heading rows with their lines
const sections = await carbide.sections.query({
  title: "draft",
  level_min: 2,
  level_max: 2,
  limit: 200,
});

// Settings
const val = await carbide.settings.get("my_key");
await carbide.settings.set("my_key", "value");

// Events
const cbId = await carbide.events.on("file-created", (data) => {
  /* ... */
});
await carbide.events.off(cbId);

// Diagnostics
await carbide.diagnostics.push("file.md", [
  {
    range: { start: { line: 1, character: 0 }, end: { line: 1, character: 5 } },
    message: "issue",
    severity: "warning",
  },
]);
await carbide.diagnostics.clear("file.md");

// Network (requires network:fetch permission)
const response = await carbide.network.fetch("https://api.example.com/data", {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ query: "hello" }),
});
// response = { status: 200, headers: { ... }, body: "..." }

// AI (requires ai:execute permission)
const result = await carbide.ai.execute({
  prompt: "Summarize this note",
  mode: "ask", // "ask" (default) or "edit"
});
// result = { success: true, output: "...", error: null }
```

See `docs/example-plugins/latex-snippets/` for a complete example using the SDK.

---

## RPC API Reference

Plugins communicate with the host through `postMessage` RPC. Every call sends a JSON message to `window.parent` and receives a response. The SDK (above) wraps this — use it instead of raw RPC when possible.

### RPC Client Boilerplate

If you prefer not to use the SDK, paste this into your `index.html` `<script>` block:

```js
const rpc = {
  _pending: new Map(),
  send(method, ...params) {
    const id = crypto.randomUUID();
    window.parent.postMessage({ id, method, params }, "*");
    return new Promise((resolve, reject) => {
      this._pending.set(id, { resolve, reject });
    });
  },
  _handle(event) {
    const { id, result, error } = event.data;
    if (!id || !this._pending.has(id)) return;
    const { resolve, reject } = this._pending.get(id);
    this._pending.delete(id);
    if (error) reject(new Error(error));
    else resolve(result);
  },
};
window.addEventListener("message", (e) => rpc._handle(e));
```

### vault.\*

Requires `fs:read` and/or `fs:write`.

```js
// Read a note's markdown content
const content = await rpc.send("vault.read", "path/to/note.md");

// List all note paths in the vault
const paths = await rpc.send("vault.list");

// Create a new note (fs:write)
await rpc.send("vault.create", "path/to/new.md", "# Title\n\nContent");

// Overwrite a note (fs:write)
await rpc.send("vault.modify", "path/to/note.md", "new content");

// Delete a note (fs:write)
await rpc.send("vault.delete", "path/to/note.md");

// Get the vault root path (fs:read)
const root = await rpc.send("vault.get_root");
```

### editor.\*

Requires `editor:read` and/or `editor:modify`. Only works when a note is open.

```js
// Get full markdown of active note
const markdown = await rpc.send("editor.get_value");

// Get selected text
const selection = await rpc.send("editor.get_selection");

// Replace entire note content (editor:modify)
await rpc.send("editor.set_value", "# Replaced\n\nNew content");

// Replace current selection with text (editor:modify)
await rpc.send("editor.replace_selection", "inserted text");
```

### commands.\*

Requires `commands:register`.

```js
// Register a command (appears in command palette)
await rpc.send("commands.register", {
  id: "do-thing", // becomes "<plugin-id>:do-thing"
  label: "Do the Thing",
  description: "Optional longer description",
  keywords: ["thing", "do"],
  icon: "sparkles", // Lucide icon name (optional)
});

// Remove a command
await rpc.send("commands.remove", "do-thing");
```

Commands are executed via pushed messages from the host:

```js
window.addEventListener("message", (event) => {
  if (event.data.method === "command.execute") {
    const command_id = event.data.params[0]; // e.g. "my-plugin:do-thing"
    // handle it
  }
});
```

### ui.\*

```js
// Status bar (ui:statusbar)
await rpc.send("ui.add_statusbar_item", {
  id: "my-item",
  priority: 100,
  initial_text: "Ready",
});
await rpc.send("ui.update_statusbar_item", "my-item", "Updated text");
await rpc.send("ui.remove_statusbar_item", "my-item");

// Side bar view (ui:panel). It opens in the primary side bar with an
// activity bar icon. Users can move it to the secondary side bar or the panel
// from its header's context menu; the plugin does not choose the location.
await rpc.send("ui.add_sidebar_panel", {
  id: "my-panel",
  label: "My Panel",
  icon: "layout-dashboard",
});
await rpc.send("ui.remove_sidebar_panel", "my-panel");

// Ribbon icon (ui:ribbon) — triggers a command on click
await rpc.send("ui.add_ribbon_icon", {
  id: "my-icon",
  icon: "star",
  tooltip: "Do something",
  command: "do-thing", // references your registered command
});
await rpc.send("ui.remove_ribbon_icon", "my-icon");

// Toast notification (no permission required)
await rpc.send("ui.show_notice", { message: "Done!", duration: 3000 });
```

### settings.\*

No permission required (scoped to your plugin's own settings).

```js
// Get a single setting
const value = await rpc.send("settings.get", "some_option");

// Set a setting
await rpc.send("settings.set", "some_option", "new value");

// Get all settings for this plugin
const all = await rpc.send("settings.get_all");
```

### events.\*

Requires `events:subscribe`. Subscribe to vault/editor events pushed by the host.

```js
// Subscribe to an event
await rpc.send("events.on", "file-created", "my-callback-id");
await rpc.send("events.on", "active-file-changed", "file-switch-cb");

// Unsubscribe
await rpc.send("events.off", "my-callback-id");
```

Events arrive as pushed messages:

```js
window.addEventListener("message", (event) => {
  if (event.data.type === "event") {
    const { event: event_name, data, timestamp } = event.data;
    // handle event
  }
});
```

Available events:

| Event                      | Data                       |
| -------------------------- | -------------------------- |
| `file-created`             | `{ path }`                 |
| `file-modified`            | `{ path }`                 |
| `file-deleted`             | `{ path }`                 |
| `file-renamed`             | `{ old_path, new_path }`   |
| `active-file-changed`      | `{ path }`                 |
| `editor-selection-changed` | `{ selection }`            |
| `vault-opened`             | `{ vault_id, vault_path }` |
| `layout-changed`           | `{ active_tabs }`          |
| `note-indexed`             | `{ path }`                 |

### search.\*

Requires `search:read`.

```js
// Full-text search
const hits = await rpc.send("search.fts", "query string", 10);
// hits = [{ path: "note.md", score: 0.95 }, ...]

// List all tags (with counts)
const tags = await rpc.send("search.tags");
// tags = [{ tag: "project", count: 12 }, ...]

// Get notes for a specific tag
const notes = await rpc.send("search.tags", "project");
// notes = ["path/to/note.md", ...]
```

### metadata.\*

Requires `metadata:read`. Query the vault's indexed metadata without parsing files yourself.

```js
// Query notes by frontmatter properties (same as Bases query engine)
const results = await rpc.send("metadata.query", {
  filters: [{ property: "status", operator: "eq", value: "active" }],
  sort: [{ property: "title", descending: false }],
  limit: 50,
  offset: 0,
});
// results = { rows: [...], total: 123 }

// List all frontmatter properties across the vault
const props = await rpc.send("metadata.list_properties");
// props = [{ name: "status", property_type: "string", count: 45 }, ...]

// Get backlinks for a note
const backlinks = await rpc.send("metadata.get_backlinks", "path/to/note.md");
// backlinks = [{ path: "other-note.md" }, ...]

// Get stats for a note
const stats = await rpc.send("metadata.get_stats", "path/to/note.md");
// stats = { word_count, char_count, heading_count, outlink_count, reading_time_secs, last_indexed_at }
```

### tasks.\*

Requires `tasks:read`. Queries the vault's task index — the checkbox items the Tasks panel shows.

```js
// Every open task
const tasks = await rpc.send("tasks.query", {
  filter: {
    type: "atom",
    filter: { property: "status", operator: "neq", value: "done" },
  },
  sort: [],
  limit: 200,
  offset: 0,
});
// tasks = [{ id, path, text, status, due_date, line_number, section }, ...]
```

`filter` is a `FilterExpr` — `null` for everything, or one of:

```js
{ type: "atom", filter: { property, operator, value } }
{ type: "and", operands: [ /* FilterExpr */ ] }
{ type: "or",  operands: [ /* FilterExpr */ ] }
{ type: "not", operand: /* FilterExpr */ }
```

Atom properties: `status` (`todo`/`doing`/`done`), `due_date`, `path`, `text`, `section`.

Operators: `eq`, `neq`, `contains`, `under` (property equals the value or sits under it as a path), `gt`, `lt`, `gte`, `lte`, `starts_with`.

`due_date` values may use date sentinels, resolved against the local date:

| Sentinel                                    | Resolves to                              |
| ------------------------------------------- | ---------------------------------------- |
| `__today__`                                 | today                                    |
| `__today_plus_N__`                          | today + N days (e.g. `__today_plus_7__`) |
| `__week_start__` / `__week_end__`           | Monday / Sunday of the current week      |
| `__last_week_start__` / `__last_week_end__` | Monday / Sunday of the previous week     |

```js
// Overdue and due-today tasks
await rpc.send("tasks.query", {
  filter: {
    type: "and",
    operands: [
      {
        type: "atom",
        filter: { property: "status", operator: "neq", value: "done" },
      },
      {
        type: "atom",
        filter: { property: "due_date", operator: "lte", value: "__today__" },
      },
    ],
  },
  sort: [],
  limit: 50,
  offset: 0,
});
```

Rows are `{ id, path, text, status, due_date, line_number, section }`; `due_date` and `section` are `null` when unset. `limit` is clamped to 500 (default 200) and `offset` defaults to 0. `sort` takes `{ property, descending }` entries and orders server-side — SQLite sorts `NULL` due dates first, so sort client-side if undated rows must sink.

### sections.\*

Requires `sections:read`. Queries the vault's heading index — one row per heading section, with the same 0-based line numbers `note.open` scrolls to.

```js
// Level-2 sections titled like "draft", under "Project A"
const sections = await rpc.send("sections.query", {
  title: "draft",
  level_min: 2,
  level_max: 2,
  heading_path_under: "Project A",
  limit: 200,
});
// sections = [{ note: { path, title, ... }, heading_id, title, level, heading_path, start_line, end_line, word_count }, ...]
```

`filter` is a `SectionFilter` — a structured object, not a query language. Every field is optional:

| Field                | Meaning                                                  |
| -------------------- | -------------------------------------------------------- |
| `title`              | Section title must contain this text (case-insensitive). |
| `title_is_regex`     | Treat `title` as a regex instead of a literal substring. |
| `level_min`          | Lowest heading level kept, inclusive (`1`–`6`).          |
| `level_max`          | Highest heading level kept, inclusive (`1`–`6`).         |
| `path_prefix`        | Only sections whose note path starts with this prefix.   |
| `heading_path_under` | This heading path and everything nested under it.        |
| `min_words`          | Section body must hold at least this many words.         |
| `limit`              | Optional. Defaults to 200, clamped to 500.               |

Rows come back ordered by note path, then `start_line`. `start_line` and `end_line` are 0-based markdown lines — the coordinate `note.open`'s `line` argument takes, so a section row can be opened directly at its heading.

### network.\*

Requires `network:fetch`. Makes HTTP requests through the host-side proxy (the iframe sandbox blocks direct `fetch`/`XMLHttpRequest`).

```js
const response = await rpc.send(
  "network.fetch",
  "https://api.example.com/data",
  {
    method: "POST", // GET (default), POST, PUT, DELETE, PATCH, HEAD
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ query: "hello" }),
  },
);
// response = { status: 200, headers: { "content-type": "application/json" }, body: "..." }
```

**Restrictions:**

- SSRF protection blocks requests to localhost, private IPs (RFC 1918), and `.local`/`.internal` domains
- Request body limit: 1 MB
- Response body limit: 10 MB
- Per-request timeout: 30 seconds
- If `allowed_origins` is set in your manifest, only those origins are allowed

### ai.\*

Requires `ai:execute`. Runs prompts through the user's configured AI provider (CLI-based providers only: Claude Code, Codex, Ollama).

```js
const result = await rpc.send("ai.execute", {
  prompt: "Summarize this text: ...",
  mode: "ask", // "ask" (default) — freeform response; "edit" — returns edited text
});
// result = { success: true, output: "The text discusses...", error: null }
```

- Returns `{ success: false, error: "..." }` if the provider fails or is not configured
- No streaming — the full response is returned when complete
- The run is in the runs list of the assistant under the name of your plugin. If the user stops it, the result is `{ success: false, error: "The AI run was stopped." }`
- A run has no RPC timeout. It ends at the Execution Timeout from settings (300 seconds by default), at a stop, or when your plugin is unloaded
- Uses the vault's default AI provider from settings

### diagnostics.\*

Requires `diagnostics:write`. Push code diagnostics (warnings, errors) for files.

```js
await rpc.send("diagnostics.push", "path/to/file.md", [
  {
    range: {
      start: { line: 1, character: 0 },
      end: { line: 1, character: 10 },
    },
    message: "Broken link",
    severity: "warning",
  },
]);

// Clear diagnostics for a file (or all if no path)
await rpc.send("diagnostics.clear", "path/to/file.md");
```

### mcp.\*

Requires `mcp:access`. List and call the MCP tools that Carbide offers to external agents.

```js
const tools = await rpc.send("mcp.list_tools");
// → [{ name: "read_note", description: "...", mutating: false, inputSchema: { ... } }, ...]

const result = await rpc.send(
  "mcp.call_tool",
  "read_note",
  { vault_id: "...", path: "notes/a.md" }, // tool arguments (optional)
);
// → { content: [{ type: "text", text: "..." }], isError: false }
```

The SDK calls are `carbide.mcp.listTools()` and `carbide.mcp.callTool(name, args)`.

- `mcp.list_tools` needs only `mcp:access`.
- A call to a tool with `mutating: false` also needs `fs:read` or `fs:write`.
- A call to a tool with `mutating: true` also needs `fs:write`.
- A plugin cannot add its own MCP tools.
- `mcp.*` calls have a 60s timeout.

### sidecar.\*

Requires `sidecar:access`. Start and manage external MCP (Model Context Protocol) servers as sidecar processes. This lets plugins delegate heavy work to standalone binaries that speak JSON-RPC over stdin/stdout.

Server IDs are automatically namespaced per plugin — two plugins using `"my-server"` get isolated instances.

```js
// Start an external MCP server
await rpc.send(
  "sidecar.start",
  "server-id", // unique ID for this server instance
  "/path/to/binary", // executable path
  ["--flag", "val"], // command-line args (optional)
  { API_KEY: "..." }, // environment variables (optional)
  "/path/to/workdir", // working directory (optional)
);

// Check server status
const status = await rpc.send("sidecar.status", "server-id");
// → { status: "running", tool_count: 3 }
// → { status: "stopped" }
// → { status: "error", message: "..." }

// Call a tool on the running server
const result = await rpc.send(
  "sidecar.call_tool",
  "server-id",
  "tool_name",
  { input: "data" }, // tool arguments (optional)
);

// Stop the server
await rpc.send("sidecar.stop", "server-id");
```

**Using the SDK** (recommended):

```js
await carbide.sidecar.start(
  "server-id",
  "/path/to/binary",
  ["--flag"],
  { KEY: "val" },
  "/workdir",
);
const status = await carbide.sidecar.status("server-id");
const result = await carbide.sidecar.callTool("server-id", "tool_name", {
  input: "data",
});
await carbide.sidecar.stop("server-id");
```

**Lifetime:** Carbide stops the servers of a plugin when the plugin is disabled, uninstalled or reloaded, and when the vault closes.

**Timeouts:** `sidecar.start`, `sidecar.stop`, and `sidecar.status` have a 30s timeout. `sidecar.call_tool` has a 120s timeout for long-running operations.

**MCP protocol:** The binary must implement the [MCP specification](https://spec.modelcontextprotocol.io/) over stdio — JSON-RPC 2.0 messages, one per line. The host sends `initialize`, `notifications/initialized`, and `tools/list` on startup. After initialization, `tools/call` is used for tool invocations.

---

## Lifecycle Messages

The host sends lifecycle messages to your iframe:

```js
window.addEventListener("message", (event) => {
  if (event.data.method === "lifecycle.activate") {
    // Plugin is being loaded — initialize
  }
  if (event.data.method === "lifecycle.deactivate") {
    // Plugin is being unloaded — clean up
  }
});
```

---

## Plugin Manager Controls

The plugin manager sidebar provides these controls per plugin:

- **Enable/Disable** — toggles the plugin on/off (persisted across sessions)
- **Load** (play icon) — loads an enabled-but-idle plugin
- **Unload** (stop icon) — unloads a running plugin without disabling it
- **Reload** (rotate icon) — unloads and re-loads, useful during development

---

## Bundled Plugins

Carbide ships a set of example and utility plugins you can enable from the plugin
manager without installing anything:

| Plugin               | What it does                                                                 |
| -------------------- | ---------------------------------------------------------------------------- |
| **Auto-Tag**         | Auto-prefix configured words with `#`.                                       |
| **HTML Strip**       | Strip styles, scripts, and metadata from HTML.                               |
| **HTML to Markdown** | Convert HTML to Markdown via Turndown.                                       |
| **Marquee**          | A scrolling to-do marquee fed by a task query, tag filter, and Bases filter. |
| **PDF Export**       | Export a note to PDF with Mermaid and LaTeX.                                 |
| **Slides Export**    | Export a note to a slide-deck PDF, split on `---`.                           |
| **Smart Templates**  | Context-aware Handlebars templates with live preview.                        |
| **Wiki Compiler**    | Compile vault notes into an interlinked wiki via an LLM.                     |

## Plugin Help

Carbide serves your plugin's documentation to MCP clients as a resource at
`carbide://plugin/<id>/help`, alongside the app guides at `carbide://help/<slug>`.

Drop a `README.md` in your plugin folder and it is used verbatim. To keep the docs
elsewhere, point `docs` at the file:

```json
{
  "id": "my-plugin",
  "docs": "docs/help.md"
}
```

The path is relative to the plugin folder; absolute paths and `..` segments are
rejected. When no docs file is found, Carbide synthesises help from the manifest —
name, description, version, author, permissions, and the `contributes.settings`
schema — so every plugin has something to serve.

## Marketplace

The plugin manager includes a **Marketplace** browser for installing third-party
plugins from a registry:

- Set the registry **URL**, then **Refresh** to fetch its listings.
- **Install** a listing into the current vault, or **Update** when a newer
  version than the one you have is available (installed versions are tracked and
  compared automatically).

Installed plugins land under `<vault>/.carbide/plugins/` just like ones you author
by hand.

## File Layout

```
<vault>/.carbide/plugins/<id>/
  manifest.json    — metadata, permissions, contributions
  index.html       — plugin entry point (runs in iframe)
  styles.css       — optional styles (for sidebar panels, etc.)
  assets/          — optional static files
```

All files are served via the `carbide-plugin://<id>/` URI scheme.

---

## Tips

- **IDs are namespaced.** When you register command `"do-thing"`, it becomes `"<plugin-id>:do-thing"` in the host. Command execution messages use the full namespaced ID.
- **No ambient network access.** The iframe sandbox blocks `fetch`, `XMLHttpRequest`, and WebSocket. Use `network.fetch` RPC (requires `network:fetch` permission) to make HTTP requests through the host-side proxy. Set `allowed_origins` in your manifest to restrict which domains your plugin can reach.
- **Settings in manifest.** Declare `contributes.settings` in your manifest to let users configure your plugin. Read them at runtime via `settings.get`. Available setting types: `"string"`, `"number"`, `"boolean"`, `"select"`, `"textarea"`. Optional fields: `placeholder` (hint text for string/number/textarea), `min`/`max` (numeric bounds — values are clamped on save), `options` (for select type).
- **Event backpressure.** The host queues up to 64 events per plugin. High-frequency events like `editor-selection-changed` are debounced (50ms).
- **RPC timeouts.** RPC calls time out. Most calls time out after 5 seconds. These calls have a different limit: 30 seconds for `vault.read`, `vault.list`, `vault.create`, `vault.modify`, `vault.delete`, `export.save_binary`, `network.fetch`, `sidecar.start`, `sidecar.stop` and `sidecar.status`; 60 seconds for `mcp.*`; 120 seconds for `sidecar.call_tool`. `ai.*` has no RPC timeout: an AI run ends at the Execution Timeout from settings. If a call exceeds its timeout, the host rejects it with `RpcTimeoutError`. Design your plugin to handle timeout rejections gracefully.
- **RPC rate limiting.** Each plugin is limited to 100 RPC calls per minute (sliding window). Exceeding the limit rejects calls with a rate-limit error until the window advances. Batch your operations where possible to stay within the budget.
- **Error auto-disable.** The host tracks errors in two ways: burst-based (5+ errors in 15 seconds → auto-disable) and consecutive (10 consecutive RPC errors without a success → auto-disable). A successful RPC call resets the consecutive counter. If your plugin is auto-disabled, fix the issue and re-enable it from the plugin manager.
- **Console debugging.** Your plugin runs in a hidden iframe. Use the browser devtools (Tauri's webview inspector) to see `console.log` output from your plugin.
