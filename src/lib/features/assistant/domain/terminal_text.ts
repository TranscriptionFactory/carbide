// OSC first: its introducer byte `]` also falls inside the single-character
// escape range, so the terminated form has to win the alternation.
const ANSI_PATTERN = new RegExp(
  [
    "\\u001B\\][\\s\\S]*?(?:\\u0007|\\u001B\\\\)",
    "\\u001B\\[[0-?]*[ -/]*[@-~]",
    "\\u001B[ -/]+[0-~]",
    "\\u001B[@-Z\\\\-_]",
  ].join("|"),
  "g",
);

export function strip_ansi(text: string): string {
  return text.replace(ANSI_PATTERN, "");
}

export function render_terminal_text(text: string): string {
  return strip_ansi(text).split("\n").map(collapse_redraws).join("\n");
}

function collapse_redraws(line: string): string {
  const without_crlf_residue = line.replace(/\r+$/, "");
  const last_return = without_crlf_residue.lastIndexOf("\r");
  return apply_backspaces(without_crlf_residue.slice(last_return + 1));
}

// A backspace moves the cursor and erases nothing. The next character
// overwrites the one below the cursor.
function apply_backspaces(line: string): string {
  if (!line.includes("\b")) return line;
  const cells: string[] = [];
  let cursor = 0;
  for (const char of line) {
    if (char === "\b") {
      cursor = Math.max(0, cursor - 1);
      continue;
    }
    cells[cursor] = char;
    cursor += 1;
  }
  return cells.join("");
}
