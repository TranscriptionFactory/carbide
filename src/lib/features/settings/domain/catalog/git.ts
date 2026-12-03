import {
  numeric_options,
  select,
  slot,
  type SettingEntry,
} from "$lib/features/settings/domain/settings_schema";
import type {
  GitAutocommitMode,
  GitPullStrategy,
} from "$lib/shared/types/editor_settings";
import type { SettingOption } from "$lib/features/settings/domain/settings_schema";

const AUTOCOMMIT_MODE_OPTIONS: SettingOption<GitAutocommitMode>[] = [
  { value: "off", label: "Off" },
  { value: "on_save", label: "On Save" },
  { value: "interval", label: "Every N Minutes" },
];

const INTERVAL_OPTIONS = numeric_options(
  [1, 2, 5, 10, 15, 30],
  (n) => `${String(n)} min`,
);

const PULL_STRATEGY_OPTIONS: SettingOption<GitPullStrategy>[] = [
  { value: "merge", label: "Merge" },
  { value: "rebase", label: "Rebase" },
  { value: "ff_only", label: "Fast-forward only" },
];

const AUTO_FETCH_INTERVAL_OPTIONS = numeric_options([0, 5, 15, 30, 60], (n) =>
  n === 0 ? "Off" : `${String(n)} min`,
);

export const GIT_SETTINGS: SettingEntry[] = [
  slot("git_remote_url", {
    vault_scoped: true,
    section: "Remote",
    label: "Origin Remote URL",
    description: "Set or update the origin remote for the active vault",
    keywords: [
      "git",
      "remote",
      "origin",
      "url",
      "github",
      "repository",
      "push",
    ],
  }),
  select("git_autocommit_mode", {
    section: "Auto-commit",
    label: "Auto-commit Mode",
    description: "When to automatically commit saved changes to Git",
    keywords: [
      "git",
      "autocommit",
      "auto commit",
      "commit",
      "version",
      "automatic",
      "mode",
    ],
    options: AUTOCOMMIT_MODE_OPTIONS,
    width: "w-36",
    resettable: true,
  }),
  select("git_autocommit_interval_minutes", {
    section: "Auto-commit",
    label: "Auto-commit Interval",
    description: "Minutes between automatic commits",
    keywords: [
      "git",
      "autocommit",
      "interval",
      "minutes",
      "timer",
      "frequency",
    ],
    options: INTERVAL_OPTIONS,
    width: "w-24",
    enabled_when: (settings) => settings.git_autocommit_mode === "interval",
    disabled_hint: "Set Auto-commit Mode to Every N Minutes to use this.",
    resettable: true,
  }),
  select("git_pull_strategy", {
    section: "Sync",
    label: "Pull Strategy",
    description: "How remote changes should be integrated on pull",
    keywords: ["git", "pull", "merge", "rebase", "ff-only", "strategy"],
    options: PULL_STRATEGY_OPTIONS,
    width: "w-36",
    resettable: true,
  }),
  select("git_auto_fetch_interval_minutes", {
    section: "Sync",
    label: "Auto-fetch Interval",
    description: "Refresh remote status periodically in the background",
    keywords: [
      "git",
      "fetch",
      "remote",
      "interval",
      "minutes",
      "background",
      "poll",
    ],
    options: AUTO_FETCH_INTERVAL_OPTIONS,
    width: "w-28",
    resettable: true,
  }),
];
