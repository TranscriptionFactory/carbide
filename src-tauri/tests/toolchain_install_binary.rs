#![cfg(unix)]

use crate::features::toolchain::downloader::install_binary;
use std::io::Write;
use std::os::unix::fs::PermissionsExt;
use std::path::Path;
use std::process::Command;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

const SCRIPT: &[u8] = b"#!/bin/sh\necho installed\n";

fn output_of(binary: &Path) -> std::io::Result<String> {
    let output = Command::new(binary).output()?;
    Ok(String::from_utf8_lossy(&output.stdout).into_owned())
}

fn tar_gz(name: &str) -> Vec<u8> {
    let encoder = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::fast());
    let mut archive = tar::Builder::new(encoder);
    let mut header = tar::Header::new_gnu();
    header.set_size(SCRIPT.len() as u64);
    header.set_mode(0o644);
    archive.append_data(&mut header, name, SCRIPT).unwrap();
    archive.into_inner().unwrap().finish().unwrap()
}

fn zip(name: &str) -> Vec<u8> {
    let mut archive = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
    archive
        .start_file(name, zip::write::SimpleFileOptions::default())
        .unwrap();
    archive.write_all(SCRIPT).unwrap();
    archive.finish().unwrap().into_inner()
}

#[tokio::test]
async fn each_archive_form_installs_an_executable_binary() {
    let dir = tempfile::tempdir().unwrap();
    for (asset, data) in [
        ("tool", SCRIPT.to_vec()),
        ("tool.tar.gz", tar_gz("release/tool")),
        ("tool.zip", zip("release/tool")),
    ] {
        let dest = dir.path().join(format!("it's {asset}"));
        install_binary(&data, asset, &dest, "tool").await.unwrap();

        assert_eq!(std::fs::read(&dest).unwrap(), SCRIPT);
        assert_eq!(std::fs::metadata(&dest).unwrap().permissions().mode() & 0o777, 0o755);
        assert_eq!(output_of(&dest).unwrap(), "installed\n");
    }
}

#[tokio::test]
async fn a_binary_larger_than_a_pipe_installs_whole() {
    let dir = tempfile::tempdir().unwrap();
    let dest = dir.path().join("tool");
    let data: Vec<u8> = (0..3_000_000u32).map(|i| (i % 251) as u8).collect();

    install_binary(&data, "tool", &dest, "tool").await.unwrap();

    assert!(std::fs::read(&dest).unwrap() == data);
}

#[tokio::test]
async fn a_failed_write_names_the_file_and_the_cause() {
    let dir = tempfile::tempdir().unwrap();
    let dest = dir.path().join("missing").join("tool");

    let error = install_binary(SCRIPT, "tool", &dest, "tool").await.unwrap_err();

    assert!(error.contains("Failed to write"), "{error}");
}

// A child that another thread forks during the write holds the descriptor of the
// binary until it executes, and the kernel refuses to execute the binary then.
#[tokio::test]
async fn an_installed_binary_starts_while_other_threads_start_processes() {
    let dir = tempfile::tempdir().unwrap();
    let stop = AtomicBool::new(false);
    let mut refused = Vec::new();

    std::thread::scope(|scope| {
        for _ in 0..8 {
            scope.spawn(|| {
                while !stop.load(Ordering::Relaxed) {
                    let _ = Command::new("true").output();
                }
            });
        }
        let started = Instant::now();
        let runtime = tokio::runtime::Handle::current();
        let mut index = 0;
        while index < 1500 && started.elapsed() < Duration::from_secs(30) {
            let dest = dir.path().join(format!("tool-{index}"));
            let install = install_binary(SCRIPT, "tool", &dest, "tool");
            std::thread::scope(|inner| {
                inner.spawn(|| runtime.block_on(install).unwrap());
            });
            if let Err(e) = output_of(&dest) {
                refused.push(e.to_string());
            }
            index += 1;
        }
        stop.store(true, Ordering::Relaxed);
    });

    assert!(refused.is_empty(), "{} refused: {}", refused.len(), refused[0]);
}
