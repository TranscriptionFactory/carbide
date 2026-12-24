import type {
  LinkRepairProgress,
  LinkRepairResult,
  LinkRepairService,
} from "$lib/features/links/application/link_repair_service";
import type { VaultId } from "$lib/shared/types/ids";

export function build_link_repair_success_message(
  result: LinkRepairResult,
): string | null {
  if (result.rewritten === 0) return null;
  const noun = result.rewritten === 1 ? "note" : "notes";
  return `Link repair complete: ${String(result.rewritten)} ${noun} updated`;
}

const MAX_NAMED_FAILURES = 3;

export function build_link_repair_failed_message(
  failed: readonly string[],
): string {
  const named = failed.slice(0, MAX_NAMED_FAILURES).join(", ");
  const unnamed = failed.length - MAX_NAMED_FAILURES;
  const more = unnamed > 0 ? ` and ${String(unnamed)} more` : "";
  const noun = failed.length === 1 ? "note" : "notes";
  return `${String(failed.length)} ${noun} not updated: ${named}${more}`;
}

export function build_link_repair_progress_message(
  progress: LinkRepairProgress,
): string {
  return `Repairing links ${String(progress.processed)}/${String(progress.total)}`;
}

export async function run_link_repair_operation(input: {
  link_repair: LinkRepairService | null;
  vault_id: VaultId;
  path_map: Map<string, string>;
  on_start: (message: string) => void;
  on_progress: (message: string) => void;
  on_success: (message: string | null) => void;
  on_failed: (message: string) => void;
  on_error: (error: unknown) => void;
}): Promise<void> {
  const {
    link_repair,
    vault_id,
    path_map,
    on_start,
    on_progress,
    on_success,
    on_failed,
    on_error,
  } = input;

  if (!link_repair || path_map.size === 0) return;

  on_start(
    build_link_repair_progress_message({ processed: 0, total: path_map.size }),
  );

  try {
    const result = await link_repair.repair_links(
      vault_id,
      path_map,
      (progress) => {
        on_progress(build_link_repair_progress_message(progress));
      },
    );
    if (result.failed.length > 0) {
      on_failed(build_link_repair_failed_message(result.failed));
      return;
    }
    on_success(build_link_repair_success_message(result));
  } catch (error) {
    on_error(error);
  }
}
