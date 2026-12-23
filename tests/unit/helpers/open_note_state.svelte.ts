export class OpenNote {
  open_note = $state<{ meta: { path: string } } | null>({
    meta: { path: "a.md" },
  });
}
