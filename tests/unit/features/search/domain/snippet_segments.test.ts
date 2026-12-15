import { describe, expect, it } from "vitest";
import { snippet_segments } from "$lib/features/search/domain/snippet_segments";

describe("snippet_segments", () => {
  it.each([
    ["plain text", [{ text: "plain text", hit: false }]],
    [
      "A linear <b>probe</b> is a <b>probe</b>.",
      [
        { text: "A linear ", hit: false },
        { text: "probe", hit: true },
        { text: " is a ", hit: false },
        { text: "probe", hit: true },
        { text: ".", hit: false },
      ],
    ],
    ["<b>probe</b>", [{ text: "probe", hit: true }]],
    [
      "a <b></b>b",
      [
        { text: "a ", hit: false },
        { text: "b", hit: false },
      ],
    ],
    ["<i>raw</i> <b>x", [{ text: "<i>raw</i> <b>x", hit: false }]],
  ])("splits %j", (snippet, expected) => {
    expect(snippet_segments(snippet)).toEqual(expected);
  });
});
