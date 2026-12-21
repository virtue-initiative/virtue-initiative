import XCTest

@testable import VirtueKit

// CLIENT-004: what a sign-in shows of its link, and what it does with each
// answer to FinishLink.
final class DeviceLinkTests: XCTestCase {
    private let link: DeviceLink = {
        let json = """
            {"LinkStarted":{"link":{"device_code":"dlt_secret","user_code":"WDJB-MJHT",
            "link_url":"https://app.example.org/link?code=WDJB-MJHT",
            "signup_url":"https://app.example.org/signup",
            "enter_url":"https://app.example.org/link","expires_at_ms":1000000,
            "poll_interval_seconds":3}}}
            """
        guard case .linkStarted(let link) = CoreReply.decode(fromJson: json) else {
            fatalError("link did not decode")
        }
        return link
    }()

    private func error(_ code: String, _ message: String = "The core's message.") -> CoreReply {
        .error(code: code, message: message, details: nil)
    }

    private func decide(
        _ reply: CoreReply, now: Int64 = 0, failingSince: Int64? = nil, expires: Int64 = 1_000,
        cancelled: Bool = false
    )
        -> LinkPoll.Decision
    {
        LinkPoll.decide(
            reply, nowMs: now, expiresAtMs: expires, failingSinceMs: failingSince,
            cancelled: cancelled)
    }

    func testTheEnterAddressHasNoScheme() {
        XCTAssertEqual(
            link.enterInstruction,
            "Or enter this code at app.example.org/link on another device where you are signed in."
        )
    }

    func testAScreenReaderReadsTheCodeOneCharacterAtATime() {
        XCTAssertEqual(link.spokenCode, "W D J B dash M J H T")
    }

    // CORE-036: the device code is a secret, so no way of printing the link
    // shows it.
    func testNoDescriptionShowsTheDeviceCode() {
        XCTAssertFalse("\(link)".contains("dlt_secret"))
        XCTAssertFalse(String(reflecting: link).contains("dlt_secret"))
        XCTAssertFalse(String(describing: link).contains("dlt_secret"))
    }

    func testThePollIntervalIsNeverZero() {
        XCTAssertEqual(link.pollInterval, 3)
        let json = """
            {"LinkStarted":{"link":{"device_code":"d","user_code":"A","link_url":"https://a.b",
            "signup_url":"https://a.b","enter_url":"https://a.b","expires_at_ms":1,
            "poll_interval_seconds":0}}}
            """
        guard case .linkStarted(let fast) = CoreReply.decode(fromJson: json) else {
            return XCTFail("link_started")
        }
        XCTAssertEqual(fast.pollInterval, 1)
    }

    func testAPendingLinkKeepsWaiting() {
        XCTAssertEqual(decide(error("link_pending")), .keepWaiting)
    }

    func testApprovalSignsIn() {
        XCTAssertEqual(decide(.loggedIn(deviceId: "dev_1")), .signedIn)
    }

    // CORE-036: an unreachable server is tried again until the code runs out.
    func testAnUnreachableServerKeepsWaitingUntilTheLinkExpires() {
        XCTAssertEqual(decide(error("cannot_reach_server"), now: 999), .keepWaiting)
        XCTAssertEqual(
            decide(error("cannot_reach_server"), now: 1_000),
            .end(message: "The sign-in code expired. Start again."))
    }

    func testAnExpiredLinkEndsWithTheCoresMessage() {
        XCTAssertEqual(
            decide(error("link_expired", "Expired.")), .end(message: "Expired."))
    }

    // CORE-036: any other error is asked through for two minutes, then waits
    // for the user.
    func testAnyOtherErrorIsRetriedForTwoMinutes() {
        let down = error("internal_error", "Server error.")
        XCTAssertEqual(decide(down, expires: 1_000_000), .retry)
        XCTAssertEqual(decide(down, now: 120_004, failingSince: 5, expires: 1_000_000), .retry)
        XCTAssertEqual(
            decide(down, now: 120_005, failingSince: 5, expires: 1_000_000),
            .pause(message: "Server error."))
        XCTAssertEqual(
            decide(.ack, now: 120_005, failingSince: 5, expires: 1_000_000),
            .pause(message: CoreReply.failedMessage))
    }

    func testAnyOtherErrorEndsOnceTheLinkHasExpired() {
        XCTAssertEqual(
            decide(error("internal_error"), now: 1_000), .end(message: LinkPoll.expiredMessage))
    }

    // CLIENT-004: Cancel ends quietly, but a sign-in that went through while
    // the answer was in flight still counts.
    func testCancelEndsWithNoMessageUnlessTheDeviceSignedIn() {
        XCTAssertEqual(decide(error("link_pending"), cancelled: true), .end(message: nil))
        XCTAssertEqual(decide(error("link_expired"), cancelled: true), .end(message: nil))
        XCTAssertEqual(decide(.loggedIn(deviceId: "dev_1"), cancelled: true), .signedIn)
    }
}
