export const DEFAULT_CHARS_PER_TOKEN = 4;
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

// Both walk whole code points, so a cut never leaves half of an emoji.
export function take_start(text: string, max_cost: number): string {
  let cost = 0;
  let end = 0;
  for (const char of text) {
    cost += text_cost(char);
    if (cost > max_cost) break;
    end += char.length;
  }
  return text.slice(0, end);
}

export function take_end(text: string, max_cost: number): string {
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
