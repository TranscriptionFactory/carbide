import { expect, it } from "vitest";
import { readFileSync } from "node:fs";

const WEBKITGTK_SCROLLBAR_PX = 21;
const ROOT_FONT_PX = 16;

it("keeps the buttons of the Related panel clear of the scrollbar", () => {
  const source = readFileSync(
    "src/lib/features/links/ui/related_panel.svelte",
    "utf8",
  );
  const rule = /\.RelatedPanel \{([^}]*)\}/.exec(source)?.[1] ?? "";
  const sides = /padding:\s*([^;]+);/.exec(rule)?.[1]?.split(/\s+/) ?? [];
  const right = Number.parseFloat(sides[1] ?? "0") * ROOT_FONT_PX;

  expect(rule).toContain("overflow-y: auto");
  expect(right).toBeGreaterThanOrEqual(WEBKITGTK_SCROLLBAR_PX);
});
