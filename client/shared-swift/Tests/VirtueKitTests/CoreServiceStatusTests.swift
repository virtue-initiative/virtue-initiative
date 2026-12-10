import XCTest

@testable import VirtueKit

// CORE-010, CLIENT-033: the announcement decodes from status, is absent when
// the core sends none, and an unknown level reads as info.
final class CoreServiceStatusTests: XCTestCase {
    private func decode(_ extra: String) -> CoreServiceStatus? {
        CoreServiceStatus.decode(
            fromJson:
                "{\"is_authenticated\":true,\"is_running\":true,\"pending_request_count\":0\(extra)}"
        )
    }

    func testDecodesTheAnnouncement() {
        XCTAssertNil(decode("")?.announcement)
        XCTAssertNil(decode(",\"announcement\":null")?.announcement)
        XCTAssertEqual(
            decode(
                ",\"announcement\":{\"message\":\"Update\",\"url\":\"https://x.org\",\"level\":\"urgent\"}"
            )?.announcement,
            CoreAnnouncement(message: "Update", url: "https://x.org", level: .urgent)
        )
        XCTAssertEqual(
            decode(",\"announcement\":{\"message\":\"Hi\",\"url\":null,\"level\":\"sparkly\"}")?
                .announcement?.level,
            .info
        )
    }

    // CORE-010, CLIENT-034: the server to offer at sign-in decodes from status
    // and is absent when the core sends none.
    func testDecodesTheRememberedServer() {
        XCTAssertNil(decode("")?.rememberedServer)
        XCTAssertNil(decode(",\"remembered_server\":null")?.rememberedServer)
        XCTAssertEqual(
            decode(",\"remembered_server\":\"virtue.example.org\"")?.rememberedServer,
            "virtue.example.org")
    }

    // CORE-010, CLIENT-006: capture_failing decodes from status and is absent
    // from an older core.
    func testDecodesCaptureFailing() {
        XCTAssertNil(decode("")?.captureFailing)
        XCTAssertEqual(decode(",\"capture_failing\":true")?.captureFailing, true)
        XCTAssertEqual(decode(",\"capture_failing\":false")?.captureFailing, false)
    }

    // CORE-010, CORE-033: the pause and when it began decode from status, and
    // an older core that sends neither reads as not paused.
    func testDecodesThePause() {
        XCTAssertNil(decode("")?.monitoringStopped)
        XCTAssertNil(decode("")?.monitoringStoppedAtMs)
        let paused = decode(
            ",\"monitoring_stopped\":true,\"monitoring_stopped_at_ms\":1700000000000")
        XCTAssertEqual(paused?.monitoringStopped, true)
        XCTAssertEqual(paused?.monitoringStoppedAtMs, 1_700_000_000_000)
    }
}
