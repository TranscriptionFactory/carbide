import { describe, expect, it } from "vitest";
import { classHighlighter, tags } from "@lezer/highlight";
import {
  build_source_editor_background_theme_spec,
  build_source_editor_base_theme_spec,
  build_source_editor_hide_line_numbers_theme_spec,
  build_source_editor_syntax_theme_spec,
} from "$lib/features/editor/ui/source_editor_theme";

function has_rule_for(emitted: string[]): boolean {
  return Object.keys(build_source_editor_syntax_theme_spec())
    .flatMap((selectors) => selectors.split(","))
    .map((selector) => selector.trim().split(".").filter(Boolean))
    .some(
      (classes) =>
        classes.length > 0 && classes.every((name) => emitted.includes(name)),
    );
}

describe("source_editor_theme", () => {
  it("uses a dedicated source editor background token", () => {
    expect(build_source_editor_background_theme_spec()).toEqual({
      "&": {
        backgroundColor: "var(--editor-source-bg, var(--editor-background))",
      },
    });
  });

  it("keeps gutter styling transparent so the source background shows through", () => {
    const spec = build_source_editor_base_theme_spec();

    expect(spec[".cm-gutters"]).toEqual({
      backgroundColor: "transparent",
      borderRight: "1px solid var(--border)",
      color: "var(--editor-gutter)",
      opacity: "0.5",
    });
  });

  it("hides only line numbers, not fold gutters, when line numbers are disabled", () => {
    const spec = build_source_editor_hide_line_numbers_theme_spec();

    expect(spec).toEqual({
      ".cm-lineNumbers": {
        display: "none",
      },
    });
    expect(spec).not.toHaveProperty(".cm-gutters");
  });

  it.each([
    ["keyword", tags.keyword],
    ["string", tags.string],
    ["regexp", tags.regexp],
    ["comment", tags.comment],
    ["heading", tags.heading],
    ["meta", tags.meta],
    ["link", tags.link],
    ["url", tags.url],
    ["emphasis", tags.emphasis],
    ["strong", tags.strong],
    ["atom", tags.atom],
    ["bool", tags.bool],
    ["number", tags.number],
    ["literal", tags.literal],
    ["label name", tags.labelName],
    ["type name", tags.typeName],
    ["tag name", tags.tagName],
    ["class name", tags.className],
    ["namespace", tags.namespace],
    ["macro name", tags.macroName],
    ["property name", tags.propertyName],
    ["attribute name", tags.attributeName],
    ["attribute value", tags.attributeValue],
    ["variable definition", tags.definition(tags.variableName)],
    ["special variable", tags.special(tags.variableName)],
    ["operator", tags.operator],
    ["punctuation", tags.punctuation],
    ["bracket", tags.bracket],
    ["inserted line", tags.inserted],
    ["deleted line", tags.deleted],
    ["invalid token", tags.invalid],
  ])("has a rule for the class the highlighter gives a %s", (_name, tag) => {
    const emitted = classHighlighter.style([tag])?.split(" ") ?? [];
    expect(emitted).not.toEqual([]);
    expect(has_rule_for(emitted)).toBe(true);
  });

  it("strikes through text the source editor tags as strikethrough", () => {
    expect(build_source_editor_syntax_theme_spec()).toMatchObject({
      ".tok-strikethrough": { textDecoration: "line-through" },
    });
  });
});
