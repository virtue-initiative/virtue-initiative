import XCTest

@testable import VirtueKit

// CLIENT-034: a blank "Custom server URL" box means the default server;
// otherwise its text is the server, without surrounding whitespace.
final class CustomServerTests: XCTestCase {
    func testReadsTheBox() {
        let cases: [(String, String?)] = [
            ("", nil),
            ("  \n ", nil),
            (" virtue.example.org ", "virtue.example.org"),
        ]
        for (input, server) in cases {
            XCTAssertEqual(CustomServer.server(fromInput: input), server, "input: \(input)")
        }
    }
}
