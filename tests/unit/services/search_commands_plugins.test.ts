import { describe, expect, it } from "vitest";
import { create_app_stores } from "$lib/app/bootstrap/create_app_stores";
import { SearchService } from "$lib/features/search/application/search_service";
import { build_command_context } from "$lib/features/search/domain/build_command_context";

describe("command list without a query", () => {
  it("holds plugin commands and leaves out the unavailable commands", () => {
    const stores = create_app_stores();
    stores.plugin.register_command({
      id: "my_plugin:run",
      label: "Run My Plugin",
      description: "",
      keywords: [],
      icon: "blocks",
    });
    const service = new SearchService(
      {} as never,
      stores.vault,
      stores.op,
      () => 1,
      () => true,
      undefined,
      stores.plugin,
      () => build_command_context(stores),
    );

    const ids = service
      .search_commands("")
      .flatMap((item) => (item.kind === "command" ? [item.command.id] : []));

    expect(ids).toContain("my_plugin:run");
    expect(ids).toContain("open_settings");
    expect(ids).not.toContain("git_push");
    expect(ids).not.toContain("rename_note");
  });
});
