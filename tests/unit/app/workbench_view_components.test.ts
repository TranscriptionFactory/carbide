import { describe, expect, it } from "vitest";
import {
  VAULT_HEADER_VIEWS,
  WORKBENCH_VIEW_BODIES,
} from "$lib/app/bootstrap/ui/workbench_view_components";
import { workbench_views } from "$lib/app/workbench/workbench_views";

const view_ids = workbench_views().map((view) => view.id);

describe("workbench view components", () => {
  it("maps only registry ids", () => {
    for (const key of Object.keys(WORKBENCH_VIEW_BODIES)) {
      expect(view_ids).toContain(key);
    }
  });

  it("gives every built-in view a body", () => {
    for (const id of view_ids) {
      expect(WORKBENCH_VIEW_BODIES[id], id).toBeDefined();
    }
  });

  it("lazy-loads the panel views and the assistant", () => {
    const lazy = Object.keys(WORKBENCH_VIEW_BODIES).filter(
      (id) => WORKBENCH_VIEW_BODIES[id]?.kind === "lazy",
    );
    expect(lazy.sort()).toEqual(
      [
        "assistant",
        "lsp_results",
        "problems",
        "query",
        "terminal",
        "trust",
      ].sort(),
    );
  });

  it("vault header views are registry ids", () => {
    for (const id of VAULT_HEADER_VIEWS) {
      expect(view_ids).toContain(id);
    }
  });
});
