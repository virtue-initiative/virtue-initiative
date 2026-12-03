//! CLIENT-019: recognition frees the memory it uses.
//!
//! macOS only. It reads the process's physical footprint, so this file holds
//! one test, which has the process to itself.
#![cfg(target_os = "macos")]

use virtue_text_detection::ScreenshotOCR;

/// Recognitions run before measuring, while Vision loads its models and caches.
const WARM_UP: usize = 5;
const MEASURED: usize = 30;
/// Leaking each recognition's temporary objects grows the process by several
/// megabytes a time, well over this across `MEASURED` runs.
const ALLOWED_GROWTH_MB: u64 = 60;

fn footprint_mb() -> u64 {
    // SAFETY: `info` is a plain C struct of integers, valid when zeroed, and
    // `proc_pid_rusage` fills the version named by the flavor.
    unsafe {
        let mut info: libc::rusage_info_v2 = std::mem::zeroed();
        let rc =
            libc::proc_pid_rusage(libc::getpid(), libc::RUSAGE_INFO_V2, (&raw mut info).cast());
        assert_eq!(rc, 0, "proc_pid_rusage failed");
        info.ri_phys_footprint / (1024 * 1024)
    }
}

// CLIENT-019: many recognitions on one long-lived thread, as the daemon runs
// them, leave the process about the size it was.
#[test]
fn repeated_recognition_does_not_grow_the_process() {
    let image = include_bytes!("fixtures/text-screen.png");
    let ocr = ScreenshotOCR::new(Default::default()).expect("OCR engine");
    let recognize = || {
        let result = ocr.detect(image).expect("recognition");
        assert!(!result.regions.is_empty(), "no text found in the fixture");
    };

    (0..WARM_UP).for_each(|_| recognize());
    let before = footprint_mb();
    (0..MEASURED).for_each(|_| recognize());
    let after = footprint_mb();

    let growth = after.saturating_sub(before);
    println!("footprint: {before} MB, then {after} MB after {MEASURED} more");
    assert!(
        growth <= ALLOWED_GROWTH_MB,
        "process grew {growth} MB over {MEASURED} recognitions"
    );
}
