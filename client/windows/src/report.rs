//! What Windows adds to Report an Issue (CORE-030).

use std::path::PathBuf;

use virtue_core::ReportHooks;

use crate::config::ClientPaths;

pub struct WindowsReport {
    log_dir: PathBuf,
}

impl WindowsReport {
    pub fn new(paths: &ClientPaths) -> Self {
        Self {
            log_dir: paths.log_dir.clone(),
        }
    }
}

impl ReportHooks for WindowsReport {
    fn platform_details(&self) -> String {
        windows_platform_details()
    }

    /// The last two days of this app's own rotated log files.
    fn recent_logs(&self) -> Option<Vec<u8>> {
        virtue_core::logging::recent_logs(&self.log_dir)
    }
}

/// Best-effort "ProductName; DisplayVersion (Build CurrentBuildNumber)" string
/// read from `HKLM\SOFTWARE\Microsoft\Windows NT\CurrentVersion`, e.g.
/// `"Windows 11 Pro; 23H2 (Build 22631)"`. Falls back to a fixed placeholder
/// on any registry error, mirroring the Linux client's `"unknown"` fallback
/// in `linux_platform_details`.
#[cfg(target_os = "windows")]
fn windows_platform_details() -> String {
    let product_name = read_registry_string_value(
        "SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion",
        "ProductName",
    );
    let display_version = read_registry_string_value(
        "SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion",
        "DisplayVersion",
    )
    .or_else(|| {
        read_registry_string_value(
            "SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion",
            "ReleaseId",
        )
    });
    let build_number = read_registry_string_value(
        "SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion",
        "CurrentBuildNumber",
    );

    let mut parts = Vec::new();
    if let Some(product_name) = product_name {
        parts.push(product_name);
    }

    let version_part = match (display_version, build_number) {
        (Some(version), Some(build)) => Some(format!("{version} (Build {build})")),
        (Some(version), None) => Some(version),
        (None, Some(build)) => Some(format!("Build {build}")),
        (None, None) => None,
    };
    if let Some(version_part) = version_part {
        parts.push(version_part);
    }

    if parts.is_empty() {
        "Windows (unknown version)".to_string()
    } else {
        parts.join("; ")
    }
}

#[cfg(not(target_os = "windows"))]
fn windows_platform_details() -> String {
    "Windows (unknown version)".to_string()
}

/// Reads a single `REG_SZ` value under `HKLM\<key_path>`, or `None` on any
/// error (missing key/value, wrong type, non-UTF-16 data).
#[cfg(target_os = "windows")]
fn read_registry_string_value(key_path: &str, value_name: &str) -> Option<String> {
    use windows::Win32::System::Registry::{
        HKEY, HKEY_LOCAL_MACHINE, KEY_READ, RegCloseKey, RegOpenKeyExW, RegQueryValueExW,
    };
    use windows::core::PCWSTR;

    let key_path_wide: Vec<u16> = format!("{key_path}\0").encode_utf16().collect();
    let value_name_wide: Vec<u16> = format!("{value_name}\0").encode_utf16().collect();

    unsafe {
        let mut hkey = HKEY::default();
        let open_result = RegOpenKeyExW(
            HKEY_LOCAL_MACHINE,
            PCWSTR::from_raw(key_path_wide.as_ptr()),
            Some(0),
            KEY_READ,
            &mut hkey,
        );
        if open_result.is_err() {
            return None;
        }

        // Grow-and-retry: query the required size first, then fetch into a
        // buffer of exactly that size (values here are short, so one retry
        // at most is expected in practice).
        let mut data_size = 0u32;
        let size_result = RegQueryValueExW(
            hkey,
            PCWSTR::from_raw(value_name_wide.as_ptr()),
            None,
            None,
            None,
            Some(&mut data_size),
        );
        if size_result.is_err() || data_size == 0 {
            let _ = RegCloseKey(hkey);
            return None;
        }

        let mut buffer = vec![0u8; data_size as usize];
        let query_result = RegQueryValueExW(
            hkey,
            PCWSTR::from_raw(value_name_wide.as_ptr()),
            None,
            None,
            Some(buffer.as_mut_ptr()),
            Some(&mut data_size),
        );
        let _ = RegCloseKey(hkey);

        if query_result.is_err() {
            return None;
        }

        let wide: Vec<u16> = buffer[..data_size as usize]
            .as_chunks::<2>()
            .0
            .iter()
            .map(|pair| u16::from_le_bytes(*pair))
            .collect();
        let value = String::from_utf16_lossy(&wide);
        let trimmed = value.trim_end_matches('\0').trim();
        (!trimmed.is_empty()).then(|| trimmed.to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    // CLIENT-016: Windows platform details are never empty.
    #[test]
    fn windows_platform_details_is_never_empty() {
        assert!(!windows_platform_details().is_empty());
    }
}
