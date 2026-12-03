import { beforeEach, describe, expect, it, vi } from "vitest";
import { toast } from "$lib/shared/ui/toast";
import { toast_error } from "$lib/shared/ui/error_toast";

vi.mock("$lib/shared/ui/toast", () => ({
  toast: { error: vi.fn() },
}));

type ErrorToastData = {
  id?: string | number;
  description: string;
  action: { label: string; onClick: () => void };
};

function last_toast(): { title: string; data: ErrorToastData } {
  const call = vi.mocked(toast.error).mock.calls.at(-1);
  if (!call) throw new Error("no error toast was shown");
  return { title: call[0] as string, data: call[1] as ErrorToastData };
}

describe("toast_error", () => {
  const write_text = vi.fn().mockResolvedValue(undefined);

  beforeEach(() => {
    vi.mocked(toast.error).mockClear();
    write_text.mockClear();
    vi.stubGlobal("navigator", { clipboard: { writeText: write_text } });
  });

  it("titles the toast with what failed and describes the cleaned message plus a next step", () => {
    toast_error(
      "Couldn't export PDF",
      new Error(
        "tauri invoke failed: export_pdf: Permission denied (os error 13)",
      ),
    );

    const { title, data } = last_toast();
    expect(title).toBe("Couldn't export PDF");
    expect(data.description).toBe(
      "Permission denied (os error 13) — Check that Carbide is allowed to access this location.",
    );
    expect(data).not.toHaveProperty("id");
  });

  it("copies the raw error, prefix included, from the Copy details action", () => {
    const raw = "tauri invoke failed: export_pdf: renderer crashed";
    toast_error("Couldn't export PDF", raw);

    const { data } = last_toast();
    expect(data.description).toBe("renderer crashed");
    expect(data.action.label).toBe("Copy details");
    data.action.onClick();
    expect(write_text).toHaveBeenCalledWith(raw);
  });

  it("uses a caller-provided description and toast id, still copying the raw error", () => {
    toast_error("AI request failed", "connection refused", {
      id: "ai-1",
      description: "Could not reach Ollama.",
    });

    const { data } = last_toast();
    expect(data.id).toBe("ai-1");
    expect(data.description).toBe("Could not reach Ollama.");
    data.action.onClick();
    expect(write_text).toHaveBeenCalledWith("connection refused");
  });
});
