import type {
  AssistantToolEvent,
  AssistantToolPermission,
} from "$lib/features/assistant/types/session";

export function is_open_permission(
  permission: AssistantToolPermission | undefined,
): permission is AssistantToolPermission {
  return permission !== undefined && permission.resolved === undefined;
}

export function has_open_permission(
  events: AssistantToolEvent[] | undefined,
): boolean {
  return (events ?? []).some((event) => is_open_permission(event.permission));
}
