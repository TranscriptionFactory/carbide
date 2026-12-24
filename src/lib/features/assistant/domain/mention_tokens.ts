const CJK = String.raw`\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}`;
const NAME_CHAR = String.raw`[\p{L}\p{M}\p{N}/_.\-]`;
// A bare name goes to the next space. CJK text has no spaces, so there a name in
// another script ends where the CJK text starts. A period at the end belongs to
// the sentence.
const BARE_NAME = `(?:(?=[${CJK}])${NAME_CHAR}+|(?:(?![${CJK}])${NAME_CHAR})+)(?<!\\.)`;
// A bare "@" after a letter or a digit belongs to an email address, but CJK text
// can stand before a mention with no space.
const NOT_IN_EMAIL = `(?<!(?![${CJK}])[\\p{L}\\p{M}\\p{N}_])`;
const DELIMITED_NAME = String.raw`(?:\\[\]\\]|[^\]\n])+`;
const MENTION = `@\\[(${DELIMITED_NAME})\\]|${NOT_IN_EMAIL}@(${BARE_NAME})`;
const MENTION_RE = new RegExp(MENTION, "gu");
// One space on each side, so a removed mention takes only the space it needed.
const SPACED_MENTION_RE = new RegExp(`( ?)(?:${MENTION})( ?)`, "gu");

export type ParsedMentions = {
  mentions: string[];
  cleaned_question: string;
};

function mention_name(
  delimited: string | undefined,
  bare: string | undefined,
): string {
  return delimited === undefined
    ? (bare ?? "")
    : delimited.replace(/\\([\]\\])/g, "$1").trim();
}

export function parse_mentions(question: string): ParsedMentions {
  const mentions: string[] = [];
  const cleaned_question = question.replace(
    MENTION_RE,
    (_match, delimited: string | undefined, bare: string | undefined) => {
      const name = mention_name(delimited, bare);
      if (name !== "" && !mentions.includes(name)) mentions.push(name);
      return name;
    },
  );
  return { mentions, cleaned_question };
}

export function format_mention_token(target: string): string {
  const bare = `@${target}`;
  const { mentions, cleaned_question } = parse_mentions(bare);
  return mentions[0] === target && cleaned_question === target
    ? bare
    : `@[${target.replace(/[\]\\]/g, "\\$&")}]`;
}

export function strip_mention(question: string, mention: string): string {
  return question.replace(
    SPACED_MENTION_RE,
    (
      match,
      before: string,
      delimited: string | undefined,
      bare: string | undefined,
      after: string,
    ) => {
      if (mention_name(delimited, bare) !== mention) return match;
      return before && after ? " " : "";
    },
  );
}
