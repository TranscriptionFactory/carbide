import { describe, expect, it } from "vitest";
import {
  DocumentEditService,
  format_edit_block,
} from "$lib/features/assistant";
import type { EditOpenTabTarget } from "$lib/features/assistant";
import { create_test_run_starter } from "../../adapters/test_run_starter";
import { create_aborting_run_starter } from "../helpers/aborting_run_starter";
import { make_provider } from "../helpers/assistant_fixtures";

const provider = make_provider({ model: "qwen3:8b" });

const DOCUMENT_TARGET: EditOpenTabTarget = {
  kind: "document",
  path: "artifacts/report.html",
  title: "report",
  content: "<h1>Old</h1>",
};

const NOTE_TARGET: EditOpenTabTarget = {
  kind: "note",
  path: "notes/plan.md",
  title: "plan",
  content: "# Plan",
};

describe("DocumentEditService.edit", () => {
  it("applies the streamed edit blocks to the target content", async () => {
    const starter = create_test_run_starter(() => [
      { type: "text", text: "<edit>\n<search>\n<h1>Old" },
      { type: "text", text: "</h1>\n</search>\n<replace>\n<h1>New</h1>\n" },
      { type: "text", text: "</replace>\n</edit>" },
      { type: "done" },
    ]);
    const service = new DocumentEditService(starter);

    const result = await service.edit({
      provider_config: provider,
      target: DOCUMENT_TARGET,
      instructions: "modernize",
      timeout_seconds: null,
    });

    expect(result).toEqual({ status: "done", draft: "<h1>New</h1>" });
  });

  it("keeps every untouched byte of the note, including its final newline", async () => {
    const starter = create_test_run_starter(() => [
      {
        type: "text",
        text: format_edit_block("- tomatos", "- tomatoes"),
      },
      { type: "done" },
    ]);
    const service = new DocumentEditService(starter);

    const result = await service.edit({
      provider_config: provider,
      target: { ...NOTE_TARGET, content: "# Plan\n\n- tomatos\n- herbs\n" },
      instructions: "fix spelling",
      timeout_seconds: null,
    });

    expect(result).toEqual({
      status: "done",
      draft: "# Plan\n\n- tomatoes\n- herbs\n",
    });
  });

  it("returns the reply as the reason when the provider proposes no edits", async () => {
    const starter = create_test_run_starter(() => [
      { type: "text", text: "The plan has no spelling mistakes.\n" },
      { type: "done" },
    ]);
    const service = new DocumentEditService(starter);

    const result = await service.edit({
      provider_config: provider,
      target: NOTE_TARGET,
      instructions: "fix spelling",
      timeout_seconds: null,
    });

    expect(result).toEqual({
      status: "no_edits",
      reply: "The plan has no spelling mistakes.",
    });
  });

  it("proposes nothing when an edit block never closes", async () => {
    const starter = create_test_run_starter(() => [
      {
        type: "text",
        text: "<edit>\n<search>\n# Plan\n</search>\n<replace>\n# P",
      },
      { type: "done" },
    ]);
    const service = new DocumentEditService(starter);

    const result = await service.edit({
      provider_config: provider,
      target: NOTE_TARGET,
      instructions: "rename",
      timeout_seconds: null,
    });

    expect(result).toEqual({
      status: "error",
      message:
        "Claude Code replied with an incomplete edit block, so no changes to plan were proposed.",
    });
  });

  it("proposes nothing when an edit does not match the target, and names the edit", async () => {
    const starter = create_test_run_starter(() => [
      { type: "text", text: format_edit_block("# Roadmap", "# Road map") },
      { type: "done" },
    ]);
    const service = new DocumentEditService(starter);

    const result = await service.edit({
      provider_config: provider,
      target: NOTE_TARGET,
      instructions: "rename",
      timeout_seconds: null,
    });

    expect(result).toEqual({
      status: "error",
      message:
        "Claude Code's edits do not match plan, so no changes were proposed. Edit 1 of 1: its search text was not found.",
    });
  });

  it("runs under the caller's execution timeout", async () => {
    const starter = create_test_run_starter(() => [
      { type: "text", text: "x" },
      { type: "done" },
    ]);
    const service = new DocumentEditService(starter);

    await service.edit({
      provider_config: provider,
      target: NOTE_TARGET,
      instructions: "tighten",
      timeout_seconds: 600,
    });

    const request = starter.specs[0]?.request;
    expect(request?.mode === "text" ? request.timeout_seconds : null).toBe(600);
  });

  it("sends the document prompt through a text-mode kernel run", async () => {
    const starter = create_test_run_starter(() => [
      { type: "text", text: "x" },
      { type: "done" },
    ]);
    const service = new DocumentEditService(starter);

    await service.edit({
      provider_config: provider,
      target: DOCUMENT_TARGET,
      instructions: "modernize",
      timeout_seconds: null,
    });

    const spec = starter.specs[0];
    expect(spec?.request.mode).toBe("text");
    const request = spec?.request;
    const first_message =
      request?.mode === "text" ? request.messages[0] : undefined;
    expect(first_message?.content).toContain(
      "Document: report (artifacts/report.html)",
    );
    expect(first_message?.content).toContain("modernize");
  });

  it("uses the note wording for a note target and stamps the run origin", async () => {
    const starter = create_test_run_starter(() => [
      { type: "text", text: "x" },
      { type: "done" },
    ]);
    const service = new DocumentEditService(starter);

    await service.edit({
      provider_config: provider,
      target: NOTE_TARGET,
      instructions: "tighten",
      timeout_seconds: null,
    });

    const spec = starter.specs[0];
    const request = spec?.request;
    const first_message =
      request?.mode === "text" ? request.messages[0] : undefined;
    expect(first_message?.content).toContain("Note path: notes/plan.md");
    expect(spec?.origin).toEqual({ note_path: "notes/plan.md" });
  });

  it("reports a stopped run as stopped — a partial stream never becomes a rewrite", async () => {
    const starter = create_aborting_run_starter([
      { type: "text", text: "<h1>Half" },
    ]);
    const service = new DocumentEditService(starter);

    const result = await service.edit({
      provider_config: provider,
      target: DOCUMENT_TARGET,
      instructions: "modernize",
      timeout_seconds: null,
    });

    expect(result).toEqual({ status: "stopped" });
  });

  it("reports a provider error verbatim", async () => {
    const starter = create_test_run_starter(() => [
      { type: "error", message: "provider exploded" },
    ]);
    const service = new DocumentEditService(starter);

    const result = await service.edit({
      provider_config: provider,
      target: DOCUMENT_TARGET,
      instructions: "modernize",
      timeout_seconds: null,
    });

    expect(result).toEqual({ status: "error", message: "provider exploded" });
  });

  it("reports a whitespace-only stream as empty", async () => {
    const starter = create_test_run_starter(() => [
      { type: "text", text: "  \n" },
      { type: "done" },
    ]);
    const service = new DocumentEditService(starter);

    const result = await service.edit({
      provider_config: provider,
      target: DOCUMENT_TARGET,
      instructions: "modernize",
      timeout_seconds: null,
    });

    expect(result).toEqual({ status: "empty" });
  });

  it("exposes the run handle so presence and Stop work (I1)", async () => {
    const starter = create_test_run_starter(() => [
      { type: "text", text: "x" },
      { type: "done" },
    ]);
    const service = new DocumentEditService(starter);
    let run_id: string | null = null;

    await service.edit({
      provider_config: provider,
      target: DOCUMENT_TARGET,
      instructions: "modernize",
      timeout_seconds: null,
      on_run_started: (handle) => {
        run_id = handle.id;
      },
    });

    expect(run_id).toBe("run-1");
  });
});
