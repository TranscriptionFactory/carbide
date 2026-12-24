export function dropped_mentions_notice(titles: string[]): string {
  return `Mentioned but not sent: ${titles.join(", ")}.`;
}
