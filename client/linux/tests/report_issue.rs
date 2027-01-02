//! Runs the real `virtue report-issue` binary, signed out, with its answers piped
//! in. Every run answers No to "Send this report?", so nothing is sent.

use std::fs;
use std::io::Write;
use std::process::{Command, Stdio};

const WARNING: &str = "We won't be able to reply to you without your email address.";

fn report_issue(name: &str, args: &[&str], answers: &str) -> String {
    let root = std::env::temp_dir().join(format!("vri-{name}-{}", std::process::id()));
    let _ = fs::remove_dir_all(&root);
    fs::create_dir_all(&root).unwrap();
    let mut child = Command::new(env!("CARGO_BIN_EXE_virtue"))
        .arg("report-issue")
        .args(args)
        .env("XDG_STATE_HOME", root.join("state"))
        .env("XDG_CONFIG_HOME", root.join("config"))
        .env("XDG_DATA_HOME", root.join("data"))
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    child
        .stdin
        .take()
        .unwrap()
        .write_all(answers.as_bytes())
        .unwrap();
    let output = child.wait_with_output().unwrap();
    let _ = fs::remove_dir_all(&root);
    let out = String::from_utf8(output.stdout).unwrap();
    assert!(
        output.status.success(),
        "report-issue {args:?} failed: {out}"
    );
    assert!(out.contains("Report cancelled."), "{out}");
    out
}

// CLIENT-016: a blank email prompt warns, and "Add email?" (default Yes) asks again.
#[test]
fn blank_email_warns_and_can_be_added() {
    let out = report_issue("add", &[], "it broke\n\n\nsam@example.org\nn\n");
    assert!(out.contains(WARNING), "{out}");
    assert!(out.contains("Add email? [Y/n]"), "{out}");
    assert!(out.contains("Your contact email: sam@example.org"), "{out}");
}

// CLIENT-016: answering No goes on without an email.
#[test]
fn blank_email_can_be_sent_anyway() {
    let out = report_issue("anyway", &[], "it broke\n\nn\nn\n");
    assert!(out.contains(WARNING), "{out}");
    assert!(!out.contains("Your contact email"), "{out}");
}

// CLIENT-016: no warning with an email, or when `--message` skipped the form.
#[test]
fn no_warning_with_email_or_message_flag() {
    for (name, args, answers) in [
        ("typed", &[][..], "it broke\nsam@example.org\nn\n"),
        ("flag", &["--message", "it broke"][..], "\nn\n"),
    ] {
        let out = report_issue(name, args, answers);
        assert!(!out.contains(WARNING), "{name}: {out}");
    }
}
