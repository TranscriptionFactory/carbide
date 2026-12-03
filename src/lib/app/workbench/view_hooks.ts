import { ACTION_IDS, type ActionId } from "$lib/app/action_registry/action_ids";
import type { WorkbenchViewId } from "$lib/app/workbench/workbench_location";

export type ViewHooks = { show?: ActionId; close?: ActionId };

const VIEW_HOOKS: Partial<Record<WorkbenchViewId, ViewHooks>> = {
  assistant: { show: ACTION_IDS.assistant_open_panel },
  terminal: {
    show: ACTION_IDS.terminal_open,
    close: ACTION_IDS.terminal_close,
  },
};

export function view_hooks(id: WorkbenchViewId | null): ViewHooks {
  return (id && VIEW_HOOKS[id]) || {};
}
