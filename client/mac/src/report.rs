//! What macOS adds to Report an Issue (CORE-030).

use std::path::PathBuf;
use std::process::Command;

use virtue_core::ReportHooks;

use crate::config::ClientPaths;

pub struct MacReport {
    logs_dir: PathBuf,
}

impl MacReport {
    pub fn new(paths: &ClientPaths) -> Self {
        Self {
            logs_dir: paths.logs_dir.clone(),
        }
    }
}

impl ReportHooks for MacReport {
    fn platform_details(&self) -> String {
        mac_platform_details()
    }

    /// The last two days of the daemon's own rotated log files.
    fn recent_logs(&self) -> Option<Vec<u8>> {
        virtue_core::logging::recent_logs(&self.logs_dir)
    }
}

/// Best-effort "ProductName ProductVersion (Build BuildVersion)" string via
/// `sw_vers`, e.g. `"macOS 14.5 (Build 23F79)"`. Falls back to a fixed
/// placeholder on any error.
fn mac_platform_details() -> String {
    let product_name = sw_vers("-productName");
    let product_version = sw_vers("-productVersion");
    let build_version = sw_vers("-buildVersion");

    let mut parts = Vec::new();
    if let Some(product_name) = product_name {
        parts.push(product_name);
    }

    let version_part = match (product_version, build_version) {
        (Some(version), Some(build)) => Some(format!("{version} (Build {build})")),
        (Some(version), None) => Some(version),
        (None, Some(build)) => Some(format!("Build {build}")),
        (None, None) => None,
    };
    if let Some(version_part) = version_part {
        parts.push(version_part);
    }

    if parts.is_empty() {
        "macOS (unknown version)".to_string()
    } else {
        parts.join(" ")
    }
}

fn sw_vers(flag: &str) -> Option<String> {
    Command::new("sw_vers")
        .arg(flag)
        .output()
        .ok()
        .filter(|output| output.status.success())
        .and_then(|output| String::from_utf8(output.stdout).ok())
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
}
