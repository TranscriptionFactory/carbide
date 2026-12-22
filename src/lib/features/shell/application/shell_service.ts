import type { ShellPort } from "$lib/features/shell/ports";
import { error_message } from "$lib/shared/utils/error_message";
import { create_logger } from "$lib/shared/utils/logger";

const log = create_logger("shell_service");

export type ShellResult =
  | { status: "success" }
  | { status: "failed"; error: string };

export class ShellService {
  constructor(private readonly shell_port: ShellPort) {}

  open_url(url: string): Promise<ShellResult> {
    return this.run("Open URL failed", { url }, () =>
      this.shell_port.open_url(url),
    );
  }

  open_path(path: string): Promise<ShellResult> {
    return this.run("Open path failed", { path }, () =>
      this.shell_port.open_path(path),
    );
  }

  reveal_in_file_manager(path: string): Promise<ShellResult> {
    return this.run("Reveal in file manager failed", { path }, () =>
      this.shell_port.reveal_in_file_manager(path),
    );
  }

  private async run(
    log_label: string,
    target: Record<string, string>,
    call: () => Promise<void>,
  ): Promise<ShellResult> {
    try {
      await call();
      return { status: "success" };
    } catch (error) {
      const message = error_message(error);
      log.error(log_label, { error: message, ...target });
      return { status: "failed", error: message };
    }
  }
}
