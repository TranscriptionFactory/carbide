// opencode has no flag that disables its tools and does not ask before using
// them. It merges this variable over the user's own config, where the last
// matching rule wins, so each tool is named: a user's `"bash": "allow"` can sit
// after `"*"`. Other CLIs ignore the variable.
const OPENCODE_PERMISSION: &str = r#"{"*":"deny","read":"deny","edit":"deny","glob":"deny","grep":"deny","list":"deny","bash":"deny","task":"deny","skill":"deny","lsp":"deny","webfetch":"deny","websearch":"deny","external_directory":"deny"}"#;

pub fn restrict_text_run(cmd: &mut std::process::Command) {
    cmd.env("OPENCODE_PERMISSION", OPENCODE_PERMISSION);
}
