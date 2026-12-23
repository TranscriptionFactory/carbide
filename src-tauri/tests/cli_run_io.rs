#![cfg(unix)]

use crate::features::ai::service::{execute_cli, AiExecState, AiProviderConfig, AiTransport};
use crate::features::ai::stream::{run_streaming_cli, AiStreamEvent, CliStream};
use crate::features::pipeline::service as pipeline;
use crate::tests::executable_script::write_executable_script;
use std::future::Future;
use std::path::Path;
use std::time::Duration;
use tokio::sync::oneshot;

// Larger than the pipe buffer, so a write or a print of it cannot finish
// unless the other side reads.
const LARGE: usize = 512 * 1024;
const PRINT_LARGE: &str = "head -c 524288 /dev/zero | tr '\\0' x";
const HANG_LIMIT: Duration = Duration::from_secs(10);

struct Cli {
    dir: tempfile::TempDir,
    command: String,
}

impl Cli {
    fn new(body: &str) -> Self {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("fake-cli");
        write_executable_script(&path, &format!("#!/bin/sh\n{body}\n"));
        let command = path.to_string_lossy().to_string();
        Self { dir, command }
    }

    fn cwd(&self) -> &str {
        self.dir.path().to_str().unwrap()
    }

    async fn stream(&self, prompt: &str, options: StreamOptions) -> Streamed {
        let path = std::env::var("PATH").unwrap();
        let mut streamed = Streamed::default();
        let (abort_tx, abort_rx) = oneshot::channel();
        let run = run_streaming_cli(
            |event| streamed.events.push(event),
            CliStream {
                command: &self.command,
                args: &[],
                prompt,
                prompt_via_stdin: !options.prompt_in_args,
                path: &path,
                cwd: Some(self.cwd()),
                stream_json: false,
                timeout: options.timeout,
            },
            abort_rx,
        );
        let stop = async {
            match options.stop_after {
                Some(delay) => {
                    tokio::time::sleep(delay).await;
                    let _ = abort_tx.send(());
                }
                None => std::future::pending::<()>().await,
            }
        };
        let result = within_hang_limit(async {
            tokio::pin!(run);
            tokio::select! {
                result = &mut run => result,
                _ = stop => run.await,
            }
        })
        .await;
        if let Err(error) = result {
            streamed.events.push(AiStreamEvent::Error { error });
        }
        streamed
    }

    async fn one_shot(&self, prompt: &str, args: &[&str]) -> (bool, String, Option<String>) {
        let provider = AiProviderConfig {
            id: "test".to_string(),
            name: "Test".to_string(),
            transport: AiTransport::Cli {
                command: self.command.clone(),
                args: args.iter().map(|arg| arg.to_string()).collect(),
                stream_args: None,
                acp: None,
            },
            model: None,
            context_window_tokens: None,
            install_url: None,
            is_preset: None,
        };
        let result = execute_cli(
            &AiExecState::default(),
            provider,
            self.cwd().to_string(),
            "note.md".to_string(),
            prompt.to_string(),
            Some(5),
            None,
        )
        .await
        .unwrap();
        (result.success, result.output, result.error)
    }
}

#[derive(Default)]
struct StreamOptions {
    prompt_in_args: bool,
    timeout: Option<Duration>,
    stop_after: Option<Duration>,
}

#[derive(Default)]
struct Streamed {
    events: Vec<AiStreamEvent>,
}

impl Streamed {
    fn text(&self) -> String {
        self.events
            .iter()
            .filter_map(|event| match event {
                AiStreamEvent::Text { text } => Some(text.as_str()),
                _ => None,
            })
            .collect()
    }

    fn errors(&self) -> Vec<&str> {
        self.events
            .iter()
            .filter_map(|event| match event {
                AiStreamEvent::Error { error } => Some(error.as_str()),
                _ => None,
            })
            .collect()
    }

    fn assert_done(&self) {
        assert_eq!(self.errors(), Vec::<&str>::new());
        assert!(matches!(self.events.last(), Some(AiStreamEvent::Done)));
    }

    fn only_error(&self) -> &str {
        assert!(
            !self.events.iter().any(|e| matches!(e, AiStreamEvent::Done)),
            "a failed run must not report Done"
        );
        let errors = self.errors();
        assert_eq!(errors.len(), 1, "{errors:?}");
        errors[0]
    }
}

async fn within_hang_limit<T>(run: impl Future<Output = T>) -> T {
    tokio::time::timeout(HANG_LIMIT, run)
        .await
        .expect("the run hung")
}

fn process_is_alive(pid_file: &Path) -> bool {
    let pid = std::fs::read_to_string(pid_file).unwrap();
    std::process::Command::new("kill")
        .args(["-0", pid.trim()])
        .output()
        .unwrap()
        .status
        .success()
}

const NEVER_READS: &str = "echo $$ > pid; exec sleep 60";

#[tokio::test]
async fn the_timeout_ends_a_stream_whose_cli_never_reads_the_prompt() {
    let cli = Cli::new(NEVER_READS);

    let streamed = cli
        .stream(
            &"x".repeat(LARGE),
            StreamOptions {
                timeout: Some(Duration::from_secs(1)),
                ..Default::default()
            },
        )
        .await;

    assert_eq!(streamed.only_error(), pipeline::TIMED_OUT_ERROR);
    assert!(!process_is_alive(&cli.dir.path().join("pid")));
}

#[tokio::test]
async fn stop_ends_a_stream_whose_cli_never_reads_the_prompt() {
    let cli = Cli::new(NEVER_READS);

    let streamed = cli
        .stream(
            &"x".repeat(LARGE),
            StreamOptions {
                stop_after: Some(Duration::from_secs(1)),
                ..Default::default()
            },
        )
        .await;

    assert_eq!(streamed.only_error(), pipeline::ABORTED_ERROR);
    assert!(!process_is_alive(&cli.dir.path().join("pid")));
}

#[tokio::test]
async fn a_streamed_cli_can_fill_its_output_before_it_reads_the_prompt() {
    for redirect in ["", " >&2"] {
        let cli = Cli::new(&format!("{{ {PRINT_LARGE}; echo; }}{redirect}\nwc -c"));

        let streamed = cli
            .stream(&"p".repeat(LARGE), StreamOptions::default())
            .await;

        streamed.assert_done();
        let last_line = streamed.text().lines().last().unwrap().trim().to_string();
        assert_eq!(last_line, LARGE.to_string());
    }
}

#[tokio::test]
async fn a_one_shot_cli_can_fill_its_output_before_it_reads_the_prompt() {
    for redirect in ["", " >&2"] {
        let cli = Cli::new(&format!("{{ {PRINT_LARGE}; echo; }}{redirect}\nwc -c"));

        let (success, output, error) = cli.one_shot(&"p".repeat(LARGE), &[]).await;

        assert!(success, "{error:?}");
        assert_eq!(output.lines().last().unwrap().trim(), LARGE.to_string());
    }
}

#[tokio::test]
async fn an_early_exit_of_a_streamed_cli_shows_its_own_error() {
    let cli = Cli::new("echo 'error: unknown option --effort' >&2; exit 2");

    let streamed = cli
        .stream(&"x".repeat(LARGE), StreamOptions::default())
        .await;

    assert_eq!(
        streamed.only_error(),
        format!(
            "`{}` exited with code 2: error: unknown option --effort",
            cli.command
        )
    );
}

#[tokio::test]
async fn a_streamed_cli_that_answers_without_reading_the_prompt_succeeds() {
    let cli = Cli::new("echo hello");

    let streamed = cli
        .stream(&"x".repeat(LARGE), StreamOptions::default())
        .await;

    streamed.assert_done();
    assert_eq!(streamed.text(), "hello\n");
}

#[tokio::test]
async fn a_streamed_cli_with_the_prompt_in_its_args_gets_no_stdin() {
    let cli = Cli::new("readlink /proc/self/fd/0 || true\ncat\necho answer");
    let options = StreamOptions {
        prompt_in_args: true,
        timeout: Some(Duration::from_secs(5)),
        ..Default::default()
    };

    let streamed = cli.stream("the prompt", options).await;

    streamed.assert_done();
    assert!(streamed.text().ends_with("answer\n"));
    #[cfg(target_os = "linux")]
    assert_eq!(streamed.text(), "/dev/null\nanswer\n");
}

#[tokio::test]
async fn a_one_shot_cli_with_the_prompt_in_its_args_reads_an_empty_stdin() {
    let cli = Cli::new("cat\necho \"answer to $1\"");

    let (success, output, error) = cli.one_shot("the prompt", &["{prompt}"]).await;

    assert!(success, "{error:?}");
    assert_eq!(output, "answer to the prompt");
}

#[tokio::test]
async fn an_invalid_byte_does_not_cut_a_streamed_answer() {
    let cli = Cli::new("cat >/dev/null\nprintf 'one\\ntw\\377o\\r\\nthree'");

    let streamed = cli.stream("p", StreamOptions::default()).await;

    streamed.assert_done();
    assert_eq!(streamed.text(), "one\ntw\u{fffd}o\nthree\n");
}

#[tokio::test]
async fn an_invalid_byte_does_not_hide_the_error_of_a_streamed_run() {
    let cli = Cli::new("cat >/dev/null\nprintf 'quota \\377 reached\\n' >&2\nexit 1");

    let streamed = cli.stream("p", StreamOptions::default()).await;

    assert!(
        streamed.only_error().ends_with("code 1: quota \u{fffd} reached"),
        "{}",
        streamed.only_error()
    );
}

#[tokio::test]
async fn an_invalid_byte_does_not_empty_a_one_shot_reply() {
    let cli = Cli::new("cat >/dev/null\nprintf 'one\\ntw\\377o\\n'");
    let (success, output, _) = cli.one_shot("p", &[]).await;
    assert!(success);
    assert_eq!(output, "one\ntw\u{fffd}o");

    let cli = Cli::new("cat >/dev/null\nprintf 'quota \\377 reached\\n' >&2\nexit 1");
    let (_, _, error) = cli.one_shot("p", &[]).await;
    assert_eq!(error.as_deref(), Some("quota \u{fffd} reached"));

    let cli = Cli::new("cat >/dev/null\necho progress\nprintf 'tw\\377o\\n' > \"$1\"");
    let (_, output, _) = cli.one_shot("p", &["{output_file}"]).await;
    assert_eq!(output, "tw\u{fffd}o");
}

#[tokio::test]
async fn a_one_shot_reply_keeps_the_indentation_of_its_first_line() {
    const REPLY: &str = "printf '\\n  \\n    if x:\\n        y()\\n\\n'";

    let cli = Cli::new(&format!("cat >/dev/null\n{REPLY}"));
    let (_, output, _) = cli.one_shot("p", &[]).await;
    assert_eq!(output, "    if x:\n        y()");

    let cli = Cli::new(&format!("cat >/dev/null\necho progress\n{REPLY} > \"$1\""));
    let (_, output, _) = cli.one_shot("p", &["{output_file}"]).await;
    assert_eq!(output, "    if x:\n        y()");
}

#[tokio::test]
async fn the_echo_of_an_indented_prompt_is_not_part_of_the_error() {
    let cli = Cli::new("echo user >&2; cat >&2; echo >&2; echo 'ERROR: quota' >&2; exit 1");

    let (_, _, error) = cli.one_shot("    let x = 1;\n    let y = 2;", &[]).await;

    assert_eq!(error.as_deref(), Some("user\n\nERROR: quota"));
}

#[tokio::test]
async fn the_echo_of_an_indented_prompt_that_the_cli_trimmed_is_not_part_of_the_error() {
    let cli = Cli::new("printf 'user\\nlet x = 1;\\nERROR: quota\\n' >&2; exit 1");

    let (_, _, error) = cli.one_shot("    let x = 1;", &[]).await;

    assert_eq!(error.as_deref(), Some("user\n\nERROR: quota"));
}
