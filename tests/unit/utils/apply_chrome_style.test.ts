// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { readFileSync } from "node:fs";
import { apply_chrome_style } from "$lib/shared/utils/apply_theme";

describe("apply_chrome_style", () => {
  const original_document = globalThis.document;
  let attributes: Map<string, string>;

  beforeEach(() => {
    attributes = new Map();
    globalThis.document = {
      documentElement: {
        setAttribute: (name: string, value: string) =>
          attributes.set(name, value),
      },
    } as unknown as Document;
    localStorage.clear();
  });

  afterEach(() => {
    globalThis.document = original_document;
  });

  it("writes both styles to the root element", () => {
    apply_chrome_style("flush", "pill");
    expect(attributes.get("data-panel-style")).toBe("flush");
    expect(attributes.get("data-tab-style")).toBe("pill");
  });

  it("caches both styles for the prepaint script", () => {
    apply_chrome_style("floating", "pill");
    const cached = JSON.parse(
      localStorage.getItem("carbide_chrome_style_cache") ?? "{}",
    );
    expect(cached).toEqual({ panel_style: "floating", tab_style: "pill" });
  });

  it("reads the same cache key in the prepaint script", () => {
    const html = readFileSync("src/app.html", "utf8");
    expect(html).toContain("carbide_chrome_style_cache");
    expect(html).toContain('"data-panel-style"');
    expect(html).toContain('"data-tab-style"');
  });
});

describe("status bar tokens", () => {
  const css = readFileSync("src/styles/tokens.css", "utf8");
  const themes = readFileSync("src/styles/themes.css", "utf8");

  it("never resolve to the accent", () => {
    const lines = css.split("\n").filter((l) => /--statusbar-(bg|fg):/.test(l));
    expect(lines.length).toBeGreaterThanOrEqual(4);
    for (const line of lines) {
      expect(line).not.toMatch(/--interactive|--primary|oklch\(1 0 0\)/);
    }
    expect(themes).not.toMatch(/--statusbar-(bg|fg):/);
  });
});
