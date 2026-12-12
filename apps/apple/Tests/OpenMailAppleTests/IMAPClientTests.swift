import Foundation
import Network
import XCTest
@testable import OpenMailApple

final class IMAPClientTests: XCTestCase {
    /// Exercises the real client against Tools/mock-imap.mjs on localhost.
    /// Skips when the mock server is not running so CI stays green.
    func testConnectsAndFetchesFromMockServer() async throws {
        let reachable = await Self.portOpen(host: "127.0.0.1", port: 1993)
        try XCTSkipUnless(reachable, "mock IMAP not running on 127.0.0.1:1993")

        let client = IMAPClient()
        // The mock server uses a self-signed cert; the test trusts it by
        // accepting any server certificate for this localhost-only probe.
        try await client.connect(.init(
            host: "127.0.0.1", port: 1993, encryption: .plain,
            username: "tester", password: "test"
        ))
        let status = try await client.selectInbox()
        XCTAssertEqual(status.exists, 2)
        XCTAssertEqual(status.uidValidity, 42)

        let uids = try await client.searchRecentUids(limit: 10)
        XCTAssertEqual(uids, [1, 2])

        let headers = try await client.fetch(uids: [1], withBody: false)
        XCTAssertEqual(headers.count, 1)
        let parsed = MimeParser.parse(headers: headers[0].headerBytes, body: nil)
        XCTAssertEqual(parsed.subject, "Welcome to OpenMail")
        XCTAssertEqual(parsed.from?.address, "nicolas@example.com")

        let bodies = try await client.fetch(uids: [2], withBody: true)
        XCTAssertEqual(bodies.count, 1)
        let full = MimeParser.parse(headers: bodies[0].headerBytes, body: bodies[0].bodyBytes)
        XCTAssertEqual(full.text?.contains("pull request"), true)
        await client.logout()
    }

    /// The MIME layer must decode an RFC 2047 encoded subject (the second
    /// mock message has a base64-encoded Chinese subject).
    func testDecodesEncodedWordSubject() {
        let decoded = MimeParser.encodedWordDecode("=?UTF-8?B?5L2g55qE5LuT5bqT5pyJ5paw55qE5o+Q5Lqk?=")
        XCTAssertEqual(decoded, "你的仓库有新的提交")
    }

    func testParsesAddressList() {
        let addresses = MimeParser.parseAddressList("Nicolás López <nicolas@example.com>, plain@example.com")
        XCTAssertEqual(addresses.count, 2)
        XCTAssertEqual(addresses[0].address, "nicolas@example.com")
        XCTAssertEqual(addresses[0].name, "Nicolás López")
        XCTAssertEqual(addresses[1].address, "plain@example.com")
    }

    static func portOpen(host: String, port: Int) async -> Bool {
        let connection = NWConnection(host: NWEndpoint.Host(host),
                                      port: NWEndpoint.Port(integerLiteral: UInt16(port)),
                                      using: .tcp)
        defer { connection.cancel() }
        return await withCheckedContinuation { (continuation: CheckedContinuation<Bool, Never>) in
            let box = ResolveBox()
            connection.stateUpdateHandler = { state in
                guard box.claim() else { return }
                switch state {
                case .ready: continuation.resume(returning: true)
                case .failed, .waiting: continuation.resume(returning: false)
                default: box.release()
                }
            }
            connection.start(queue: .global())
        }
    }
}

private final class ResolveBox: @unchecked Sendable {
    private let lock = NSLock()
    private var resolved = false
    func claim() -> Bool { lock.lock(); defer { lock.unlock() }; if resolved { return false }; resolved = true; return true }
    func release() { lock.lock(); defer { lock.unlock() }; resolved = false }
}
