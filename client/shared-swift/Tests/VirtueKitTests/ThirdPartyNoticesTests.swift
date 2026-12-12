import XCTest

@testable import VirtueKit

// CLIENT-038: the app shows the notices file the build bundles into it.
final class ThirdPartyNoticesTests: XCTestCase {
    private func bundle(with file: String?) throws -> Bundle {
        let dir = FileManager.default.temporaryDirectory
            .appendingPathComponent(UUID().uuidString)
            .appendingPathExtension("bundle")
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        if let file {
            try file.write(
                to: dir.appendingPathComponent("THIRD_PARTY_NOTICES.txt"), atomically: true,
                encoding: .utf8)
        }
        return try XCTUnwrap(Bundle(path: dir.path))
    }

    func testLoadsTheBundledFileInFull() throws {
        let text = "Third party notices\n\nRust crates (1)\n- serde 1.0\n"
        XCTAssertEqual(ThirdPartyNotices.load(bundle: try bundle(with: text)), text)
    }

    func testReturnsNilWhenTheFileIsMissingOrEmpty() throws {
        XCTAssertNil(ThirdPartyNotices.load(bundle: try bundle(with: nil)))
        XCTAssertNil(ThirdPartyNotices.load(bundle: try bundle(with: "")))
    }
}
