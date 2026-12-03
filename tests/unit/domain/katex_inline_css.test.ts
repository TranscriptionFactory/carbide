import { describe, it, expect, vi } from "vitest";
import { readFileSync } from "node:fs";

vi.mock("katex/dist/katex.min.css?inline", () => ({
  default: readFileSync("node_modules/katex/dist/katex.min.css", "utf8"),
}));

import {
  get_inlined_katex_css,
  inline_katex_fonts,
} from "$lib/features/document/domain/katex_inline_css";

const KATEX_CSS = readFileSync("node_modules/katex/dist/katex.min.css", "utf8");
const FONT_NAMES = [
  ...new Set(KATEX_CSS.match(/KaTeX_[A-Za-z0-9-]+\.woff2/g) ?? []),
];
const WOFF2_BYTES = new Uint8Array([0x77, 0x4f, 0x46, 0x32, 1, 2, 3]);
const WOFF2_BASE64 = btoa(String.fromCharCode(...WOFF2_BYTES));

const load = vi.fn((_url: string) =>
  Promise.resolve(WOFF2_BYTES.buffer as ArrayBuffer),
);

function urls_with(make_url: (name: string) => string) {
  return Object.fromEntries(FONT_NAMES.map((n) => [n, make_url(n)]));
}

function font_urls_in(css: string): string[] {
  return [...css.matchAll(/url\(([^)]*)\)/g)].map((m) => m[1] ?? "");
}

describe("inline_katex_fonts", () => {
  it("covers the 20 KaTeX font faces", () => {
    expect(FONT_NAMES).toHaveLength(20);
  });

  const stylesheet_shapes: [string, (css: string) => string][] = [
    ["relative fonts/ urls", (css) => css],
    [
      "hashed asset urls",
      (css) =>
        css.replace(
          /url\(fonts\/(KaTeX_[A-Za-z0-9-]+)\.(\w+)\)/g,
          "url(/assets/$1-Ab12Cd.$2)",
        ),
    ],
    [
      "quoted absolute asset urls",
      (css) =>
        css.replace(
          /url\(fonts\/(KaTeX_[A-Za-z0-9-]+)\.(\w+)\)/g,
          'url("http://localhost/_app/$1.$2")',
        ),
    ],
  ];

  it.each(stylesheet_shapes)(
    "turns every font face into a data uri for %s",
    async (_label, reshape) => {
      const css = await inline_katex_fonts(
        reshape(KATEX_CSS),
        urls_with((n) => `/assets/${n}`),
        load,
      );
      const urls = font_urls_in(css);
      expect(urls).toHaveLength(FONT_NAMES.length);
      for (const url of urls) {
        expect(url).toBe(`data:font/woff2;base64,${WOFF2_BASE64}`);
      }
      expect(css).not.toMatch(/KaTeX_[A-Za-z0-9-]+\.(woff2?|ttf)/);
    },
  );

  it("decodes data: font urls without loading them", async () => {
    load.mockClear();
    const css = await inline_katex_fonts(
      KATEX_CSS,
      urls_with(() => `data:font/woff2;base64,${WOFF2_BASE64}`),
      load,
    );
    expect(load).not.toHaveBeenCalled();
    expect(font_urls_in(css)).toHaveLength(FONT_NAMES.length);
  });

  it("decodes percent-encoded data: font urls", async () => {
    const encoded = [...WOFF2_BYTES]
      .map((b) => `%${b.toString(16).padStart(2, "0")}`)
      .join("");
    const css = await inline_katex_fonts(
      KATEX_CSS,
      urls_with(() => `data:font/woff2,${encoded}`),
      load,
    );
    expect(font_urls_in(css)[0]).toBe(`data:font/woff2;base64,${WOFF2_BASE64}`);
  });

  it("rejects when a font cannot be loaded", async () => {
    await expect(
      inline_katex_fonts(
        KATEX_CSS,
        urls_with((n) => `/assets/${n}`),
        () => Promise.reject(new Error("blocked")),
      ),
    ).rejects.toThrow("blocked");
  });
});

describe("get_inlined_katex_css", () => {
  it("does not cache a failed result", async () => {
    const fetch_mock = vi.fn().mockRejectedValue(new Error("offline"));
    vi.stubGlobal("fetch", fetch_mock);
    const first = await get_inlined_katex_css();
    expect(first).toContain("@font-face");
    const calls_after_first = fetch_mock.mock.calls.length;
    expect(calls_after_first).toBeGreaterThan(0);

    await get_inlined_katex_css();
    expect(fetch_mock.mock.calls.length).toBeGreaterThan(calls_after_first);

    fetch_mock.mockImplementation(() =>
      Promise.resolve(new Response(WOFF2_BYTES, { status: 200 })),
    );
    const recovered = await get_inlined_katex_css();
    expect(recovered).toContain("data:font/woff2;base64,");
    vi.unstubAllGlobals();
  });
});
