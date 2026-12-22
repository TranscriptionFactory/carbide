struct ModelFlag {
    program: &'static str,
    subcommand: Option<&'static str>,
    has_short_form: bool,
}

const MODEL_FLAGS: [ModelFlag; 4] = [
    ModelFlag { program: "claude", subcommand: None, has_short_form: false },
    ModelFlag { program: "codex", subcommand: Some("exec"), has_short_form: true },
    ModelFlag { program: "opencode", subcommand: Some("run"), has_short_form: true },
    ModelFlag { program: "pi", subcommand: None, has_short_form: false },
];

/// Adds `--model {model}` to the argument template of a CLI that selects its
/// model with that flag. The flag goes to the front, after the subcommand: the
/// Claude list ends with the empty value of `--tools`, and a CLI reads all
/// arguments after `--` as prompt text.
pub fn with_model_flag(
    provider_id: &str,
    command: &str,
    args: &[String],
    model: &str,
) -> Vec<String> {
    let mut args = args.to_vec();
    let Some(flag) = model_flag(provider_id, command) else {
        return args;
    };
    if model.trim().is_empty() || selects_model(flag, &args) {
        return args;
    }
    let position = options(&args)
        .position(|arg| Some(arg.as_str()) == flag.subcommand)
        .map_or(0, |index| index + 1);
    args.splice(
        position..position,
        ["--model".to_string(), "{model}".to_string()],
    );
    args
}

// A preset keeps its id when the user points its command at a wrapper script.
fn model_flag(provider_id: &str, command: &str) -> Option<&'static ModelFlag> {
    let program = program_name(command);
    let find = |name: &str| MODEL_FLAGS.iter().find(|flag| flag.program == name);
    find(&program).or_else(|| find(provider_id))
}

fn program_name(command: &str) -> String {
    let file_name = command
        .trim()
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or_default()
        .to_ascii_lowercase();
    file_name
        .strip_suffix(".exe")
        .or_else(|| file_name.strip_suffix(".cmd"))
        .unwrap_or(&file_name)
        .to_string()
}

fn options(args: &[String]) -> impl Iterator<Item = &String> {
    args.iter().take_while(|arg| *arg != "--")
}

fn selects_model(flag: &ModelFlag, args: &[String]) -> bool {
    args.iter().any(|arg| arg.contains("{model}"))
        || options(args).any(|arg| {
            arg == "--model"
                || arg.starts_with("--model=")
                || (flag.has_short_form && arg.starts_with("-m"))
        })
}
