export function decode_href(href: string): string {
  try {
    return decodeURI(href);
  } catch {
    return href;
  }
}
