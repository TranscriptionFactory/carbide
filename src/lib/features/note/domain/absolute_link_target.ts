export type AbsoluteLinkTarget = {
  path: string;
  suffix: string;
};

const FILE_URL_PREFIX = /^file:\/\/(?:localhost)?(?=\/)/i;

function normalize_absolute_path(path: string): string {
  const segments: string[] = [];
  for (const segment of path.split("/")) {
    if (segment === "" || segment === ".") continue;
    if (segment === "..") segments.pop();
    else segments.push(segment);
  }
  return `/${segments.join("/")}`;
}

export function parse_absolute_link_target(
  raw_target: string,
): AbsoluteLinkTarget | null {
  const target = raw_target.trim().replace(FILE_URL_PREFIX, "");
  if (!target.startsWith("/")) return null;
  const suffix_start = target.search(/[#?]/);
  const end = suffix_start === -1 ? target.length : suffix_start;
  const path = normalize_absolute_path(target.slice(0, end));
  return path === "/" ? null : { path, suffix: target.slice(end) };
}
