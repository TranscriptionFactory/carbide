import type { DateRange } from "$lib/shared/types/search";

export type QueryAnalysis = {
  topic: string;
  date_range: DateRange | null;
};

const DAY_MS = 86_400_000;
const RECENTLY_DAYS = 14;

function start_of_day(now: number): number {
  const d = new Date(now);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

function start_of_week(now: number): number {
  const d = new Date(start_of_day(now));
  const iso_day = (d.getDay() + 6) % 7;
  d.setDate(d.getDate() - iso_day);
  return d.getTime();
}

function start_of_month(now: number): number {
  const d = new Date(now);
  d.setHours(0, 0, 0, 0);
  d.setDate(1);
  return d.getTime();
}

function start_of_year(now: number): number {
  const d = new Date(now);
  d.setHours(0, 0, 0, 0);
  d.setMonth(0, 1);
  return d.getTime();
}

type DateRule = {
  re: RegExp;
  range: (now: number, match: RegExpMatchArray) => DateRange;
};

const DATE_RULES: DateRule[] = [
  {
    re: /\b(?:in |over |during |within )?(?:the )?(?:last|past|previous) (\d+) days?\b/i,
    range: (now, m) => ({ start_ms: now - Number(m[1]) * DAY_MS, end_ms: now }),
  },
  {
    re: /\b(?:in |over |during |within )?(?:the )?(?:last|past|previous) (\d+) weeks?\b/i,
    range: (now, m) => ({
      start_ms: now - Number(m[1]) * 7 * DAY_MS,
      end_ms: now,
    }),
  },
  {
    re: /\b(?:in |over |during |within )?(?:the )?(?:last|past|previous) (\d+) months?\b/i,
    range: (now, m) => ({
      start_ms: now - Number(m[1]) * 30 * DAY_MS,
      end_ms: now,
    }),
  },
  {
    re: /\b(?:in |over |during )?(?:the )?(?:last|past|previous) week\b/i,
    range: (now) => ({
      start_ms: start_of_week(start_of_week(now) - DAY_MS),
      end_ms: start_of_week(now),
    }),
  },
  {
    re: /\bthis week\b/i,
    range: (now) => ({ start_ms: start_of_week(now), end_ms: now }),
  },
  {
    re: /\byesterday\b/i,
    range: (now) => ({
      start_ms: start_of_day(now) - DAY_MS,
      end_ms: start_of_day(now),
    }),
  },
  {
    re: /\btoday\b/i,
    range: (now) => ({ start_ms: start_of_day(now), end_ms: now }),
  },
  {
    re: /\b(?:the )?(?:last|past|previous) month\b/i,
    range: (now) => ({
      start_ms: start_of_month(start_of_month(now) - DAY_MS),
      end_ms: start_of_month(now),
    }),
  },
  {
    re: /\bthis month\b/i,
    range: (now) => ({ start_ms: start_of_month(now), end_ms: now }),
  },
  {
    re: /\b(?:the )?(?:last|past|previous) year\b/i,
    range: (now) => ({
      start_ms: start_of_year(start_of_year(now) - DAY_MS),
      end_ms: start_of_year(now),
    }),
  },
  {
    re: /\bthis year\b/i,
    range: (now) => ({ start_ms: start_of_year(now), end_ms: now }),
  },
  {
    re: /\b(?:recently|lately)\b/i,
    range: (now) => ({ start_ms: now - RECENTLY_DAYS * DAY_MS, end_ms: now }),
  },
];

const LEADING_PHRASES = [
  "what notes do i have about",
  "what do my notes say about",
  "what have i written about",
  "what did i write about",
  "the notes i wrote about",
  "the notes i wrote",
  "summarize my notes about",
  "summarize my notes on",
  "show me the notes about",
  "find my notes about",
  "show me notes about",
  "what have i written",
  "summarize my notes",
  "find notes about",
  "what did i write",
  "notes i wrote about",
  "remind me about",
  "tell me about",
  "my notes about",
  "search for",
  "notes about",
  "summarize",
  "show me",
  "look up",
  "my notes on",
  "give me",
  "notes on",
  "remind me",
  "tell me",
  "find",
];

const EDGE_STOPWORDS = new Set([
  "about",
  "on",
  "of",
  "regarding",
  "the",
  "my",
  "a",
  "an",
  "please",
]);

function strip_leading_phrases(text: string): string {
  let current = text.trim();
  let changed = true;
  while (changed) {
    changed = false;
    const lower = current.toLowerCase();
    for (const phrase of LEADING_PHRASES) {
      if (lower.startsWith(phrase)) {
        const rest = current.slice(phrase.length);
        if (rest === "" || /^\s/.test(rest)) {
          current = rest.trim();
          changed = true;
          break;
        }
      }
    }
  }
  return current;
}

function strip_edge_stopwords(text: string): string {
  const tokens = text.split(/\s+/).filter((t) => t !== "");
  let start = 0;
  let end = tokens.length;
  while (start < end && EDGE_STOPWORDS.has((tokens[start] ?? "").toLowerCase()))
    start++;
  while (
    end > start &&
    EDGE_STOPWORDS.has((tokens[end - 1] ?? "").toLowerCase())
  )
    end--;
  return tokens.slice(start, end).join(" ");
}

const WRITTEN = "wrote|written|edited|jotted|drafted|noted";
const CHANGED = "updated|modified|changed|created|added|saved|took|taken";
const WRITE = "write|edit|jot|draft|note";
const CHANGE = "update|modify|change|create|add|save|take";

function authored(past: string, infinitive: string): RegExp {
  return new RegExp(
    `\\b(?:(?:did|have|had) (?:i|we) (?:${past}|${infinitive})|(?:i|we)(?:['’]ve)?(?: have| had| just| recently)* (?:${past}))\\b`,
    "i",
  );
}

const WRITING_BY_AUTHOR = authored(WRITTEN, WRITE);
const CHANGE_BY_AUTHOR = authored(CHANGED, CHANGE);
const CHANGED_NOTES = new RegExp(
  `\\bnotes? (?:\\w+ ){0,2}(?:${WRITTEN}|${CHANGED})\\b`,
  "i",
);
const CHANGE_REPORTED_BY_NOTES =
  /\b(?:(?:do|does|did) (?:\w+ ){0,3}notes? (?:say|mention)|notes? (?:says?|said|mentions?|mentioned) (?:that )?(?:i|we))\b/i;
const MENTIONS_NOTES = /\bnotes?\b/i;
const NOTES_FROM_AT_END = /\bnotes?\b.*\bfrom\s*$/i;
const PLANNED_FOR_AT_END = /\bfor\s*$/i;
const POSSESSIVE_AT_START = /^['’]s\b/i;
const POSSESSIVE_NOTES_AT_START = /^['’]s\s+notes?\b/i;

const QUESTION_WORD = "what|when|where|which|who|why|how";
const AUXILIARY =
  "(?:is|are|was|were|am|do|does|did|has|have|had|can|could|will|would|wo|shall|should|may|might|must)(?:n['’]t)?";
const SUBJECT_START =
  "i|we|you|he|she|it|they|this|that|these|those|the|a|an|my|our|your|his|her|its|their";

// "and how it works" continues the topic, "and how does it work" asks a new
// question. After "what", "which", "who" and "how many", a new question can
// also have the question word as its subject: "and what happened".
const NEW_QUESTION = [
  `(?:${QUESTION_WORD})(?:['’](?:s|re)|\\s+${AUXILIARY})\\b`,
  `(?:what|which|who|how (?:many|much))\\s+(?!(?:${SUBJECT_START})\\b)`,
].join("|");

// "who uses it last week": a present verb cannot be about a past date, so the
// date belongs to the writing. After "what" and "which" the word can be a plural
// noun ("what features shipped"), so there the object must follow it.
const PRESENT_QUESTION = [
  "who\\s+(?!(?:is|was|has|does)\\b)\\w+s\\b",
  "(?:what|which)\\s+(?!(?:is|was|has|does)\\b)\\w+s\\s+(?:it|them)\\b",
].join("|");
const PAST_DATE = /\b(?:last|past|previous|yesterday)\b/i;

// A period after a title, a short form or one letter ("U.S.") does not end a
// sentence. After one letter, a question word shows that it does.
function clause_end(new_question: string): RegExp {
  return new RegExp(
    [
      "[?!;]+\\s+",
      "(?<!\\b(?:dr|mr|mrs|ms|prof|st|vs|jr|sr|inc|ltd|corp|[a-z]))\\.\\s+",
      `(?<=\\b[a-z])(?<!\\b(?:e\\.g|i\\.e))\\.\\s+(?=(?:${QUESTION_WORD})\\b)`,
      `,?\\s+(?:and|but|so|then|also)\\s+(?=${new_question})`,
    ].join("|"),
    "i",
  );
}

const CLAUSE_END = clause_end(NEW_QUESTION);
const CLAUSE_END_BEFORE_PAST_DATE = clause_end(
  `(?!${PRESENT_QUESTION})(?:${NEW_QUESTION})`,
);
const NO_CLAUSE_OF_ITS_OWN =
  /^\W*(?:(?:and|but|so|then|also|or|what|when|how|about|only|just)\b\W*)*$/i;

// Only the clause that holds the date says what the date is about. A bare
// "And this week?" takes its verb from the question before it.
function clause_around_date(
  before: string,
  date: string,
  after: string,
): { before: string; after: string } {
  const end_before = PAST_DATE.test(date)
    ? CLAUSE_END_BEFORE_PAST_DATE
    : CLAUSE_END;
  const clause = {
    before: before.split(end_before).at(-1) ?? "",
    after: after.split(CLAUSE_END)[0] ?? "",
  };
  return NO_CLAUSE_OF_ITS_OWN.test(`${clause.before} ${clause.after}`)
    ? { before, after }
    : clause;
}

// The range filters on the time a note was last modified, so a date phrase may
// become one only when the question asks when notes were written.
function is_time_of_writing(before: string, after: string): boolean {
  if (POSSESSIVE_NOTES_AT_START.test(after)) return true;
  if (POSSESSIVE_AT_START.test(after) || PLANNED_FOR_AT_END.test(before)) {
    return false;
  }
  if (NOTES_FROM_AT_END.test(before)) return true;
  const rest = `${before} ${after}`;
  return (
    WRITING_BY_AUTHOR.test(rest) ||
    (!CHANGE_REPORTED_BY_NOTES.test(rest) &&
      (CHANGED_NOTES.test(rest) ||
        (MENTIONS_NOTES.test(rest) && CHANGE_BY_AUTHOR.test(rest))))
  );
}

function extract_date_range(
  question: string,
  now: number,
): { date_range: DateRange | null; without_date: string } {
  for (const rule of DATE_RULES) {
    const match = question.match(rule.re);
    if (!match) continue;
    const start = match.index ?? 0;
    const before = question.slice(0, start);
    const after = question.slice(start + match[0].length);
    const clause = clause_around_date(before, match[0], after);
    if (!is_time_of_writing(clause.before, clause.after)) break;
    return {
      date_range: rule.range(now, match),
      without_date: `${before} ${after.replace(POSSESSIVE_AT_START, "")}`,
    };
  }
  return { date_range: null, without_date: question };
}

const HAS_WORD = /[\p{L}\p{N}]/u;

export function analyze_query(question: string, now: number): QueryAnalysis {
  const { date_range, without_date } = extract_date_range(question.trim(), now);
  const topic = strip_edge_stopwords(strip_leading_phrases(without_date));
  return { topic: HAS_WORD.test(topic) ? topic : "", date_range };
}
