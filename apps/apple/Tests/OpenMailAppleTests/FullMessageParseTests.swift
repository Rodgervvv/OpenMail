import XCTest
@testable import OpenMailApple

final class FullMessageParseTests: XCTestCase {
    /// A full-message literal (headers + body in one buffer) must split at the
    /// blank line, leaving the body — not headers — as the snippet source.
    func testFullMessageSplitsHeadersFromBody() {
        let full = "From: a@b.com\r\nSubject: Hi\r\nContent-Type: text/plain; charset=utf-8\r\n\r\nHello there, this is the body.\r\n"
        let parsed = MimeParser.parse(headers: Data(), body: Data(full.utf8))
        XCTAssertEqual(parsed.subject, "Hi")
        XCTAssertEqual(parsed.from?.address, "a@b.com")
        XCTAssertEqual(parsed.text?.trimmingCharacters(in: .whitespacesAndNewlines), "Hello there, this is the body.")
    }

    func testHeaderSeparatorVariants() {
        XCTAssertNotNil(MimeParser.headerSeparator(in: Data("A: 1\r\n\r\nbody".utf8)))
        XCTAssertNotNil(MimeParser.headerSeparator(in: Data("A: 1\n\nbody".utf8)))
        XCTAssertNil(MimeParser.headerSeparator(in: Data("A: 1\r\nbody".utf8)))
    }
}
