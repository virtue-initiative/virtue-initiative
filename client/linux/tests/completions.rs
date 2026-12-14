//! Runs the real `virtue completions` command, with no daemon or config.

use std::process::Command;

// CLIENT-036: scripts for bash, zsh and fish complete every `virtue` command.
#[test]
fn completions_scripts_cover_every_command() {
    for shell in ["bash", "zsh", "fish"] {
        let output = Command::new(env!("CARGO_BIN_EXE_virtue"))
            .arg("completions")
            .arg(shell)
            .output()
            .unwrap();
        assert!(output.status.success(), "virtue completions {shell} failed");
        let script = String::from_utf8(output.stdout).unwrap();
        for command in ["login", "logout", "daemon", "status", "report-issue"] {
            assert!(
                script.contains(command),
                "{shell} completion is missing {command:?}:\n{script}"
            );
        }
    }
}
