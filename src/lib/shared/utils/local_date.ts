const DATE_KEY_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

export function local_date_key(date: Date): string {
  const year = String(date.getFullYear()).padStart(4, "0");
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

// The Date constructor reads "2026-12-22" as midnight UTC, which is the day
// before in a time zone west of UTC. It also rolls 2026-02-31 over to March.
export function parse_local_date_key(key: string): Date | null {
  const match = DATE_KEY_PATTERN.exec(key);
  if (!match) return null;
  const date = new Date(
    Number(match[1]),
    Number(match[2]) - 1,
    Number(match[3]),
  );
  return local_date_key(date) === key ? date : null;
}
