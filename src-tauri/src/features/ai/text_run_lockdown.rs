// opencode has no flag that disables its tools and does not ask before using
// them. It merges this variable over the user's own config, where the last
// matching rule wins, so each tool is named: a user's `"bash": "allow"` can sit
// after `"*"`. Other CLIs ignore the variable.
const OPENCODE_PERMISSION: &str = r#"{"*":"deny","read":"deny","edit":"deny","glob":"deny","grep":"deny","list":"deny","bash":"deny","task":"deny","skill":"deny","lsp":"deny","webfetch":"deny","websearch":"deny","external_directory":"deny"}"#;

// A vault can hold its own opencode config, whose rules can allow a tool that
// is not named above. This variable makes opencode skip it.
const TEXT_RUN_ENV: [(&str, &str); 2] = [
    ("OPENCODE_PERMISSION", OPENCODE_PERMISSION),
    ("OPENCODE_DISABLE_PROJECT_CONFIG", "1"),
];

// npm installs pi as `pi.cmd` on Windows.
const PI_PROGRAMS: [&str; 3] = ["pi", "pi.exe", "pi.cmd"];
const PI_TOOL_SELECTION_FLAGS: [&str; 4] = ["--no-tools", "-nt", "--tools", "-t"];

pub fn text_run_env() -> Vec<(String, String)> {
    TEXT_RUN_ENV
        .iter()
        .map(|(key, value)| (key.to_string(), value.to_string()))
        .collect()
}

pub fn restrict_text_run_env(cmd: &mut std::process::Command) {
    cmd.envs(TEXT_RUN_ENV);
}

// pi reads everything after `--` as prompt text, so a flag counts only before
// it and the added flag goes first.
pub fn restrict_text_run_args(program: &str, args: &[String]) -> Vec<String> {
    let selects_tools = args
        .iter()
        .take_while(|arg| *arg != "--")
        .any(|arg| PI_TOOL_SELECTION_FLAGS.contains(&arg.as_str()));
    if !is_pi(program) || selects_tools {
        return args.to_vec();
    }
    std::iter::once("--no-tools".to_string())
        .chain(args.iter().cloned())
        .collect()
}

fn is_pi(program: &str) -> bool {
    let file_name = program.trim().rsplit(['/', '\\']).next().unwrap_or_default();
    PI_PROGRAMS
        .iter()
        .any(|name| file_name.eq_ignore_ascii_case(name))
}
