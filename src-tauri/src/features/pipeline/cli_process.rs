use crate::shared::process_tree::{kill_process_tree, start_process_group};
use futures_util::future::{FutureExt, Shared};
use std::future::Future;
use std::io::{self, ErrorKind};
use std::pin::{pin, Pin};
use std::process::ExitStatus;
use std::task::{Context, Poll};
use std::time::Duration;
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWriteExt, ReadBuf};
use tokio::process::{Child, ChildStderr, ChildStdin, ChildStdout, Command};
use tokio::sync::oneshot;

const OUTPUT_GRACE: Duration = Duration::from_secs(2);

type OutputEnd = Shared<oneshot::Receiver<()>>;

/// A CLI and the processes that it starts.
pub struct CliProcess {
    child: Child,
    group: Option<u32>,
    end_output: Option<oneshot::Sender<()>>,
    output_end: OutputEnd,
}

impl CliProcess {
    pub fn spawn(mut cmd: Command) -> io::Result<Self> {
        start_process_group(&mut cmd);
        let child = cmd.spawn()?;
        let group = child.id();
        let (end_output, output_end) = oneshot::channel();
        Ok(Self {
            child,
            group,
            end_output: Some(end_output),
            output_end: output_end.shared(),
        })
    }

    pub fn take_stdin(&mut self) -> Option<ChildStdin> {
        self.child.stdin.take()
    }

    pub fn take_stdout(&mut self) -> Option<CliOutput<ChildStdout>> {
        let pipe = self.child.stdout.take()?;
        Some(CliOutput::new(pipe, self.output_end.clone()))
    }

    pub fn take_stderr(&mut self) -> Option<CliOutput<ChildStderr>> {
        let pipe = self.child.stderr.take()?;
        Some(CliOutput::new(pipe, self.output_end.clone()))
    }

    /// Waits for the exit and for `read`, which reads the output to its end. A
    /// process that the CLI left behind can hold the output open: it is killed
    /// with the group, and the output ends also if it is outside the group.
    pub async fn finish<T>(&mut self, read: impl Future<Output = T>) -> io::Result<(ExitStatus, T)> {
        let mut read = pin!(read);
        let exited = async {
            let status = self.child.wait().await;
            tokio::time::sleep(OUTPUT_GRACE).await;
            status
        };
        tokio::select! {
            output = &mut read => Ok((self.child.wait().await?, output)),
            status = exited => {
                self.kill().await;
                self.end_output.take();
                Ok((status?, read.await))
            }
        }
    }

    pub async fn kill(&mut self) {
        kill_process_tree(&mut self.child, self.group).await;
    }
}

/// Reports the end of the pipe also when the run ends and a process that is still
/// alive holds the pipe open.
pub struct CliOutput<R> {
    pipe: R,
    end: OutputEnd,
    ended: bool,
}

impl<R> CliOutput<R> {
    fn new(pipe: R, end: OutputEnd) -> Self {
        Self {
            pipe,
            end,
            ended: false,
        }
    }
}

impl<R: AsyncRead + Unpin> AsyncRead for CliOutput<R> {
    fn poll_read(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buf: &mut ReadBuf<'_>,
    ) -> Poll<io::Result<()>> {
        if self.ended {
            return Poll::Ready(Ok(()));
        }
        if let Poll::Ready(read) = Pin::new(&mut self.pipe).poll_read(cx, buf) {
            return Poll::Ready(read);
        }
        if self.end.poll_unpin(cx).is_ready() {
            self.ended = true;
            return Poll::Ready(Ok(()));
        }
        Poll::Pending
    }
}

pub async fn read_lossy(output: Option<impl AsyncRead + Unpin>) -> String {
    let mut bytes = Vec::new();
    if let Some(mut output) = output {
        let _ = output.read_to_end(&mut bytes).await;
    }
    String::from_utf8_lossy(&bytes).into_owned()
}

/// Resolves only for a failure that must end the run. A broken pipe means that
/// the child closed its stdin or exited, so its status and stderr give the answer.
pub async fn stdin_write_error(stdin: Option<ChildStdin>, text: &str) -> io::Error {
    if let Some(mut stdin) = stdin {
        if let Err(e) = stdin.write_all(text.as_bytes()).await {
            if e.kind() != ErrorKind::BrokenPipe {
                return e;
            }
        }
    }
    std::future::pending().await
}
