import XCTest

@testable import VirtueKit

// CLIENT-005: iOS sign-out clears the previous account's Safari capture state
// (last page, capture status, a pending Capture Next Safari Page request, the
// saved frame) and keeps the facts about the device.
final class AccountStateResetTests: XCTestCase {
    private var defaults: UserDefaults!
    private var suiteName: String!
    private var frameFile: URL!

    override func setUp() {
        super.setUp()
        suiteName = "AccountStateResetTests-\(UUID().uuidString)"
        defaults = UserDefaults(suiteName: suiteName)
        frameFile = FileManager.default.temporaryDirectory
            .appendingPathComponent("latest-frame-\(UUID().uuidString).png")
    }

    override func tearDown() {
        defaults.removePersistentDomain(forName: suiteName)
        try? FileManager.default.removeItem(at: frameFile)
        super.tearDown()
    }

    func testClearsAccountStateAndKeepsDeviceFacts() throws {
        defaults.set("https://example.com/page", forKey: "last_url")
        defaults.set(1_700_000_000.0, forKey: "force_capture_requested_at")
        defaults.set(true, forKey: "all_sites_granted")
        defaults.set(false, forKey: "monitoring_enabled")
        try Data([1, 2, 3]).write(to: frameFile)

        AccountStateReset.clear(
            keys: ["last_url", "force_capture_requested_at"],
            from: defaults,
            frameFile: frameFile
        )

        XCTAssertNil(defaults.object(forKey: "last_url"))
        XCTAssertNil(defaults.object(forKey: "force_capture_requested_at"))
        XCTAssertFalse(FileManager.default.fileExists(atPath: frameFile.path))
        XCTAssertEqual(defaults.object(forKey: "all_sites_granted") as? Bool, true)
        XCTAssertEqual(defaults.object(forKey: "monitoring_enabled") as? Bool, false)
    }

    func testMissingFrameIsNotAnError() {
        AccountStateReset.clear(keys: ["last_url"], from: defaults, frameFile: frameFile)
        AccountStateReset.clear(keys: ["last_url"], from: defaults, frameFile: nil)
        XCTAssertNil(defaults.object(forKey: "last_url"))
    }
}
