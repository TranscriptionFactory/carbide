use std::path::{Path, PathBuf};

const INSTALL_NAME: &str = "carbide";

fn home_dir() -> PathBuf {
    std::env::var("HOME")
        .or_else(|_| std::env::var("USERPROFILE"))
        .map(PathBuf::from)
        .unwrap_or_else(|_| PathBuf::from("."))
}

#[cfg(target_os = "windows")]
fn local_app_data_dir() -> PathBuf {
    std::env::var("LOCALAPPDATA")
        .map(PathBuf::from)
        .unwrap_or_else(|_| home_dir().join("AppData/Local"))
}

fn install_dir() -> PathBuf {
    #[cfg(target_os = "windows")]
    {
        local_app_data_dir().join("Programs/Carbide/bin")
    }
    #[cfg(not(target_os = "windows"))]
    {
        home_dir().join(".local/bin")
    }
}

fn install_path() -> PathBuf {
    #[cfg(target_os = "windows")]
    {
        install_dir().join("carbide.exe")
    }
    #[cfg(not(target_os = "windows"))]
    {
        install_dir().join(INSTALL_NAME)
    }
}

fn current_exe_path() -> Result<PathBuf, String> {
    std::env::current_exe().map_err(|e| format!("failed to determine current executable path: {e}"))
}

pub fn install_cli() -> Result<(), String> {
    let exe = current_exe_path()?;
    let link = install_path();
    install_link(&exe, &link)?;

    eprintln!("installed: {} -> {}", link.display(), exe.display());
    eprintln!("you can now run `carbide` from any terminal.");

    Ok(())
}

pub fn uninstall_cli() -> Result<(), String> {
    let link = install_path();

    if link.symlink_metadata().is_err() {
        eprintln!("{} does not exist, nothing to remove.", link.display());
        return Ok(());
    }

    uninstall_link(&link)?;
    eprintln!("removed: {}", link.display());

    Ok(())
}

fn install_link(exe: &Path, link: &Path) -> Result<(), String> {
    refuse_foreign_file(link)?;
    if let Some(dir) = link.parent() {
        std::fs::create_dir_all(dir)
            .map_err(|e| format!("failed to create {}: {e}", dir.display()))?;
    }
    if link.symlink_metadata().is_ok() {
        remove_symlink(link)?;
    }
    create_symlink(exe, link)
}

fn uninstall_link(link: &Path) -> Result<(), String> {
    refuse_foreign_file(link)?;
    remove_symlink(link)
}

fn is_carbide_binary(path: &Path) -> bool {
    let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
        return false;
    };
    let name = name.strip_suffix(".exe").unwrap_or(name);
    matches!(name, "carbide" | "carbide-cli") || name.starts_with("carbide-cli-")
}

/// Windows installs a copy and not a link, so a file at the install path cannot be
/// told apart from another program there.
fn refuse_foreign_file(link: &Path) -> Result<(), String> {
    match std::fs::read_link(link) {
        Ok(target) if !is_carbide_binary(&target) => Err(format!(
            "{} points to {}, which Carbide did not install. Move it, then try again.",
            link.display(),
            target.display()
        )),
        Err(_) if cfg!(unix) && link.symlink_metadata().is_ok() => Err(format!(
            "{} is a file that Carbide did not install. Move it, then try again.",
            link.display()
        )),
        _ => Ok(()),
    }
}

#[cfg(unix)]
fn create_symlink(original: &Path, link: &Path) -> Result<(), String> {
    std::os::unix::fs::symlink(original, link).map_err(|e| {
        format!(
            "failed to create symlink {} -> {}: {e}",
            link.display(),
            original.display()
        )
    })
}

#[cfg(not(unix))]
fn create_symlink(original: &Path, link: &Path) -> Result<(), String> {
    std::fs::copy(original, link).map(|_| ()).map_err(|e| {
        format!(
            "failed to copy {} -> {}: {e}",
            original.display(),
            link.display()
        )
    })
}

fn remove_symlink(link: &Path) -> Result<(), String> {
    std::fs::remove_file(link).map_err(|e| format!("failed to remove {}: {e}", link.display()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn install_path_matches_platform_default() {
        #[cfg(target_os = "windows")]
        assert_eq!(
            install_path(),
            local_app_data_dir().join("Programs/Carbide/bin/carbide.exe")
        );

        #[cfg(not(target_os = "windows"))]
        assert_eq!(install_path(), home_dir().join(".local/bin/carbide"));
    }

    #[test]
    fn is_carbide_binary_matches() {
        assert!(is_carbide_binary(Path::new("/path/to/carbide-cli")));
        assert!(is_carbide_binary(Path::new("carbide")));
        assert!(is_carbide_binary(Path::new("carbide.exe")));
        assert!(!is_carbide_binary(Path::new("/usr/bin/python3")));
        assert!(!is_carbide_binary(Path::new("")));
    }

    #[test]
    fn current_exe_returns_path() {
        let result = current_exe_path();
        assert!(result.is_ok());
    }

    #[cfg(unix)]
    fn linked(dir: &Path, target: &str) -> PathBuf {
        let link = dir.join("carbide");
        std::os::unix::fs::symlink(target, &link).unwrap();
        link
    }

    #[cfg(unix)]
    #[test]
    fn install_and_uninstall_keep_a_file_that_carbide_did_not_make() {
        let dir = tempfile::tempdir().unwrap();
        let link = dir.path().join("carbide");
        std::fs::write(&link, "my own script").unwrap();

        let error = install_link(Path::new("/opt/carbide-cli"), &link).unwrap_err();
        assert!(error.contains(&link.display().to_string()), "{error}");
        assert!(uninstall_link(&link).is_err());

        assert_eq!(std::fs::read_to_string(&link).unwrap(), "my own script");
    }

    #[cfg(unix)]
    #[test]
    fn install_and_uninstall_keep_a_link_to_another_program() {
        for target in ["/usr/bin/python3", "/opt/carbide-lang/bin/carbide-lang"] {
            let dir = tempfile::tempdir().unwrap();
            let link = linked(dir.path(), target);

            assert!(install_link(Path::new("/opt/carbide-cli"), &link).is_err());
            assert!(uninstall_link(&link).is_err());

            assert_eq!(std::fs::read_link(&link).unwrap(), Path::new(target));
        }
    }

    #[cfg(unix)]
    #[test]
    fn install_replaces_a_dead_link_to_an_old_carbide() {
        for target in ["/gone/carbide-cli", "/gone/carbide-cli-x86_64-unknown-linux-gnu"] {
            let dir = tempfile::tempdir().unwrap();
            let link = linked(dir.path(), target);

            install_link(Path::new("/opt/carbide-cli"), &link).unwrap();
            assert_eq!(std::fs::read_link(&link).unwrap(), Path::new("/opt/carbide-cli"));

            uninstall_link(&link).unwrap();
            assert!(link.symlink_metadata().is_err());
        }
    }

    #[cfg(unix)]
    #[test]
    fn install_creates_the_folder_of_the_link() {
        let dir = tempfile::tempdir().unwrap();
        let link = dir.path().join("bin/carbide");

        install_link(Path::new("/opt/carbide-cli"), &link).unwrap();

        assert_eq!(std::fs::read_link(&link).unwrap(), Path::new("/opt/carbide-cli"));
    }
}
