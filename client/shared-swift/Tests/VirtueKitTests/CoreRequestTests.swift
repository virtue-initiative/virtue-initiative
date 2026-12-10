import XCTest

@testable import VirtueKit

// CORE-031: the requests the apps build and the replies they read match the
// shared examples in client/core/vectors/requests.json.
final class CoreRequestTests: XCTestCase {
    private static let vectors: [String: Any] = {
        let url = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent()  // VirtueKitTests
            .deletingLastPathComponent()  // Tests
            .deletingLastPathComponent()  // shared-swift
            .deletingLastPathComponent()  // client
            .appendingPathComponent("core/vectors/requests.json")
        let data = try! Data(contentsOf: url)
        return try! JSONSerialization.jsonObject(with: data) as! [String: Any]
    }()

    private func example(_ group: String, _ name: String) -> NSObject {
        let examples = Self.vectors[group] as! [String: Any]
        return examples[name] as! NSObject
    }

    private func parsed(_ json: String) -> NSObject {
        try! JSONSerialization.jsonObject(with: Data(json.utf8), options: .fragmentsAllowed)
            as! NSObject
    }

    private func replyJson(_ name: String) -> String {
        let data = try! JSONSerialization.data(
            withJSONObject: example("replies", name), options: .fragmentsAllowed)
        return String(decoding: data, as: UTF8.self)
    }

    func testBuildsTheExampleRequests() {
        XCTAssertEqual(parsed(CoreRequest.status), example("requests", "status"))
        XCTAssertEqual(parsed(CoreRequest.logout), example("requests", "logout"))
        XCTAssertEqual(parsed(CoreRequest.noteUserStart), example("requests", "note_user_start"))
        XCTAssertEqual(parsed(CoreRequest.forceCapture), example("requests", "force_capture"))
        XCTAssertEqual(
            parsed(
                CoreRequest.login(
                    email: "ada@example.org", password: "correct horse",
                    deviceName: "Ada's laptop", server: "virtue.example.org")),
            example("requests", "login"))
        XCTAssertEqual(
            parsed(
                CoreRequest.login(
                    email: "ada@example.org", password: "correct horse",
                    deviceName: "Ada's laptop", server: nil)),
            example("requests", "login_default_server"))
        XCTAssertEqual(
            parsed(CoreRequest.noteUserStop(source: "tray_stop_monitoring")),
            example("requests", "note_user_stop"))
        XCTAssertEqual(
            parsed(
                CoreRequest.reportIssue(
                    message: "Monitoring stopped after an update.",
                    contactEmail: "ada@example.org", includeLogs: true)),
            example("requests", "report_issue"))
        XCTAssertEqual(
            parsed(
                CoreRequest.reportIssue(
                    message: "Monitoring stopped after an update.", contactEmail: "  ",
                    includeLogs: false)),
            example("requests", "report_issue_anonymous"))
    }

    func testReadsTheExampleReplies() {
        guard case .loggedIn(let deviceId) = CoreReply.decode(fromJson: replyJson("logged_in"))
        else { return XCTFail("logged_in") }
        XCTAssertEqual(deviceId, "dev_0123")

        guard case .ack = CoreReply.decode(fromJson: replyJson("ack")) else {
            return XCTFail("ack")
        }

        guard case .status(let status) = CoreReply.decode(fromJson: replyJson("status")) else {
            return XCTFail("status")
        }
        XCTAssertTrue(status.isAuthenticated)
        XCTAssertTrue(status.isRunning)
        XCTAssertEqual(status.accountEmail, "ada@example.org")
        XCTAssertEqual(status.deviceId, "dev_0123")
        XCTAssertEqual(status.deviceName, "Ada's laptop")
        XCTAssertEqual(status.partnerCount, 2)
        XCTAssertEqual(status.pendingHashCount, 1)
        XCTAssertEqual(status.pendingBatchCount, 3)
        XCTAssertEqual(status.pendingRequestCount, 4)
        XCTAssertEqual(status.lastLoopAtMs, 1_765_000_000_000)
        XCTAssertEqual(status.lastScreenshotAttemptAtMs, 1_765_000_001_000)
        XCTAssertEqual(status.lastScreenshotAtMs, 1_765_000_002_000)
        XCTAssertEqual(status.lastSkipReason, .lockedOrScreensaver)
        XCTAssertEqual(status.lastBatchAtMs, 1_765_000_003_000)
        XCTAssertEqual(status.recentErrors?.first?.context, "batch upload")
        XCTAssertEqual(status.apiBaseUrl, "https://api.example.org")
        XCTAssertEqual(status.webAppUrl, "https://app.example.org")
        XCTAssertEqual(status.rememberedServer, "virtue.example.org")
        XCTAssertEqual(status.hashBaseUrl, "https://hash.example.org")
        XCTAssertEqual(status.captureIntervalSeconds, 300)
        XCTAssertEqual(status.batchWindowSeconds, 3600)
        XCTAssertEqual(status.announcement?.level, .urgent)
        XCTAssertEqual(status.protocolVersion, 2)

        guard
            case .captured(let outcome, let message) = CoreReply.decode(
                fromJson: replyJson("captured"))
        else { return XCTFail("captured") }
        XCTAssertEqual(outcome, "not_captured")
        XCTAssertEqual(message, "No screenshot was taken because the screen was locked.")

        guard case .error(let code, let text) = CoreReply.decode(fromJson: replyJson("error"))
        else { return XCTFail("error") }
        XCTAssertEqual(code, "failed")
        XCTAssertEqual(text, "Sign in failed. Server error.")

        guard
            case .error(let notRunning, _) = CoreReply.decode(
                fromJson: replyJson("error_not_running"))
        else { return XCTFail("error_not_running") }
        XCTAssertEqual(notRunning, "not_running")
    }

    // CORE-030: no reply, or one the app does not know, reads as an error.
    func testAnythingElseReadsAsAnError() {
        for json in [nil, "", "not json", "\"LoginResult\"", "{\"Mystery\":{}}"] {
            guard case .error = CoreReply.decode(fromJson: json) else {
                return XCTFail("\(json ?? "nil")")
            }
        }
    }
}
