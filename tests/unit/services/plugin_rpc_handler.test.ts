import { describe, expect, it, vi, beforeEach } from "vitest";
import { PluginRpcHandler } from "$lib/features/plugin/application/plugin_rpc_handler";
import type { PluginRpcContext } from "$lib/features/plugin/application/plugin_rpc_handler";
import type { PluginSettingsService } from "$lib/features/plugin/application/plugin_settings_service";
import type { PluginManifest, SidebarView } from "$lib/features/plugin/ports";
import { PluginEventBus } from "$lib/features/plugin/application/plugin_event_bus";

vi.mock("svelte-sonner", () => ({ toast: { info: vi.fn() } }));
import { toast } from "svelte-sonner";

function make_manifest(permissions: string[]): PluginManifest {
  return {
    id: "test-plugin",
    name: "Test Plugin",
    version: "0.1.0",
    permissions,
    entry: "index.js",
  } as unknown as PluginManifest;
}

function make_context() {
  const read_note = vi.fn();
  const create_note = vi.fn();
  const write_note = vi.fn();
  const delete_note = vi.fn();
  const apply_ai_output = vi.fn();
  const get_ai_context = vi.fn();
  const plugin = {
    register_command: vi.fn(),
    unregister_command: vi.fn(),
    register_slash_command: vi.fn(),
    unregister_slash_command: vi.fn(),
    register_status_bar_item: vi.fn(),
    update_status_bar_item: vi.fn(),
    unregister_status_bar_item: vi.fn(),
    register_sidebar_view: vi.fn(),
    unregister_sidebar_view: vi.fn(),
    register_ribbon_icon: vi.fn(),
    unregister_ribbon_icon: vi.fn(),
    register_settings_tab: vi.fn(),
  };

  const read_asset = vi.fn();
  const list_notes = vi.fn();

  const context: PluginRpcContext = {
    services: {
      note: {
        read_note,
        create_note,
        write_note,
        delete_note,
        read_asset,
        list_notes,
      },
      editor: {
        apply_ai_output,
        get_ai_context,
      },
      plugin,
    },
    stores: {
      notes: { notes: [] },
      editor: { open_note: null },
      tab: { active_tab: null },
      vault: { vault: { path: "/test/vault" } },
    },
  };

  return {
    context,
    plugin,
    read_note,
    create_note,
    write_note,
    delete_note,
    read_asset,
    list_notes,
    apply_ai_output,
    get_ai_context,
  };
}

function make_settings_service(granted_permissions: string[] = []) {
  return {
    get_setting: vi.fn().mockResolvedValue("stored-value"),
    set_setting: vi.fn().mockResolvedValue(undefined),
    get_all_settings: vi.fn().mockResolvedValue({ theme: "dark", count: 1 }),
    is_permission_granted: vi.fn((_plugin_id: string, permission: string) =>
      granted_permissions.includes(permission),
    ),
  };
}

const PLUGIN_ID = "test-plugin";

describe("PluginRpcHandler", () => {
  let ctx: ReturnType<typeof make_context>;
  let handler: PluginRpcHandler;

  beforeEach(() => {
    ctx = make_context();
    handler = new PluginRpcHandler(ctx.context);
  });

  function grant_permissions(...permissions: string[]) {
    const svc = make_settings_service(permissions);
    handler.set_settings_service(svc as unknown as PluginSettingsService);
    return svc;
  }

  describe("vault.*", () => {
    it("reads notes when fs:read is granted", async () => {
      const svc = grant_permissions("fs:read");
      ctx.read_note.mockResolvedValueOnce({
        markdown: "# Test",
      });

      const manifest = make_manifest(["fs:read"]);
      const response = await handler.handle_request(PLUGIN_ID, manifest, {
        id: "v1",
        method: "vault.read",
        params: ["notes/test.md"],
      });

      expect(response.error).toBeUndefined();
      expect(response.result).toBe("# Test");
      expect(svc.is_permission_granted).toHaveBeenCalledWith(
        PLUGIN_ID,
        "fs:read",
      );
      expect(ctx.read_note).toHaveBeenCalled();
    });

    it("blocks vault access when fs permission is requested but not granted", async () => {
      grant_permissions();

      const manifest = make_manifest(["fs:read"]);
      const response = await handler.handle_request(PLUGIN_ID, manifest, {
        id: "v2",
        method: "vault.list",
        params: [],
      });

      expect(response.error).toMatch(
        /Missing one of required permissions: fs:read, fs:write/,
      );
    });

    it("blocks vault writes when only fs:read is granted", async () => {
      grant_permissions("fs:read");

      const manifest = make_manifest(["fs:read", "fs:write"]);
      const response = await handler.handle_request(PLUGIN_ID, manifest, {
        id: "v3",
        method: "vault.create",
        params: ["notes/test.md", "# Test"],
      });

      expect(response.error).toMatch(/Missing fs:write permission/);
    });

    it("reads asset via vault.read_asset", async () => {
      grant_permissions("fs:read");
      ctx.read_asset.mockResolvedValue({
        data: "aGVsbG8=",
        mime_type: "image/png",
      });

      const manifest = make_manifest(["fs:read"]);
      const response = await handler.handle_request(PLUGIN_ID, manifest, {
        id: "v4",
        method: "vault.read_asset",
        params: ["assets/image.png"],
      });

      expect(response.error).toBeUndefined();
      expect(response.result).toEqual({
        data: "aGVsbG8=",
        mime_type: "image/png",
      });
      expect(ctx.read_asset).toHaveBeenCalledWith("assets/image.png");
    });

    it("lists notes from backend via vault.list", async () => {
      grant_permissions("fs:read");
      ctx.list_notes.mockResolvedValue([
        "notes/hello.md",
        "templates/daily.md",
      ]);

      const manifest = make_manifest(["fs:read"]);
      const response = await handler.handle_request(PLUGIN_ID, manifest, {
        id: "v5",
        method: "vault.list",
        params: [],
      });

      expect(response.error).toBeUndefined();
      expect(response.result).toEqual(["notes/hello.md", "templates/daily.md"]);
      expect(ctx.list_notes).toHaveBeenCalled();
    });

    it("returns vault root path via vault.get_root", async () => {
      grant_permissions("fs:read");
      const manifest = make_manifest(["fs:read"]);
      const response = await handler.handle_request(PLUGIN_ID, manifest, {
        id: "v6",
        method: "vault.get_root",
        params: [],
      });

      expect(response.error).toBeUndefined();
      expect(response.result).toBe("/test/vault");
    });

    it("errors on vault.get_root when no vault is active", async () => {
      grant_permissions("fs:read");
      ctx.context.stores.vault.vault = null;
      const manifest = make_manifest(["fs:read"]);
      const response = await handler.handle_request(PLUGIN_ID, manifest, {
        id: "v7",
        method: "vault.get_root",
        params: [],
      });

      expect(response.error).toContain("No active vault");
    });
  });

  describe("editor.*", () => {
    it("returns editor content when editor:read is granted", async () => {
      grant_permissions("editor:read");
      ctx.context.stores.editor.open_note = {
        markdown: "# Active",
        meta: { path: "test.md", name: "test" },
      };

      const manifest = make_manifest(["editor:read"]);
      const response = await handler.handle_request(PLUGIN_ID, manifest, {
        id: "ed1",
        method: "editor.get_value",
        params: [],
      });

      expect(response.error).toBeUndefined();
      expect(response.result).toBe("# Active");
    });

    it("blocks editor writes when editor:modify is not granted", async () => {
      grant_permissions("editor:read");
      ctx.context.stores.editor.open_note = {
        markdown: "# Active",
        meta: { path: "test.md", name: "test" },
      };

      const manifest = make_manifest(["editor:read", "editor:modify"]);
      const response = await handler.handle_request(PLUGIN_ID, manifest, {
        id: "ed2",
        method: "editor.set_value",
        params: ["# Updated"],
      });

      expect(response.error).toMatch(/Missing editor:modify permission/);
    });

    it("returns file info via editor.get_info", async () => {
      grant_permissions("editor:read");
      ctx.context.stores.editor.open_note = {
        markdown: "# Active",
        meta: { path: "notes/hello.md", name: "hello" },
      };

      const manifest = make_manifest(["editor:read"]);
      const response = await handler.handle_request(PLUGIN_ID, manifest, {
        id: "ed3",
        method: "editor.get_info",
        params: [],
      });

      expect(response.error).toBeUndefined();
      expect(response.result).toEqual({
        path: "notes/hello.md",
        name: "hello",
      });
    });

    it("returns file info from document tab when no open note", async () => {
      grant_permissions("editor:read");
      ctx.context.stores.editor.open_note = null;
      ctx.context.stores.tab.active_tab = {
        kind: "document",
        file_path: "vault/docs/page.html",
        file_type: "html",
      };

      const manifest = make_manifest(["editor:read"]);
      const response = await handler.handle_request(PLUGIN_ID, manifest, {
        id: "ed-doc",
        method: "editor.get_info",
        params: [],
      });

      expect(response.error).toBeUndefined();
      expect(response.result).toEqual({
        path: "vault/docs/page.html",
        name: "page.html",
      });
    });

    it("throws when no open note and no document tab", async () => {
      grant_permissions("editor:read");
      ctx.context.stores.editor.open_note = null;
      ctx.context.stores.tab.active_tab = null;

      const manifest = make_manifest(["editor:read"]);
      const response = await handler.handle_request(PLUGIN_ID, manifest, {
        id: "ed-none",
        method: "editor.get_info",
        params: [],
      });

      expect(response.error).toMatch(/No active editor/);
    });
  });

  describe("commands.register optional fields", () => {
    it("registers a command without description, keywords, or icon", async () => {
      grant_permissions("commands:register");
      const manifest = make_manifest(["commands:register"]);
      const response = await handler.handle_request(PLUGIN_ID, manifest, {
        id: "cmd1",
        method: "commands.register",
        params: [{ id: "test-cmd", label: "Test Command" }],
      });

      expect(response.error).toBeUndefined();
      expect(response.result).toEqual({ success: true });
      expect(ctx.plugin.register_command).toHaveBeenCalledWith(
        expect.objectContaining({
          id: `${PLUGIN_ID}:test-cmd`,
          label: "Test Command",
          description: "",
          keywords: [],
          icon: "puzzle",
        }),
      );
    });
  });

  describe("commands.remove", () => {
    it("removes a previously registered command", async () => {
      grant_permissions("commands:register");
      const manifest = make_manifest(["commands:register"]);
      const response = await handler.handle_request(PLUGIN_ID, manifest, {
        id: "1",
        method: "commands.remove",
        params: ["my-command"],
      });

      expect(response.error).toBeUndefined();
      expect(response.result).toEqual({ success: true });
      expect(ctx.plugin.unregister_command).toHaveBeenCalledWith(
        `${PLUGIN_ID}:my-command`,
      );
    });

    it("throws when commands:register is requested but not granted", async () => {
      grant_permissions();
      const manifest = make_manifest(["commands:register"]);
      const response = await handler.handle_request(PLUGIN_ID, manifest, {
        id: "1",
        method: "commands.remove",
        params: ["my-command"],
      });

      expect(response.error).toMatch(/Missing commands:register permission/);
      expect(ctx.plugin.unregister_command).not.toHaveBeenCalled();
    });
  });

  describe("ui.add_sidebar_panel", () => {
    it("registers a sidebar view with namespaced id", async () => {
      grant_permissions("ui:panel");
      const manifest = make_manifest(["ui:panel"]);
      const response = await handler.handle_request(PLUGIN_ID, manifest, {
        id: "2",
        method: "ui.add_sidebar_panel",
        params: [{ id: "my-panel", label: "My Panel", icon: {} }],
      });

      expect(response.error).toBeUndefined();
      expect(response.result).toEqual({ success: true });
      expect(ctx.plugin.register_sidebar_view).toHaveBeenCalledOnce();
      const call = ctx.plugin.register_sidebar_view.mock.calls[0]?.[0] as
        | SidebarView
        | undefined;
      expect(call?.id).toBe(`${PLUGIN_ID}:my-panel`);
      expect(call?.label).toBe("My Panel");
    });

    it("throws when ui:panel is requested but not granted", async () => {
      grant_permissions();
      const manifest = make_manifest(["ui:panel"]);
      const response = await handler.handle_request(PLUGIN_ID, manifest, {
        id: "2",
        method: "ui.add_sidebar_panel",
        params: [{ id: "my-panel", label: "My Panel", icon: {} }],
      });

      expect(response.error).toMatch(/Missing ui:panel permission/);
      expect(ctx.plugin.register_sidebar_view).not.toHaveBeenCalled();
    });
  });

  describe("ui.remove_statusbar_item", () => {
    it("unregisters a status bar item", async () => {
      grant_permissions("ui:statusbar");
      const manifest = make_manifest(["ui:statusbar"]);
      const response = await handler.handle_request(PLUGIN_ID, manifest, {
        id: "3",
        method: "ui.remove_statusbar_item",
        params: ["my-item"],
      });

      expect(response.error).toBeUndefined();
      expect(response.result).toEqual({ success: true });
      expect(ctx.plugin.unregister_status_bar_item).toHaveBeenCalledWith(
        `${PLUGIN_ID}:my-item`,
      );
    });

    it("throws when ui:statusbar is requested but not granted", async () => {
      grant_permissions();
      const manifest = make_manifest(["ui:statusbar"]);
      const response = await handler.handle_request(PLUGIN_ID, manifest, {
        id: "3",
        method: "ui.remove_statusbar_item",
        params: ["my-item"],
      });

      expect(response.error).toMatch(/Missing ui:statusbar permission/);
      expect(ctx.plugin.unregister_status_bar_item).not.toHaveBeenCalled();
    });
  });

  describe("ui.remove_sidebar_panel", () => {
    it("unregisters a sidebar view", async () => {
      grant_permissions("ui:panel");
      const manifest = make_manifest(["ui:panel"]);
      const response = await handler.handle_request(PLUGIN_ID, manifest, {
        id: "4",
        method: "ui.remove_sidebar_panel",
        params: ["my-panel"],
      });

      expect(response.error).toBeUndefined();
      expect(response.result).toEqual({ success: true });
      expect(ctx.plugin.unregister_sidebar_view).toHaveBeenCalledWith(
        `${PLUGIN_ID}:my-panel`,
      );
    });

    it("throws when ui:panel is requested but not granted", async () => {
      grant_permissions();
      const manifest = make_manifest(["ui:panel"]);
      const response = await handler.handle_request(PLUGIN_ID, manifest, {
        id: "4",
        method: "ui.remove_sidebar_panel",
        params: ["my-panel"],
      });

      expect(response.error).toMatch(/Missing ui:panel permission/);
      expect(ctx.plugin.unregister_sidebar_view).not.toHaveBeenCalled();
    });
  });

  describe("ui.show_notice", () => {
    it("dispatches a toast with the given message", async () => {
      const manifest = make_manifest([]);
      const response = await handler.handle_request(PLUGIN_ID, manifest, {
        id: "5",
        method: "ui.show_notice",
        params: [{ message: "Hello from plugin", duration: 3000 }],
      });

      expect(response.error).toBeUndefined();
      expect(response.result).toEqual({ success: true });
      expect(vi.mocked(toast.info)).toHaveBeenCalledWith("Hello from plugin", {
        duration: 3000,
      });
    });

    it("uses default duration when not provided", async () => {
      const manifest = make_manifest([]);
      await handler.handle_request(PLUGIN_ID, manifest, {
        id: "5",
        method: "ui.show_notice",
        params: [{ message: "Notice" }],
      });

      expect(vi.mocked(toast.info)).toHaveBeenCalledWith("Notice", {
        duration: 4000,
      });
    });

    it("returns error when message is missing", async () => {
      const manifest = make_manifest([]);
      const response = await handler.handle_request(PLUGIN_ID, manifest, {
        id: "5",
        method: "ui.show_notice",
        params: [{}],
      });

      expect(response.error).toMatch(/Missing message parameter/);
    });
  });

  describe("settings.*", () => {
    it("settings.get returns a setting value without permission check", async () => {
      const svc = grant_permissions();

      const manifest = make_manifest([]);
      const response = await handler.handle_request(PLUGIN_ID, manifest, {
        id: "s1",
        method: "settings.get",
        params: ["theme"],
      });

      expect(response.error).toBeUndefined();
      expect(response.result).toBe("stored-value");
      expect(svc.get_setting).toHaveBeenCalledWith(PLUGIN_ID, "theme");
    });

    it("settings.set writes a setting and returns success", async () => {
      const svc = grant_permissions();

      const manifest = make_manifest([]);
      const response = await handler.handle_request(PLUGIN_ID, manifest, {
        id: "s2",
        method: "settings.set",
        params: ["theme", "light"],
      });

      expect(response.error).toBeUndefined();
      expect(response.result).toEqual({ success: true });
      expect(svc.set_setting).toHaveBeenCalledWith(PLUGIN_ID, "theme", "light");
    });

    it("settings.get_all returns all settings for the plugin", async () => {
      const svc = grant_permissions();

      const manifest = make_manifest([]);
      const response = await handler.handle_request(PLUGIN_ID, manifest, {
        id: "s3",
        method: "settings.get_all",
        params: [],
      });

      expect(response.error).toBeUndefined();
      expect(response.result).toEqual({ theme: "dark", count: 1 });
      expect(svc.get_all_settings).toHaveBeenCalledWith(PLUGIN_ID);
    });

    it("settings.* errors when settings service not initialized", async () => {
      const manifest = make_manifest([]);
      const response = await handler.handle_request(PLUGIN_ID, manifest, {
        id: "s4",
        method: "settings.get",
        params: ["key"],
      });

      expect(response.error).toMatch(/Settings service not initialized/);
    });

    it("settings.register_tab registers a settings tab with given label", async () => {
      grant_permissions("settings:register");

      const manifest = make_manifest(["settings:register"]);
      const response = await handler.handle_request(PLUGIN_ID, manifest, {
        id: "s5",
        method: "settings.register_tab",
        params: [{ label: "My Settings" }],
      });

      expect(response.error).toBeUndefined();
      expect(response.result).toEqual({ success: true });
      expect(ctx.plugin.register_settings_tab).toHaveBeenCalledWith({
        plugin_id: PLUGIN_ID,
        label: "My Settings",
        icon: undefined,
        settings_schema: [],
      });
    });

    it("settings.register_tab falls back to manifest name when label not provided", async () => {
      grant_permissions("settings:register");

      const manifest = make_manifest(["settings:register"]);
      const response = await handler.handle_request(PLUGIN_ID, manifest, {
        id: "s6",
        method: "settings.register_tab",
        params: [{}],
      });

      expect(response.error).toBeUndefined();
      expect(ctx.plugin.register_settings_tab).toHaveBeenCalledWith({
        plugin_id: PLUGIN_ID,
        label: manifest.name,
        icon: undefined,
        settings_schema: [],
      });
    });

    it("settings.register_tab keeps runtime schema from declarative properties", async () => {
      grant_permissions("settings:register");

      const manifest = make_manifest(["settings:register"]);
      const response = await handler.handle_request(PLUGIN_ID, manifest, {
        id: "s6b",
        method: "settings.register_tab",
        params: [
          {
            label: "Dynamic Settings",
            properties: {
              folder: {
                type: "string",
                label: "Folder",
                default: "daily/",
              },
              show_reading_time: {
                type: "boolean",
                label: "Show reading time",
                default: true,
              },
            },
          },
        ],
      });

      expect(response.error).toBeUndefined();
      expect(ctx.plugin.register_settings_tab).toHaveBeenCalledWith({
        plugin_id: PLUGIN_ID,
        label: "Dynamic Settings",
        icon: undefined,
        settings_schema: [
          {
            key: "folder",
            type: "string",
            label: "Folder",
            default: "daily/",
          },
          {
            key: "show_reading_time",
            type: "boolean",
            label: "Show reading time",
            default: true,
          },
        ],
      });
    });

    it("settings.register_tab throws when settings:register is requested but not granted", async () => {
      grant_permissions();
      const manifest = make_manifest(["settings:register"]);
      const response = await handler.handle_request(PLUGIN_ID, manifest, {
        id: "s7",
        method: "settings.register_tab",
        params: [{ label: "My Settings" }],
      });

      expect(response.error).toMatch(/Missing settings:register permission/);
      expect(ctx.plugin.register_settings_tab).not.toHaveBeenCalled();
    });
  });

  describe("events.*", () => {
    let event_bus: PluginEventBus;

    beforeEach(() => {
      event_bus = new PluginEventBus();
      handler.set_event_bus(event_bus);
    });

    it("events.on subscribes to an event type", async () => {
      grant_permissions("events:subscribe");
      const manifest = make_manifest(["events:subscribe"]);
      const response = await handler.handle_request(PLUGIN_ID, manifest, {
        id: "e1",
        method: "events.on",
        params: ["file-created", "cb-1"],
      });

      expect(response.error).toBeUndefined();
      expect(response.result).toEqual({ success: true });
      expect(event_bus.get_subscription_count(PLUGIN_ID)).toBe(1);
    });

    it("events.off unsubscribes a callback", async () => {
      grant_permissions("events:subscribe");
      const manifest = make_manifest(["events:subscribe"]);
      event_bus.subscribe(PLUGIN_ID, "file-created", "cb-1");

      const response = await handler.handle_request(PLUGIN_ID, manifest, {
        id: "e2",
        method: "events.off",
        params: ["cb-1"],
      });

      expect(response.error).toBeUndefined();
      expect(response.result).toEqual({ success: true });
      expect(event_bus.get_subscription_count(PLUGIN_ID)).toBe(0);
    });

    it("events.* throws when events:subscribe is requested but not granted", async () => {
      grant_permissions();
      const manifest = make_manifest(["events:subscribe"]);
      const response = await handler.handle_request(PLUGIN_ID, manifest, {
        id: "e3",
        method: "events.on",
        params: ["file-created", "cb-1"],
      });

      expect(response.error).toMatch(/Missing events:subscribe permission/);
    });

    it("events.* errors when event bus not initialized", async () => {
      const fresh_handler = new PluginRpcHandler(ctx.context);
      const svc = make_settings_service(["events:subscribe"]);
      fresh_handler.set_settings_service(
        svc as unknown as PluginSettingsService,
      );
      const manifest = make_manifest(["events:subscribe"]);
      const response = await fresh_handler.handle_request(PLUGIN_ID, manifest, {
        id: "e4",
        method: "events.on",
        params: ["file-created", "cb-1"],
      });

      expect(response.error).toMatch(/Event bus not initialized/);
    });
  });

  describe("search.*", () => {
    function make_search_backend() {
      return {
        fts: vi.fn().mockResolvedValue([{ path: "notes/test.md", score: 1.5 }]),
        tags: vi.fn().mockResolvedValue([{ tag: "project", count: 3 }]),
        notes_for_tag: vi.fn().mockResolvedValue(["notes/a.md", "notes/b.md"]),
      };
    }

    it("search.fts returns FTS results when search:read is granted", async () => {
      grant_permissions("search:read");
      const search = make_search_backend();
      ctx.context.search = search;

      const manifest = make_manifest(["search:read"]);
      const response = await handler.handle_request(PLUGIN_ID, manifest, {
        id: "s1",
        method: "search.fts",
        params: ["deadline"],
      });

      expect(response.error).toBeUndefined();
      expect(response.result).toEqual([{ path: "notes/test.md", score: 1.5 }]);
      expect(search.fts).toHaveBeenCalledWith("deadline", undefined);
    });

    it("search.fts passes limit parameter", async () => {
      grant_permissions("search:read");
      const search = make_search_backend();
      ctx.context.search = search;

      const manifest = make_manifest(["search:read"]);
      await handler.handle_request(PLUGIN_ID, manifest, {
        id: "s2",
        method: "search.fts",
        params: ["query", 10],
      });

      expect(search.fts).toHaveBeenCalledWith("query", 10);
    });

    it("search.tags returns all tags when no argument given", async () => {
      grant_permissions("search:read");
      const search = make_search_backend();
      ctx.context.search = search;

      const manifest = make_manifest(["search:read"]);
      const response = await handler.handle_request(PLUGIN_ID, manifest, {
        id: "s3",
        method: "search.tags",
        params: [],
      });

      expect(response.error).toBeUndefined();
      expect(response.result).toEqual([{ tag: "project", count: 3 }]);
      expect(search.tags).toHaveBeenCalled();
    });

    it("search.tags returns notes for a specific tag", async () => {
      grant_permissions("search:read");
      const search = make_search_backend();
      ctx.context.search = search;

      const manifest = make_manifest(["search:read"]);
      const response = await handler.handle_request(PLUGIN_ID, manifest, {
        id: "s4",
        method: "search.tags",
        params: ["project"],
      });

      expect(response.error).toBeUndefined();
      expect(response.result).toEqual(["notes/a.md", "notes/b.md"]);
      expect(search.notes_for_tag).toHaveBeenCalledWith("project");
    });

    it("search.* blocks when search:read is not granted", async () => {
      grant_permissions();
      ctx.context.search = make_search_backend();

      const manifest = make_manifest(["search:read"]);
      const response = await handler.handle_request(PLUGIN_ID, manifest, {
        id: "s5",
        method: "search.fts",
        params: ["query"],
      });

      expect(response.error).toMatch(/Missing search:read permission/);
    });

    it("search.* errors when search backend not initialized", async () => {
      grant_permissions("search:read");

      const manifest = make_manifest(["search:read"]);
      const response = await handler.handle_request(PLUGIN_ID, manifest, {
        id: "s6",
        method: "search.fts",
        params: ["query"],
      });

      expect(response.error).toMatch(/Search backend not initialized/);
    });
  });

  describe("metadata.*", () => {
    function make_metadata_backend() {
      return {
        query: vi.fn().mockResolvedValue({ rows: [], total: 0 }),
        list_properties: vi.fn().mockResolvedValue([
          {
            name: "status",
            property_type: "string",
            count: 5,
            unique_values: null,
          },
        ]),
        get_backlinks: vi
          .fn()
          .mockResolvedValue([{ path: "notes/linking.md" }]),
        get_stats: vi.fn().mockResolvedValue({
          word_count: 120,
          char_count: 800,
          heading_count: 3,
          outlink_count: 2,
          reading_time_secs: 48,
          last_indexed_at: 1700000000,
        }),
        get_file_cache: vi.fn().mockResolvedValue({
          frontmatter: { title: ["Cache Test", "string"] },
          tags: ["rust"],
          headings: [{ level: 1, text: "Heading", line: 5 }],
          links: [
            {
              target_path: "note-a",
              link_text: "note-a",
              link_type: "wikilink",
              section_heading: null,
              target_anchor: null,
            },
          ],
          embeds: [],
          stats: {
            word_count: 120,
            char_count: 800,
            heading_count: 1,
            outlink_count: 1,
            reading_time_secs: 48,
            task_count: 0,
            tasks_done: 0,
            tasks_todo: 0,
            next_due_date: null,
            last_indexed_at: 1700000000,
          },
          ctime_ms: 50,
          mtime_ms: 100,
          size_bytes: 256,
        }),
      };
    }

    it("metadata.query returns results when metadata:read is granted", async () => {
      grant_permissions("metadata:read");
      const metadata = make_metadata_backend();
      ctx.context.metadata = metadata;

      const manifest = make_manifest(["metadata:read"]);
      const query = { filters: [], sort: [], limit: 10, offset: 0 };
      const response = await handler.handle_request(PLUGIN_ID, manifest, {
        id: "m1",
        method: "metadata.query",
        params: [query],
      });

      expect(response.error).toBeUndefined();
      expect(response.result).toEqual({ rows: [], total: 0 });
      expect(metadata.query).toHaveBeenCalledWith(query);
    });

    it("metadata.list_properties returns results when metadata:read is granted", async () => {
      grant_permissions("metadata:read");
      const metadata = make_metadata_backend();
      ctx.context.metadata = metadata;

      const manifest = make_manifest(["metadata:read"]);
      const response = await handler.handle_request(PLUGIN_ID, manifest, {
        id: "m2",
        method: "metadata.list_properties",
        params: [],
      });

      expect(response.error).toBeUndefined();
      expect(response.result).toEqual([
        {
          name: "status",
          property_type: "string",
          count: 5,
          unique_values: null,
        },
      ]);
      expect(metadata.list_properties).toHaveBeenCalled();
    });

    it("metadata.get_backlinks returns results when metadata:read is granted", async () => {
      grant_permissions("metadata:read");
      const metadata = make_metadata_backend();
      ctx.context.metadata = metadata;

      const manifest = make_manifest(["metadata:read"]);
      const response = await handler.handle_request(PLUGIN_ID, manifest, {
        id: "m3",
        method: "metadata.get_backlinks",
        params: ["notes/target.md"],
      });

      expect(response.error).toBeUndefined();
      expect(response.result).toEqual([{ path: "notes/linking.md" }]);
      expect(metadata.get_backlinks).toHaveBeenCalledWith("notes/target.md");
    });

    it("metadata.get_stats returns results when metadata:read is granted", async () => {
      grant_permissions("metadata:read");
      const metadata = make_metadata_backend();
      ctx.context.metadata = metadata;

      const manifest = make_manifest(["metadata:read"]);
      const response = await handler.handle_request(PLUGIN_ID, manifest, {
        id: "m4",
        method: "metadata.get_stats",
        params: ["notes/target.md"],
      });

      expect(response.error).toBeUndefined();
      expect(response.result).toEqual({
        word_count: 120,
        char_count: 800,
        heading_count: 3,
        outlink_count: 2,
        reading_time_secs: 48,
        last_indexed_at: 1700000000,
      });
      expect(metadata.get_stats).toHaveBeenCalledWith("notes/target.md");
    });

    it("metadata.* blocks when metadata:read is not granted", async () => {
      grant_permissions();
      ctx.context.metadata = make_metadata_backend();

      const manifest = make_manifest(["metadata:read"]);
      const response = await handler.handle_request(PLUGIN_ID, manifest, {
        id: "m5",
        method: "metadata.query",
        params: [{ filters: [], sort: [], limit: 10, offset: 0 }],
      });

      expect(response.error).toMatch(/Missing metadata:read permission/);
    });

    it("metadata.list_properties blocks when metadata:read is not granted", async () => {
      grant_permissions();
      ctx.context.metadata = make_metadata_backend();

      const manifest = make_manifest(["metadata:read"]);
      const response = await handler.handle_request(PLUGIN_ID, manifest, {
        id: "m5b",
        method: "metadata.list_properties",
        params: [],
      });

      expect(response.error).toMatch(/Missing metadata:read permission/);
    });

    it("metadata.get_backlinks blocks when metadata:read is not granted", async () => {
      grant_permissions();
      ctx.context.metadata = make_metadata_backend();

      const manifest = make_manifest(["metadata:read"]);
      const response = await handler.handle_request(PLUGIN_ID, manifest, {
        id: "m5c",
        method: "metadata.get_backlinks",
        params: ["notes/target.md"],
      });

      expect(response.error).toMatch(/Missing metadata:read permission/);
    });

    it("metadata.get_stats blocks when metadata:read is not granted", async () => {
      grant_permissions();
      ctx.context.metadata = make_metadata_backend();

      const manifest = make_manifest(["metadata:read"]);
      const response = await handler.handle_request(PLUGIN_ID, manifest, {
        id: "m5d",
        method: "metadata.get_stats",
        params: ["notes/target.md"],
      });

      expect(response.error).toMatch(/Missing metadata:read permission/);
    });

    it("metadata.get_file_cache returns composite cache when metadata:read is granted", async () => {
      grant_permissions("metadata:read");
      const metadata = make_metadata_backend();
      ctx.context.metadata = metadata;

      const manifest = make_manifest(["metadata:read"]);
      const response = await handler.handle_request(PLUGIN_ID, manifest, {
        id: "m-fc1",
        method: "metadata.get_file_cache",
        params: ["notes/target.md"],
      });

      expect(response.error).toBeUndefined();
      expect(response.result).toBeDefined();
      const cache = response.result as Record<string, unknown>;
      expect(cache.ctime_ms).toBe(50);
      expect(cache.mtime_ms).toBe(100);
      expect((cache.headings as unknown[]).length).toBe(1);
      expect(metadata.get_file_cache).toHaveBeenCalledWith("notes/target.md");
    });

    it("metadata.get_file_cache blocks when metadata:read is not granted", async () => {
      grant_permissions();
      ctx.context.metadata = make_metadata_backend();

      const manifest = make_manifest(["metadata:read"]);
      const response = await handler.handle_request(PLUGIN_ID, manifest, {
        id: "m-fc2",
        method: "metadata.get_file_cache",
        params: ["notes/target.md"],
      });

      expect(response.error).toMatch(/Missing metadata:read permission/);
    });

    it("metadata.* errors on unknown action", async () => {
      grant_permissions("metadata:read");
      ctx.context.metadata = make_metadata_backend();

      const manifest = make_manifest(["metadata:read"]);
      const response = await handler.handle_request(PLUGIN_ID, manifest, {
        id: "m6",
        method: "metadata.unknown_action",
        params: [],
      });

      expect(response.error).toMatch(/Unknown metadata action: unknown_action/);
    });

    it("metadata.* errors when metadata backend not initialized", async () => {
      grant_permissions("metadata:read");

      const manifest = make_manifest(["metadata:read"]);
      const response = await handler.handle_request(PLUGIN_ID, manifest, {
        id: "m7",
        method: "metadata.list_properties",
        params: [],
      });

      expect(response.error).toMatch(/Metadata backend not initialized/);
    });
  });

  describe("tasks.*", () => {
    function make_tasks_backend() {
      return {
        query: vi.fn().mockResolvedValue([]),
      };
    }

    it("tasks.query fills defaults when the query is empty", async () => {
      grant_permissions("tasks:read");
      const tasks = make_tasks_backend();
      ctx.context.tasks = tasks;

      const manifest = make_manifest(["tasks:read"]);
      const response = await handler.handle_request(PLUGIN_ID, manifest, {
        id: "t1",
        method: "tasks.query",
        params: [{}],
      });

      expect(response.error).toBeUndefined();
      expect(response.result).toEqual([]);
      expect(tasks.query).toHaveBeenCalledWith({
        filter: null,
        sort: [],
        limit: 200,
        offset: 0,
      });
    });

    it("tasks.query clamps limit to the supported range", async () => {
      grant_permissions("tasks:read");
      const tasks = make_tasks_backend();
      ctx.context.tasks = tasks;

      const manifest = make_manifest(["tasks:read"]);
      await handler.handle_request(PLUGIN_ID, manifest, {
        id: "t2",
        method: "tasks.query",
        params: [{ limit: 5000 }],
      });
      await handler.handle_request(PLUGIN_ID, manifest, {
        id: "t3",
        method: "tasks.query",
        params: [{ limit: 0 }],
      });

      expect(tasks.query).toHaveBeenNthCalledWith(1, {
        filter: null,
        sort: [],
        limit: 500,
        offset: 0,
      });
      expect(tasks.query).toHaveBeenNthCalledWith(2, {
        filter: null,
        sort: [],
        limit: 1,
        offset: 0,
      });
    });

    it("tasks.query passes a complete query through unchanged", async () => {
      grant_permissions("tasks:read");
      const tasks = make_tasks_backend();
      ctx.context.tasks = tasks;

      const manifest = make_manifest(["tasks:read"]);
      const query = {
        filter: {
          type: "atom",
          filter: { property: "status", operator: "neq", value: "done" },
        },
        sort: [],
        limit: 10,
        offset: 5,
      };
      const response = await handler.handle_request(PLUGIN_ID, manifest, {
        id: "t4",
        method: "tasks.query",
        params: [query],
      });

      expect(response.error).toBeUndefined();
      expect(tasks.query).toHaveBeenCalledWith(query);
    });

    it("tasks.query rejects a non-object query", async () => {
      grant_permissions("tasks:read");
      const tasks = make_tasks_backend();
      ctx.context.tasks = tasks;

      const manifest = make_manifest(["tasks:read"]);
      const response = await handler.handle_request(PLUGIN_ID, manifest, {
        id: "t5",
        method: "tasks.query",
        params: [null],
      });

      expect(response.error).toMatch(/Invalid task query/);
      expect(tasks.query).not.toHaveBeenCalled();
    });

    it("tasks.* blocks when tasks:read is not granted", async () => {
      grant_permissions();
      ctx.context.tasks = make_tasks_backend();

      const manifest = make_manifest(["tasks:read"]);
      const response = await handler.handle_request(PLUGIN_ID, manifest, {
        id: "t6",
        method: "tasks.query",
        params: [{}],
      });

      expect(response.error).toMatch(/Missing tasks:read permission/);
    });

    it("tasks.* errors on unknown action", async () => {
      grant_permissions("tasks:read");
      ctx.context.tasks = make_tasks_backend();

      const manifest = make_manifest(["tasks:read"]);
      const response = await handler.handle_request(PLUGIN_ID, manifest, {
        id: "t7",
        method: "tasks.nope",
        params: [],
      });

      expect(response.error).toMatch(/Unknown tasks action: nope/);
    });

    it("tasks.* errors when the task backend is not initialized", async () => {
      grant_permissions("tasks:read");

      const manifest = make_manifest(["tasks:read"]);
      const response = await handler.handle_request(PLUGIN_ID, manifest, {
        id: "t8",
        method: "tasks.query",
        params: [{}],
      });

      expect(response.error).toMatch(/Task backend not initialized/);
    });
  });

  describe("sections.*", () => {
    function make_sections_backend() {
      return {
        query: vi.fn().mockResolvedValue([]),
      };
    }

    it("sections.query fills the limit and the absent fields", async () => {
      grant_permissions("sections:read");
      const sections = make_sections_backend();
      ctx.context.sections = sections;

      const manifest = make_manifest(["sections:read"]);
      const response = await handler.handle_request(PLUGIN_ID, manifest, {
        id: "s1",
        method: "sections.query",
        params: [{}],
      });

      expect(response.error).toBeUndefined();
      expect(response.result).toEqual([]);
      expect(sections.query).toHaveBeenCalledWith({
        title: null,
        title_is_regex: false,
        level_min: null,
        level_max: null,
        path_prefix: null,
        heading_path_under: null,
        min_words: null,
        limit: 200,
      });
    });

    it("sections.query clamps limit to the supported range", async () => {
      grant_permissions("sections:read");
      const sections = make_sections_backend();
      ctx.context.sections = sections;

      const manifest = make_manifest(["sections:read"]);
      await handler.handle_request(PLUGIN_ID, manifest, {
        id: "s2",
        method: "sections.query",
        params: [{ limit: 5000 }],
      });
      await handler.handle_request(PLUGIN_ID, manifest, {
        id: "s3",
        method: "sections.query",
        params: [{ limit: 0 }],
      });

      expect(sections.query).toHaveBeenNthCalledWith(
        1,
        expect.objectContaining({ limit: 500 }),
      );
      expect(sections.query).toHaveBeenNthCalledWith(
        2,
        expect.objectContaining({ limit: 1 }),
      );
    });

    it("sections.query clamps heading levels to 1..6", async () => {
      grant_permissions("sections:read");
      const sections = make_sections_backend();
      ctx.context.sections = sections;

      const manifest = make_manifest(["sections:read"]);
      await handler.handle_request(PLUGIN_ID, manifest, {
        id: "s4",
        method: "sections.query",
        params: [{ level_min: 0, level_max: 9 }],
      });

      expect(sections.query).toHaveBeenCalledWith(
        expect.objectContaining({ level_min: 1, level_max: 6 }),
      );
    });

    it("sections.query passes a complete filter through unchanged", async () => {
      grant_permissions("sections:read");
      const sections = make_sections_backend();
      ctx.context.sections = sections;

      const manifest = make_manifest(["sections:read"]);
      const filter = {
        title: "draft",
        title_is_regex: true,
        level_min: 2,
        level_max: 3,
        path_prefix: "projects/",
        heading_path_under: "Project A",
        min_words: 20,
        limit: 10,
      };
      const response = await handler.handle_request(PLUGIN_ID, manifest, {
        id: "s4",
        method: "sections.query",
        params: [filter],
      });

      expect(response.error).toBeUndefined();
      expect(sections.query).toHaveBeenCalledWith(filter);
    });

    it("sections.query rejects a non-object filter", async () => {
      grant_permissions("sections:read");
      const sections = make_sections_backend();
      ctx.context.sections = sections;

      const manifest = make_manifest(["sections:read"]);
      const response = await handler.handle_request(PLUGIN_ID, manifest, {
        id: "s5",
        method: "sections.query",
        params: [null],
      });

      expect(response.error).toMatch(/Invalid section filter/);
      expect(sections.query).not.toHaveBeenCalled();
    });

    it("sections.* blocks when sections:read is not granted", async () => {
      grant_permissions();
      ctx.context.sections = make_sections_backend();

      const manifest = make_manifest(["sections:read"]);
      const response = await handler.handle_request(PLUGIN_ID, manifest, {
        id: "s6",
        method: "sections.query",
        params: [{}],
      });

      expect(response.error).toMatch(/Missing sections:read permission/);
    });

    it("sections.* errors on unknown action", async () => {
      grant_permissions("sections:read");
      ctx.context.sections = make_sections_backend();

      const manifest = make_manifest(["sections:read"]);
      const response = await handler.handle_request(PLUGIN_ID, manifest, {
        id: "s7",
        method: "sections.nope",
        params: [],
      });

      expect(response.error).toMatch(/Unknown sections action: nope/);
    });

    it("sections.* errors when the section backend is not initialized", async () => {
      grant_permissions("sections:read");

      const manifest = make_manifest(["sections:read"]);
      const response = await handler.handle_request(PLUGIN_ID, manifest, {
        id: "s8",
        method: "sections.query",
        params: [{}],
      });

      expect(response.error).toMatch(/Section backend not initialized/);
    });
  });

  describe("diagnostics.*", () => {
    function make_diagnostics_backend() {
      return {
        push: vi.fn(),
        clear: vi.fn(),
      };
    }

    it("diagnostics.push pushes diagnostics with plugin-scoped source", async () => {
      grant_permissions("diagnostics:write");
      const diag = make_diagnostics_backend();
      ctx.context.diagnostics = diag;

      const manifest = make_manifest(["diagnostics:write"]);
      const response = await handler.handle_request(PLUGIN_ID, manifest, {
        id: "d1",
        method: "diagnostics.push",
        params: [
          "notes/test.md",
          [
            {
              line: 1,
              column: 0,
              end_line: 1,
              end_column: 10,
              severity: "warning",
              message: "Heading too long",
              rule_id: "heading-length",
              fixable: false,
            },
          ],
        ],
      });

      expect(response.error).toBeUndefined();
      expect(response.result).toEqual({ success: true });
      expect(diag.push).toHaveBeenCalledWith(
        `plugin:${PLUGIN_ID}`,
        "notes/test.md",
        [
          {
            source: `plugin:${PLUGIN_ID}`,
            line: 1,
            column: 0,
            end_line: 1,
            end_column: 10,
            severity: "warning",
            message: "Heading too long",
            rule_id: "heading-length",
            fixable: false,
          },
        ],
      );
    });

    it("diagnostics.push rejects invalid severity", async () => {
      grant_permissions("diagnostics:write");
      ctx.context.diagnostics = make_diagnostics_backend();

      const manifest = make_manifest(["diagnostics:write"]);
      const response = await handler.handle_request(PLUGIN_ID, manifest, {
        id: "d2",
        method: "diagnostics.push",
        params: [
          "notes/test.md",
          [
            {
              line: 1,
              column: 0,
              end_line: 1,
              end_column: 5,
              severity: "critical",
              message: "bad",
            },
          ],
        ],
      });

      expect(response.error).toMatch(/Invalid diagnostics\[0\]\.severity/);
    });

    it("diagnostics.clear clears all diagnostics for the plugin", async () => {
      grant_permissions("diagnostics:write");
      const diag = make_diagnostics_backend();
      ctx.context.diagnostics = diag;

      const manifest = make_manifest(["diagnostics:write"]);
      const response = await handler.handle_request(PLUGIN_ID, manifest, {
        id: "d3",
        method: "diagnostics.clear",
        params: [],
      });

      expect(response.error).toBeUndefined();
      expect(response.result).toEqual({ success: true });
      expect(diag.clear).toHaveBeenCalledWith(`plugin:${PLUGIN_ID}`, undefined);
    });

    it("diagnostics.clear clears diagnostics for a specific file", async () => {
      grant_permissions("diagnostics:write");
      const diag = make_diagnostics_backend();
      ctx.context.diagnostics = diag;

      const manifest = make_manifest(["diagnostics:write"]);
      const response = await handler.handle_request(PLUGIN_ID, manifest, {
        id: "d4",
        method: "diagnostics.clear",
        params: ["notes/test.md"],
      });

      expect(response.error).toBeUndefined();
      expect(diag.clear).toHaveBeenCalledWith(
        `plugin:${PLUGIN_ID}`,
        "notes/test.md",
      );
    });

    it("diagnostics.* blocks when diagnostics:write is not granted", async () => {
      grant_permissions();
      ctx.context.diagnostics = make_diagnostics_backend();

      const manifest = make_manifest(["diagnostics:write"]);
      const response = await handler.handle_request(PLUGIN_ID, manifest, {
        id: "d5",
        method: "diagnostics.push",
        params: ["notes/test.md", []],
      });

      expect(response.error).toMatch(/Missing diagnostics:write permission/);
    });

    it("diagnostics.* errors when diagnostics backend not initialized", async () => {
      grant_permissions("diagnostics:write");

      const manifest = make_manifest(["diagnostics:write"]);
      const response = await handler.handle_request(PLUGIN_ID, manifest, {
        id: "d6",
        method: "diagnostics.push",
        params: ["notes/test.md", []],
      });

      expect(response.error).toMatch(/Diagnostics backend not initialized/);
    });
  });

  describe("mcp.*", () => {
    function setup_mcp() {
      const list_tool_definitions = vi.fn().mockResolvedValue([
        {
          name: "list_notes",
          description: "List notes",
          mutating: false,
          inputSchema: { type: "object", properties: {}, required: [] },
        },
        {
          name: "delete_note",
          description: "Delete a note",
          mutating: true,
          inputSchema: { type: "object", properties: {}, required: [] },
        },
      ]);
      const call_tool = vi.fn().mockResolvedValue({
        content: [{ type: "text", text: "result" }],
        isError: false,
      });
      ctx.context.mcp = { list_tool_definitions, call_tool };
      return { list_tool_definitions, call_tool };
    }

    it("lists native tools via mcp.list_tools", async () => {
      grant_permissions("mcp:access");
      const { list_tool_definitions } = setup_mcp();

      const manifest = make_manifest(["mcp:access"]);
      const response = await handler.handle_request(PLUGIN_ID, manifest, {
        id: "m1",
        method: "mcp.list_tools",
        params: [],
      });

      expect(response.error).toBeUndefined();
      expect(list_tool_definitions).toHaveBeenCalled();
      const result = response.result as Array<{ name: string }>;
      expect(result.map((tool) => tool.name)).toEqual([
        "list_notes",
        "delete_note",
      ]);
    });

    it("refuses a tool that reads when the plugin has no file permission", async () => {
      grant_permissions("mcp:access");
      const { call_tool } = setup_mcp();

      const response = await handler.handle_request(
        PLUGIN_ID,
        make_manifest(["mcp:access"]),
        { id: "m9", method: "mcp.call_tool", params: ["list_notes"] },
      );

      expect(response.error).toBe(
        "Missing one of required permissions: fs:read, fs:write",
      );
      expect(call_tool).not.toHaveBeenCalled();
    });

    it.each(["fs:read", "fs:write"])(
      "calls a tool that reads with %s",
      async (permission) => {
        grant_permissions("mcp:access", permission);
        const { call_tool } = setup_mcp();

        const manifest = make_manifest(["mcp:access", permission]);
        const response = await handler.handle_request(PLUGIN_ID, manifest, {
          id: "m2",
          method: "mcp.call_tool",
          params: ["list_notes", { vault_id: "test" }],
        });

        expect(response.error).toBeUndefined();
        expect(call_tool).toHaveBeenCalledWith("list_notes", {
          vault_id: "test",
        });
      },
    );

    it("refuses a tool that writes when the plugin has no fs:write", async () => {
      grant_permissions("mcp:access", "fs:read");
      const { call_tool } = setup_mcp();

      const response = await handler.handle_request(
        PLUGIN_ID,
        make_manifest(["mcp:access", "fs:read"]),
        {
          id: "m3",
          method: "mcp.call_tool",
          params: ["delete_note", { path: "a.md" }],
        },
      );

      expect(response.error).toBe("Missing fs:write permission");
      expect(call_tool).not.toHaveBeenCalled();
    });

    it("calls a tool that writes when the plugin has fs:write", async () => {
      grant_permissions("mcp:access", "fs:write");
      const { call_tool } = setup_mcp();

      const response = await handler.handle_request(
        PLUGIN_ID,
        make_manifest(["mcp:access", "fs:write"]),
        {
          id: "m4",
          method: "mcp.call_tool",
          params: ["delete_note", { path: "a.md" }],
        },
      );

      expect(response.error).toBeUndefined();
      expect(call_tool).toHaveBeenCalledWith("delete_note", { path: "a.md" });
    });

    it("refuses a tool that has no definition", async () => {
      grant_permissions("mcp:access", "fs:write");
      const { call_tool } = setup_mcp();

      const response = await handler.handle_request(
        PLUGIN_ID,
        make_manifest(["mcp:access", "fs:write"]),
        { id: "m8", method: "mcp.call_tool", params: ["hidden_tool"] },
      );

      expect(response.error).toBe("Unknown tool: hidden_tool");
      expect(call_tool).not.toHaveBeenCalled();
    });

    it("blocks mcp access without permission", async () => {
      grant_permissions();
      setup_mcp();

      const manifest = make_manifest([]);
      const response = await handler.handle_request(PLUGIN_ID, manifest, {
        id: "m5",
        method: "mcp.list_tools",
        params: [],
      });

      expect(response.error).toMatch(/Missing mcp:access permission/);
    });

    it("offers no register_tool, because no call can reach a plugin tool", async () => {
      grant_permissions("mcp:access", "mcp:register");
      setup_mcp();

      const response = await handler.handle_request(
        PLUGIN_ID,
        make_manifest(["mcp:access", "mcp:register"]),
        {
          id: "m6",
          method: "mcp.register_tool",
          params: [{ name: "my_tool", description: "A plugin tool" }],
        },
      );

      expect(response.error).toBe("Unknown mcp action: register_tool");
    });

    it("errors when mcp backend not initialized", async () => {
      grant_permissions("mcp:access");

      const manifest = make_manifest(["mcp:access"]);
      const response = await handler.handle_request(PLUGIN_ID, manifest, {
        id: "m7",
        method: "mcp.list_tools",
        params: [],
      });

      expect(response.error).toMatch(/MCP backend not initialized/);
    });
  });

  describe("commands.register_slash", () => {
    it("registers a slash command with namespaced id", async () => {
      grant_permissions("commands:register");
      const manifest = make_manifest(["commands:register"]);

      const response = await handler.handle_request(PLUGIN_ID, manifest, {
        id: "s1",
        method: "commands.register_slash",
        params: [
          {
            id: "cite",
            name: "Cite",
            description: "Insert a citation",
            icon: "📚",
            keywords: ["citation", "reference"],
          },
        ],
      });

      expect(response.error).toBeUndefined();
      expect(response.result).toEqual({ success: true });
      expect(ctx.plugin.register_slash_command).toHaveBeenCalledWith({
        id: `${PLUGIN_ID}:cite`,
        name: "Cite",
        description: "Insert a citation",
        icon: "📚",
        keywords: ["citation", "reference"],
        plugin_id: PLUGIN_ID,
      });
    });

    it("registers slash command without optional fields", async () => {
      grant_permissions("commands:register");
      const manifest = make_manifest(["commands:register"]);

      const response = await handler.handle_request(PLUGIN_ID, manifest, {
        id: "s2",
        method: "commands.register_slash",
        params: [
          {
            id: "do-thing",
            name: "Do Thing",
            description: "Does a thing",
          },
        ],
      });

      expect(response.error).toBeUndefined();
      const call_arg = ctx.plugin.register_slash_command.mock.calls[0]?.[0];
      expect(call_arg.id).toBe(`${PLUGIN_ID}:do-thing`);
      expect(call_arg.name).toBe("Do Thing");
      expect(call_arg).not.toHaveProperty("icon");
      expect(call_arg).not.toHaveProperty("keywords");
    });

    it("rejects slash command registration without permission", async () => {
      const manifest = make_manifest([]);
      const response = await handler.handle_request(PLUGIN_ID, manifest, {
        id: "s3",
        method: "commands.register_slash",
        params: [
          {
            id: "cite",
            name: "Cite",
            description: "Insert a citation",
          },
        ],
      });

      expect(response.error).toMatch(/Missing commands:register permission/);
    });
  });

  describe("commands.remove_slash", () => {
    it("removes a slash command with namespaced id", async () => {
      grant_permissions("commands:register");
      const manifest = make_manifest(["commands:register"]);

      const response = await handler.handle_request(PLUGIN_ID, manifest, {
        id: "s4",
        method: "commands.remove_slash",
        params: ["cite"],
      });

      expect(response.error).toBeUndefined();
      expect(ctx.plugin.unregister_slash_command).toHaveBeenCalledWith(
        `${PLUGIN_ID}:cite`,
      );
    });
  });

  describe("export.*", () => {
    function add_export_backend() {
      const save_binary = vi.fn().mockResolvedValue({
        success: true,
        path: "/tmp/slides.pdf",
      });
      ctx.context.export = { save_binary };
      return { save_binary };
    }

    it("rejects without export:save permission", async () => {
      grant_permissions();
      add_export_backend();
      const manifest = make_manifest(["export:save"]);

      const response = await handler.handle_request(PLUGIN_ID, manifest, {
        id: "e1",
        method: "export.save_binary",
        params: [[1, 2, 3], "test.pdf"],
      });

      expect(response.error).toMatch(/Missing export:save permission/);
    });

    it("calls save_binary with correct params", async () => {
      grant_permissions("export:save");
      const { save_binary } = add_export_backend();
      const manifest = make_manifest(["export:save"]);

      const data = [0x25, 0x50, 0x44, 0x46];
      const filters = [{ name: "PDF", extensions: ["pdf"] }];

      const response = await handler.handle_request(PLUGIN_ID, manifest, {
        id: "e2",
        method: "export.save_binary",
        params: [data, "slides.pdf", filters],
      });

      expect(response.error).toBeUndefined();
      expect(save_binary).toHaveBeenCalledWith(data, "slides.pdf", filters);
      expect(response.result).toEqual({
        success: true,
        path: "/tmp/slides.pdf",
      });
    });

    it("works without filters param", async () => {
      grant_permissions("export:save");
      const { save_binary } = add_export_backend();
      const manifest = make_manifest(["export:save"]);

      const response = await handler.handle_request(PLUGIN_ID, manifest, {
        id: "e3",
        method: "export.save_binary",
        params: [[1, 2, 3], "output.bin"],
      });

      expect(response.error).toBeUndefined();
      expect(save_binary).toHaveBeenCalledWith(
        [1, 2, 3],
        "output.bin",
        undefined,
      );
    });

    it("rejects unknown export actions", async () => {
      grant_permissions("export:save");
      add_export_backend();
      const manifest = make_manifest(["export:save"]);

      const response = await handler.handle_request(PLUGIN_ID, manifest, {
        id: "e4",
        method: "export.unknown",
        params: [],
      });

      expect(response.error).toMatch(/Unknown export action/);
    });
  });
});
