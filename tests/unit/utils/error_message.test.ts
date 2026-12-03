import { describe, it, expect } from "vitest";
import { describe_error, error_message } from "$lib/shared/utils/error_message";

describe("error_message", () => {
  it("extracts message from Error instances", () => {
    expect(error_message(new Error("disk full"))).toBe("disk full");
    expect(error_message(new TypeError("invalid"))).toBe("invalid");
  });

  it("returns string errors as-is", () => {
    expect(error_message("something broke")).toBe("something broke");
  });

  it("returns fallback for unknown types", () => {
    expect(error_message(42)).toBe("Unknown error");
    expect(error_message(null)).toBe("Unknown error");
    expect(error_message(undefined)).toBe("Unknown error");
    expect(error_message({ code: 500 })).toBe("Unknown error");
  });
});

describe("describe_error", () => {
  it("strips the tauri invoke prefix from the message but keeps it in details", () => {
    const raw = "tauri invoke failed: export_pdf: renderer crashed";

    expect(describe_error(raw)).toEqual({
      message: "renderer crashed",
      hint: null,
      details: raw,
    });
  });

  it.each([
    [
      "No such file or directory (os error 2)",
      "The file may have been moved or deleted.",
    ],
    [
      "Permission denied (os error 13)",
      "Check that Carbide is allowed to access this location.",
    ],
    [
      "cannot create notes/a.md: File exists (os error 17)",
      "Choose a different name or location.",
    ],
    ["target already exists", "Choose a different name or location."],
    [
      "error sending request: dns error: failed to lookup address",
      "Check your network connection and try again.",
    ],
    ["Network is unreachable", "Check your network connection and try again."],
  ])("maps %j to a next step", (raw, hint) => {
    expect(describe_error(new Error(raw)).hint).toBe(hint);
  });

  it.each(["git binary not found", "renderer crashed", "Unknown error"])(
    "adds no guess for %j",
    (raw) => {
      expect(describe_error(raw).hint).toBeNull();
    },
  );

  it("keeps the raw text of a non-Error object in details", () => {
    expect(describe_error({ code: 500 })).toEqual({
      message: "Unknown error",
      hint: null,
      details: '{"code":500}',
    });
  });
});
