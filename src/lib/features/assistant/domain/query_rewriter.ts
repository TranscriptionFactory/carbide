import type { AssistantMessage } from "$lib/features/assistant/types/session";

export type QueryRewriteResult = {
  query: string;
  rewritten: boolean;
  boost_paths: string[];
};

const CONTINUATION_LEADS = new Set(["and", "but", "so", "then", "also"]);

const WH_LEADS = new Set([
  "why",
  "how",
  "what",
  "who",
  "whom",
  "when",
  "where",
  "which",
]);

const PRONOUNS = "it|its|that|this|they|them|those|these|he|she|him|her";
// Not \b, which also sees a word end next to a letter such as "ö" in "Höhe".
const PRONOUN = new RegExp(`(?<![^ ])(?:${PRONOUNS})(?![^ '])`);
// In a long question, "that" and "this" mostly start a clause or select a noun.
const PERSONAL_PRONOUN =
  /(?<![^ ])(?:it|its|they|them|he|she|him|her)(?![^ '])/;
// "This week" is a date, "is it possible to" has no referent, and "one" refers
// to something only after a word that selects it.
const NOT_A_REFERENCE =
  /\b(?:this|that|these|those) (?:day|week|weekend|month|quarter|year|morning|afternoon|evening|time)s?\b|\bit (?:is |was |be )?(?:possible|necessary|ok|okay|safe|worth|better|best|good|bad|easy|hard|important) (?:to|that|for)\b/g;
const SELECTED_ONE =
  /\b(?:which|each|other|another|next|last|first|second|third|new|old|right|wrong) ones?\b/;
const WHAT_ABOUT = /^(?:(?:and|but|so|then|also) )?(?:what|how) about\b/;

const QUESTION_WORDS = [
  ...WH_LEADS,
  ..."warum wieso weshalb wie wer wann wo".split(" "),
  ..."por qué cómo cuándo dónde quién cuál".split(" "),
  ..."pourquoi comment quoi quand où qui".split(" "),
  ..."perché quando dove chi quale".split(" "),
];
const REQUEST_WORDS = [
  ..."tell show give explain elaborate expand summarize continue go keep going".split(
    " ",
  ),
  ..."more else further again detail details example examples example on".split(
    " ",
  ),
  ..."can could would will you me us i we please the a an some any another other".split(
    " ",
  ),
  ..."of in to for about with is are was were do does did be".split(" "),
  ..."yes no ok okay sure thanks often many much long far".split(" "),
  ..."next happened exactly".split(" "),
  ..."und aber mehr weiter bitte y e et ma più más plus encore".split(" "),
];
// A question of only these words has no subject to search for.
const WORDS_WITHOUT_SUBJECT = new Set([
  ...CONTINUATION_LEADS,
  ...QUESTION_WORDS,
  ...REQUEST_WORDS,
]);

// "Go", "US" and "IT" are words of a request in lower case, and names here. The
// first word of a sentence or a line has a capital letter and is not a name.
const NAME_IN_REQUEST =
  /[\p{L}\p{N},][ \t]+(?!I\b)\p{Lu}|\b(?:in|for|with|about|of) go\b/u;

const CJK =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
const CJK_FOLLOW_UP =
  /^(?:为什么|為什麼|为何|怎么|怎麼|那(?!周|天|年|个月|個月)|然后|然後|还有|還有|继续|繼續|更多|详细|詳細|举例|舉例|它|他|她|这(?!周|天|年|个月|个星期)|這(?!週|天|年|個月)|なぜ|どうして|もっと|続け|それ|これ|その(?!日|週|年)|例えば|왜|더|계속|그것|이것|예를)/u;
const LATIN = /\p{Script=Latin}/u;

const MAX_DEPENDENT_WORDS = 8;
const MAX_ELLIPTICAL_WORDS = 3;
const MAX_CJK_FOLLOW_UP_CHARS = 12;
const MAX_CHAIN_LINKS = 3;
const BOOST_PATH_LIMIT = 8;

function words(text: string): string[] {
  return (
    text
      .normalize("NFC")
      .toLowerCase()
      .replaceAll("’", "'")
      .match(/[\p{L}\p{N}']+/gu) ?? []
  );
}

function has_subject(tokens: string[]): boolean {
  return tokens.some(
    (token) => !WORDS_WITHOUT_SUBJECT.has(token) && !PRONOUN.test(token),
  );
}

function is_cjk_follow_up(tokens: string[]): boolean {
  const text = tokens.join("");
  return text.length <= MAX_CJK_FOLLOW_UP_CHARS && CJK_FOLLOW_UP.test(text);
}

// In a long question, a pronoun refers to an earlier turn only if no subject
// stands before it.
function refers_back(tokens: string[]): boolean {
  const text = tokens.join(" ").replace(NOT_A_REFERENCE, "");
  if (tokens.length <= MAX_DEPENDENT_WORDS && SELECTED_ONE.test(text)) {
    return true;
  }
  if (tokens.length <= MAX_DEPENDENT_WORDS) return PRONOUN.test(text);
  const pronoun = PERSONAL_PRONOUN.exec(text);
  return pronoun !== null && !has_subject(words(text.slice(0, pronoun.index)));
}

function continues_subject(question: string): boolean {
  const tokens = words(question);
  const [first] = tokens;
  if (first === undefined) return false;
  if (is_cjk_follow_up(tokens)) return true;
  // No word list covers the other scripts, so there the length alone decides.
  if (!LATIN.test(question)) {
    return !CJK.test(question) && tokens.length <= MAX_ELLIPTICAL_WORDS;
  }
  if (refers_back(tokens) || WHAT_ABOUT.test(tokens.join(" "))) return true;
  if (tokens.length > MAX_DEPENDENT_WORDS) return false;
  return !has_subject(tokens) || CONTINUATION_LEADS.has(first);
}

function is_short_wh_question(question: string): boolean {
  const tokens = words(question);
  return WH_LEADS.has(tokens[0] ?? "") && tokens.length <= MAX_ELLIPTICAL_WORDS;
}

function is_dependent(question: string): boolean {
  return continues_subject(question) || is_short_wh_question(question);
}

// "What is OAuth?" names a subject. "Which valve?" only narrows the earlier one.
function names_subject(question: string): boolean {
  return (
    !continues_subject(question) &&
    (!is_short_wh_question(question) ||
      words(question).length === MAX_ELLIPTICAL_WORDS)
  );
}

function adds_to_subject(question: string): boolean {
  return has_subject(words(question)) || NAME_IN_REQUEST.test(question);
}

// "Tell me more" asks for the same subject again, so its words are not searched.
function is_request_for_more(question: string): boolean {
  const tokens = words(question);
  return (
    LATIN.test(question) &&
    !adds_to_subject(question) &&
    !tokens.some((token) => QUESTION_WORDS.includes(token))
  );
}

// The last question with a subject of its own, then the follow-ups after it that
// add to the subject.
function subject_of(history: AssistantMessage[]): string | null {
  const questions = history
    .filter((message) => message.role === "user")
    .map((message) => message.content.trim())
    .filter((content) => content !== "");
  const base_index = Math.max(0, questions.findLastIndex(names_subject));
  const base = questions[base_index];
  if (base === undefined) return null;
  const links = questions.slice(base_index + 1).filter(adds_to_subject);
  return [base, ...links.slice(-MAX_CHAIN_LINKS)].join(" ");
}

function recent_cited_paths(history: AssistantMessage[]): string[] {
  const paths: string[] = [];
  const seen = new Set<string>();
  for (const message of [...history].reverse()) {
    if (paths.length >= BOOST_PATH_LIMIT) break;
    if (message.role !== "assistant") continue;
    for (const citation of message.citations) {
      if (seen.has(citation.note_path)) continue;
      seen.add(citation.note_path);
      paths.push(citation.note_path);
    }
  }
  return paths;
}

export function rewrite_query(input: {
  question: string;
  history: AssistantMessage[];
}): QueryRewriteResult {
  const question = input.question.trim();

  if (is_dependent(question)) {
    const subject = subject_of(input.history);
    if (subject) {
      return {
        query: is_request_for_more(question)
          ? subject
          : `${subject} ${question}`,
        rewritten: true,
        boost_paths: recent_cited_paths(input.history),
      };
    }
  }

  return { query: question, rewritten: false, boost_paths: [] };
}
