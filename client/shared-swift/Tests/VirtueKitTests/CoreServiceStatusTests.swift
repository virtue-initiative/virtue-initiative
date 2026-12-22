import XCTest

@testable import VirtueKit

// CORE-010, CLIENT-033: the announcement decodes from status, is absent when
// the core sends none, and an unknown level reads as info.
final class CoreServiceStatusTests: XCTestCase {
    private func decode(_ extra: String, headline: String = "waiting") -> CoreServiceStatus? {
        CoreServiceStatus.decode(
            fromJson: "{\"is_authenticated\":true,\"is_running\":true,"
                + "\"pending_request_count\":0,\"headline\":\"\(headline)\"\(extra)}"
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

    // CLIENT-040: the reminder shows only while signed in with an email the
    // core says is unconfirmed, and links to the web app's Settings page.
    func testRemindsToConfirmAnUnconfirmedEmail() {
        let extra = ",\"account_email\":\"ada@example.org\""
        XCTAssertNil(decode(extra)?.emailReminder)
        XCTAssertNil(decode(extra + ",\"email_unconfirmed\":false")?.emailReminder)
        XCTAssertNil(decode(",\"email_unconfirmed\":true")?.emailReminder)
        let reminder = decode(extra + ",\"email_unconfirmed\":true")?.emailReminder
        XCTAssertEqual(
            reminder?.message, "Confirm your email. Open the link we sent to ada@example.org.")
        XCTAssertEqual(reminder?.url, "https://app.virtueinitiative.org/settings")
        let selfHosted =
            extra + ",\"email_unconfirmed\":true,\"web_app_url\":\"https://app.example.org\""
        XCTAssertEqual(decode(selfHosted)?.emailReminder?.url, "https://app.example.org/settings")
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

    // CORE-010, CLIENT-006: every headline the core picks decodes, and a
    // status without one does not.
    func testDecodesTheHeadline() {
        let cases: [(String, CoreHeadline)] = [
            ("signed_out", .signedOut), ("paused", .paused),
            ("needs_attention", .needsAttention), ("active", .active), ("waiting", .waiting),
        ]
        for (raw, headline) in cases {
            XCTAssertEqual(decode("", headline: raw)?.headline, headline, raw)
        }
        XCTAssertNil(
            CoreServiceStatus.decode(
                fromJson:
                    "{\"is_authenticated\":true,\"is_running\":true,\"pending_request_count\":0}"
            ))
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
