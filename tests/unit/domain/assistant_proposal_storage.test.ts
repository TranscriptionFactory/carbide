import { describe, expect, it } from "vitest";
import {
  parse_stored,
  to_stored,
  PROPOSAL_STORAGE_CAP,
  PROPOSAL_STORAGE_VERSION,
} from "$lib/features/assistant";
import { make_proposal } from "../helpers/assistant_proposal_fixtures";

const SAVED_AT = 1_700_000_100_000;

describe("to_stored", () => {
  it("writes only pending and stale proposals with the current version", () => {
    const pending = make_proposal({ status: "pending" });
    const stale = make_proposal({ status: "stale", stale_reason: "changed" });
    const stored = to_stored(
      [
        pending,
        make_proposal({ status: "applied" }),
        make_proposal({ status: "rejected" }),
        stale,
        make_proposal({ status: "reverted" }),
      ],
      SAVED_AT,
    );

    expect(stored.version).toBe(PROPOSAL_STORAGE_VERSION);
    expect(stored.saved_at).toBe(SAVED_AT);
    expect(stored.proposals).toEqual([pending, stale]);
  });

  it("gives up stale proposals before pending ones at the cap", () => {
    const stale = Array.from({ length: PROPOSAL_STORAGE_CAP }, (_, i) =>
      make_proposal({ status: "stale", created_at: 100 + i }),
    );
    const old_pending = make_proposal({ created_at: 1 });

    const stored = to_stored([...stale, old_pending], SAVED_AT);

    expect(stored.proposals).toHaveLength(PROPOSAL_STORAGE_CAP);
    expect(stored.proposals).toContain(old_pending);
  });

  it("caps at the storage limit, keeping the newest first", () => {
    const proposals = Array.from({ length: PROPOSAL_STORAGE_CAP + 5 }, (_, i) =>
      make_proposal({ id: `p-${String(i)}`, created_at: i }),
    );

    const stored = to_stored(proposals, SAVED_AT);

    expect(stored.proposals).toHaveLength(PROPOSAL_STORAGE_CAP);
    expect((stored.proposals[0] as { id: string }).id).toBe(
      `p-${String(PROPOSAL_STORAGE_CAP + 4)}`,
    );
  });
});

describe("parse_stored", () => {
  it("round-trips a pending proposal verbatim", () => {
    const proposal = make_proposal();

    const parsed = parse_stored(
      JSON.parse(JSON.stringify(to_stored([proposal], SAVED_AT))),
    );

    expect(parsed).toEqual([proposal]);
  });

  it.each([
    { stale_reason: "missing" as const },
    { conflict: { hunk_id: "h", start: 0, end: 1, reason: "moved" } },
    {},
  ])("round-trips a stale proposal with its cause %j", (cause) => {
    const proposal = make_proposal({ status: "stale", ...cause });

    const parsed = parse_stored(
      JSON.parse(JSON.stringify(to_stored([proposal], SAVED_AT))),
    );

    expect(parsed).toEqual([proposal]);
  });

  it("drops a stale entry whose conflict is malformed", () => {
    const stored = to_stored([make_proposal({ status: "stale" })], SAVED_AT);
    const broken = { ...(stored.proposals[0] as object), conflict: "x" };

    expect(parse_stored({ ...stored, proposals: [broken] })).toEqual([]);
  });

  it("preserves unknown fields written by a newer version", () => {
    const proposal = make_proposal();
    const stored = to_stored([proposal], SAVED_AT);
    const with_extra = {
      ...stored,
      proposals: [
        { ...(stored.proposals[0] as object), future_field: "keep me" },
      ],
    };

    const parsed = parse_stored(JSON.parse(JSON.stringify(with_extra)));

    expect(parsed[0]).toMatchObject({ future_field: "keep me" });
  });

  it("still reads a file with a NEWER version — refusing would let a downgrade destroy the queue", () => {
    const stored = to_stored([make_proposal()], SAVED_AT);

    const parsed = parse_stored({ ...stored, version: 2 });

    expect(parsed).toHaveLength(1);
  });

  it("drops an invalid entry alone, keeping its valid neighbours", () => {
    const good = make_proposal();
    const stored = to_stored([good], SAVED_AT);

    const parsed = parse_stored({
      ...stored,
      proposals: [{ id: "broken" }, stored.proposals[0], null, "not an object"],
    });

    expect(parsed).toEqual([good]);
  });

  it("drops applied entries on read — terminal statuses never resurrect", () => {
    const stored = to_stored([make_proposal()], SAVED_AT);
    const applied = { ...(stored.proposals[0] as object), status: "applied" };

    expect(parse_stored({ ...stored, proposals: [applied] })).toEqual([]);
  });

  it("drops an entry whose target is neither a note nor a document", () => {
    const stored = to_stored([make_proposal()], SAVED_AT);
    const bad_target = {
      ...(stored.proposals[0] as object),
      target: { kind: "canvas", canvas_path: "x.canvas" },
    };

    expect(parse_stored({ ...stored, proposals: [bad_target] })).toEqual([]);
  });

  it("parses a document-target proposal", () => {
    const proposal = make_proposal({
      target: { kind: "document", file_path: "artifact.html" },
    });

    const parsed = parse_stored(to_stored([proposal], SAVED_AT));

    expect(parsed[0]?.target).toEqual({
      kind: "document",
      file_path: "artifact.html",
    });
  });

  it("degrades every corrupt file shape to an empty queue without throwing", () => {
    for (const raw of [
      null,
      undefined,
      42,
      "text",
      [],
      {},
      { version: "1", proposals: [] },
      { version: 0, proposals: [] },
      { version: 1, proposals: "not a list" },
    ]) {
      expect(parse_stored(raw)).toEqual([]);
    }
  });

  it("caps on read so an uncapped file cannot flood the store", () => {
    const stored = to_stored([make_proposal()], SAVED_AT);
    const template = stored.proposals[0] as { id: string };
    const flood = Array.from({ length: PROPOSAL_STORAGE_CAP + 10 }, (_, i) => ({
      ...template,
      id: `p-${String(i)}`,
    }));

    const parsed = parse_stored({ ...stored, proposals: flood });

    expect(parsed).toHaveLength(PROPOSAL_STORAGE_CAP);
  });
});

describe("parse_stored — turn anchor", () => {
  it("round-trips a pending proposal's origin.anchor", () => {
    const proposal = make_proposal({
      origin: {
        session_id: "s1",
        run_id: "run-1",
        anchor: "sha-1",
        anchor_applied_ids: ["earlier-apply"],
      },
    });

    const parsed = parse_stored(
      JSON.parse(JSON.stringify(to_stored([proposal], SAVED_AT))),
    );

    expect(parsed[0]?.origin.anchor).toBe("sha-1");
    expect(parsed[0]?.origin.anchor_applied_ids).toEqual(["earlier-apply"]);
  });

  it("reads an entry without an anchor as null, and drops one whose anchor is not a string", () => {
    const stored = to_stored([make_proposal()], SAVED_AT);
    const without = stored.proposals[0] as { origin: object };
    const numeric = {
      ...without,
      origin: { ...without.origin, anchor: 42 },
    };

    expect(
      parse_stored({ ...stored, proposals: [without] })[0]?.origin.anchor ??
        null,
    ).toBeNull();
    expect(parse_stored({ ...stored, proposals: [numeric] })).toEqual([]);
  });
});

it.each([null, "proposal-1", [42]])(
  "drops invalid anchor applied-id snapshots: %j",
  (anchor_applied_ids) => {
    const proposal = make_proposal();
    const stored = to_stored([proposal], SAVED_AT);
    stored.proposals = [
      { ...proposal, origin: { ...proposal.origin, anchor_applied_ids } },
    ];
    expect(parse_stored(stored)).toEqual([]);
  },
);
