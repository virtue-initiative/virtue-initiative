//! Checks a built `.deb`, so it is ignored by a plain `cargo test`. CI runs it
//! from `client/` after building the package:
//!
//! ```sh
//! VIRTUE_DEB=target-docker/debian/<file>.deb cargo test -p virtue-linux --test deb_package -- --ignored
//! ```

use std::process::Command;

/// `VIRTUE_DEB`, read relative to `client/` when it isn't absolute.
fn deb_path() -> String {
    let deb = std::env::var("VIRTUE_DEB").expect("set VIRTUE_DEB to the path of a built .deb");
    let client = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("..");
    client.join(deb).to_string_lossy().into_owned()
}

fn dpkg_deb(args: &[&str]) -> String {
    let output = Command::new("dpkg-deb").args(args).output().unwrap();
    assert!(
        output.status.success(),
        "dpkg-deb {args:?} failed: {output:?}"
    );
    String::from_utf8(output.stdout).unwrap()
}

fn read_file_in_deb(deb: &str, path: &str) -> String {
    let script = "dpkg-deb --fsys-tarfile \"$1\" | tar -xO \"$2\"";
    let output = Command::new("sh")
        .args(["-c", script, "sh", deb, path])
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "{path} is not in {deb}: {}",
        String::from_utf8_lossy(&output.stderr)
    );
    String::from_utf8(output.stdout).unwrap()
}

// CLIENT-038: the package installs the Linux notices at
// /usr/share/doc/<package>/THIRD_PARTY_NOTICES.txt, with THIRD_PARTY_NOTICES.md,
// every linked Rust crate with its license text and source link, and the
// copyright files of the bundled Tesseract libraries and language data.
#[test]
#[ignore = "needs a built .deb in VIRTUE_DEB"]
fn deb_installs_third_party_notices() {
    let deb = deb_path();
    let package = dpkg_deb(&["--field", &deb, "Package"]).trim().to_string();
    let notices = read_file_in_deb(
        &deb,
        &format!("./usr/share/doc/{package}/THIRD_PARTY_NOTICES.txt"),
    );

    for expected in [
        // THIRD_PARTY_NOTICES.md
        "GantMan/nsfw_model",
        // Rust crates, with their source and license text
        "- tract-core ",
        "- option-ext 0.2.0: https://crates.io/crates/option-ext/0.2.0",
        "Mozilla Public License Version 2.0",
        "Permission is hereby granted, free of charge",
        // Bundled Debian packages' copyright files
        "Libraries bundled in the Linux package",
        "tesseract-ocr-eng ",
        "Apache License",
    ] {
        assert!(
            notices.contains(expected),
            "THIRD_PARTY_NOTICES.txt is missing {expected:?}"
        );
    }
    // Only normal dependencies: no build-only or dev-only crates.
    for unexpected in ["- cc ", "- bindgen ", "- proptest "] {
        assert!(
            !notices.contains(unexpected),
            "THIRD_PARTY_NOTICES.txt lists {unexpected:?}, which the app doesn't ship"
        );
    }
}
