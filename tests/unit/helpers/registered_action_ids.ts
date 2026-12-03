import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { ACTION_IDS } from "$lib/app/action_registry/action_ids";

const SOURCE_ROOT = resolve(__dirname, "../../../src/lib");
const REGISTRATION_ID = /\bid:\s*([^,]+),/g;
const ACTION_ID_REFERENCE = /ACTION_IDS\.([a-z0-9_]+)/g;

function source_files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return source_files(path);
    return /\.(ts|svelte)$/.test(entry.name) ? [path] : [];
  });
}

// Reads the registrations from source because no test builds the full app
// context. An `id:` property can hold a ternary over two ids, so every
// ACTION_IDS reference up to the property's closing comma counts.
export function registered_action_ids(): Set<string> {
  const ids = new Set<string>();
  const known = ACTION_IDS as Record<string, string>;
  for (const file of source_files(SOURCE_ROOT)) {
    const source = readFileSync(file, "utf8");
    for (const registration of source.matchAll(REGISTRATION_ID)) {
      for (const reference of (registration[1] ?? "").matchAll(
        ACTION_ID_REFERENCE,
      )) {
        const id = known[reference[1] ?? ""];
        if (id) ids.add(id);
      }
    }
  }
  return ids;
}
