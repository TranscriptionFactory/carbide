import type {
  ContextBlock,
  ContextSource,
} from "$lib/features/assistant/domain/context_source";

export type ContextBudget = {
  token_budget: number;
  reserve_tokens: number;
  chars_per_token: number;
  min_block_chars: number;
  max_block_chars?: number;
};

export type DropReason =
  | "empty"
  | "duplicate"
  | "over_limit"
  | "budget_exhausted";

export type AssembledBlock = ContextBlock & {
  index: number;
  source_id: string;
  truncated: boolean;
};

export type DroppedBlock = {
  id: string;
  source_id: string;
  note_path: string | null;
  reason: DropReason;
};

export type ContextStats = {
  candidates: number;
  used: number;
  truncated: number;
  dropped: number;
  chars_used: number;
  chars_available: number | null;
};

export type ContextAssembly = {
  blocks: AssembledBlock[];
  dropped: DroppedBlock[];
  stats: ContextStats;
};

export const DEFAULT_CONTEXT_BUDGET: ContextBudget = {
  token_budget: 8000,
  reserve_tokens: 2500,
  chars_per_token: 4,
  min_block_chars: 200,
};

export const DEFAULT_CHARS_PER_TOKEN = 4;
const TRUNCATION_MARKER = "\n…[middle truncated]\n";
const TRUNCATION_HEAD_RATIO = 0.75;
const CJK =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\u3000-\u303F\uFF00-\uFFEF]/gu;

// The size of a text in budget characters. A tokenizer spends about one token
// on a CJK character, which is the price of four Latin ones.
export function text_cost(text: string): number {
  return (text.match(CJK) ?? []).reduce(
    (cost, char) => cost + DEFAULT_CHARS_PER_TOKEN - char.length,
    text.length,
  );
}

export function available_chars(budget: ContextBudget): number {
  return Math.max(
    0,
    (budget.token_budget - budget.reserve_tokens) * budget.chars_per_token,
  );
}

type Candidate = {
  block: ContextBlock;
  source_id: string;
  dedup_group: string;
  text: string;
  truncated: boolean;
  drop_reason: DropReason | null;
};

// Total order: (source rank, descending score, id). Source rank is declared
// recipe intent and outranks score; id keeps the key total so ordering never
// falls through to Array.prototype.sort's stability.
function compare_blocks(a: ContextBlock, b: ContextBlock): number {
  if (a.score !== b.score) return b.score - a.score;
  if (a.id < b.id) return -1;
  return a.id > b.id ? 1 : 0;
}

function rank_source(source: ContextSource): Candidate[] {
  const dedup_group = source.dedup_group ?? source.id;
  const max_blocks = source.max_blocks ?? Number.POSITIVE_INFINITY;
  let kept = 0;

  return [...source.blocks].sort(compare_blocks).map((block) => {
    const candidate: Candidate = {
      block,
      source_id: source.id,
      dedup_group,
      text: block.text,
      truncated: false,
      drop_reason: null,
    };
    if (block.text.trim() === "") {
      candidate.drop_reason = "empty";
      return candidate;
    }
    if (kept >= max_blocks) {
      candidate.drop_reason = "over_limit";
      return candidate;
    }
    kept += 1;
    return candidate;
  });
}

function note_key(candidate: Candidate): string | null {
  const { note_path } = candidate.block;
  if (note_path === null) return null;
  return JSON.stringify([candidate.dedup_group, note_path]);
}

function drop_duplicates(candidates: Candidate[]): void {
  const seen_ids = new Set<string>();
  const seen_notes = new Set<string>();

  for (const candidate of candidates) {
    if (candidate.drop_reason !== null) continue;
    const id = candidate.block.id;
    const key = note_key(candidate);

    if (seen_ids.has(id) || (key !== null && seen_notes.has(key))) {
      candidate.drop_reason = "duplicate";
      continue;
    }
    seen_ids.add(id);
    if (key !== null) seen_notes.add(key);
  }
}

function truncate_middle(text: string, keep: number): string {
  const head = Math.floor(keep * TRUNCATION_HEAD_RATIO);
  return (
    take_start(text, head) + TRUNCATION_MARKER + take_end(text, keep - head)
  );
}

// Both walk whole code points, so a cut never leaves half of an emoji.
function take_start(text: string, max_cost: number): string {
  let cost = 0;
  let end = 0;
  for (const char of text) {
    cost += text_cost(char);
    if (cost > max_cost) break;
    end += char.length;
  }
  return text.slice(0, end);
}

function take_end(text: string, max_cost: number): string {
  const chars = Array.from(text.slice(Math.max(0, text.length - max_cost - 1)));
  let cost = 0;
  let start = text.length;
  for (const char of chars.reverse()) {
    cost += text_cost(char);
    if (cost > max_cost) break;
    start -= char.length;
  }
  return text.slice(start);
}

export function shorten_to(text: string, max_chars: number): string {
  return truncate_middle(
    text,
    Math.max(0, max_chars - TRUNCATION_MARKER.length),
  );
}

// A capped block is shortened, never dropped: it still says what it matched
// on, and the blocks behind it keep their share of the budget. Pinned blocks
// are exempt — the question named them.
function cap_blocks(candidates: Candidate[], max_block_chars: number): void {
  for (const candidate of candidates) {
    if (
      candidate.block.pinned ||
      text_cost(candidate.text) <= max_block_chars
    ) {
      continue;
    }
    candidate.text = shorten_to(candidate.text, max_block_chars);
    candidate.truncated = true;
  }
}

// One unpinned block at most is truncated here: the first that crosses the boundary. The
// budget then counts as spent and every later block is dropped.
function fill(
  candidates: Candidate[],
  available: number,
  used: number,
  budget: ContextBudget,
): void {
  let spent = used;
  let exhausted = false;

  for (const candidate of candidates) {
    if (exhausted) {
      candidate.drop_reason = "budget_exhausted";
      continue;
    }
    const remaining = available - spent;
    if (remaining < budget.min_block_chars) {
      candidate.drop_reason = "budget_exhausted";
      exhausted = true;
      continue;
    }
    const cost = text_cost(candidate.text);
    if (cost <= remaining) {
      spent += cost;
      continue;
    }
    const keep = remaining - TRUNCATION_MARKER.length;
    if (keep < budget.min_block_chars) {
      candidate.drop_reason = "budget_exhausted";
      exhausted = true;
      continue;
    }
    candidate.text = truncate_middle(candidate.text, keep);
    candidate.truncated = true;
    spent = available;
    exhausted = true;
  }
}

// The most characters one block may take so that all of them fit. A block
// shorter than an equal share leaves the rest of its share to the others.
function share_limit(lengths: number[], available: number): number {
  const ascending = [...lengths].sort((a, b) => a - b);
  let remaining = available;
  for (const [position, length] of ascending.entries()) {
    const share = Math.floor(remaining / (ascending.length - position));
    if (length > share) return share;
    remaining -= length;
  }
  return available;
}

// The question named every pinned block, so they divide the budget instead of
// competing for it. One is dropped only when the shares are too small to read.
function share_between_pinned(
  pinned: Candidate[],
  available: number,
  min_block_chars: number,
): number {
  let held = pinned;
  while (held.length > 0) {
    const limit = share_limit(
      held.map((candidate) => text_cost(candidate.text)),
      available,
    );
    const oversized = held.filter(
      (candidate) => text_cost(candidate.text) > limit,
    );
    const last = oversized.at(-1);
    if (last && limit - TRUNCATION_MARKER.length < min_block_chars) {
      last.drop_reason = "budget_exhausted";
      held = held.filter((candidate) => candidate !== last);
      continue;
    }
    for (const candidate of oversized) {
      candidate.text = shorten_to(candidate.text, limit);
      candidate.truncated = true;
    }
    break;
  }
  return held.reduce((sum, candidate) => sum + text_cost(candidate.text), 0);
}

// Pinned blocks reserve budget first so retrieval cannot starve them, but they
// are still emitted in declared order.
function apply_budget(candidates: Candidate[], budget: ContextBudget): number {
  const available = available_chars(budget);
  const live = candidates.filter((c) => c.drop_reason === null);
  if (budget.max_block_chars !== undefined) {
    cap_blocks(live, budget.max_block_chars);
  }
  const used = share_between_pinned(
    live.filter((c) => c.block.pinned),
    available,
    budget.min_block_chars,
  );
  fill(
    live.filter((c) => !c.block.pinned),
    available,
    used,
    budget,
  );
  return available;
}

export function assemble_context(
  sources: ContextSource[],
  budget: ContextBudget | null,
): ContextAssembly {
  const candidates = sources.flatMap((source) => rank_source(source));
  drop_duplicates(candidates);
  const chars_available =
    budget === null ? null : apply_budget(candidates, budget);

  const blocks: AssembledBlock[] = [];
  const dropped: DroppedBlock[] = [];

  for (const candidate of candidates) {
    if (candidate.drop_reason !== null) {
      dropped.push({
        id: candidate.block.id,
        source_id: candidate.source_id,
        note_path: candidate.block.note_path,
        reason: candidate.drop_reason,
      });
      continue;
    }
    blocks.push({
      ...candidate.block,
      text: candidate.text,
      index: blocks.length + 1,
      source_id: candidate.source_id,
      truncated: candidate.truncated,
    });
  }

  const chars_used = blocks.reduce((sum, b) => sum + b.text.length, 0);
  const cost_used = blocks.reduce((sum, b) => sum + text_cost(b.text), 0);

  return {
    blocks,
    dropped,
    stats: {
      candidates: candidates.length,
      used: blocks.length,
      truncated: blocks.filter((b) => b.truncated).length,
      dropped: dropped.length,
      chars_used,
      // In characters of the text that was used, so that used / available is
      // the share of the token budget.
      chars_available:
        chars_available === null || cost_used === 0
          ? chars_available
          : Math.round((chars_available * chars_used) / cost_used),
    },
  };
}
