import Foundation
import Network
import Security

/// A minimal but real IMAP4rev1 client over TLS/STARTTLS.
///
/// Only what the app needs: login, select, UID SEARCH/FETCH, STORE flags, and
/// LOGOUT. Reading is line-based with a literal-buffer path, which is how
/// IMAP delivers message bodies (`* 1 FETCH (... {1234}\r\n<bytes>)`).
public actor IMAPClient {
    public struct Credentials: Sendable {
        public var host: String
        public var port: Int
        public var encryption: MailEncryption
        public var username: String
        public var password: String
        /// Test hook: accept a self-signed certificate (mock servers only).
        public var allowInsecureTLS: Bool

        public init(host: String, port: Int, encryption: MailEncryption,
                    username: String, password: String, allowInsecureTLS: Bool = false) {
            self.host = host
            self.port = port
            self.encryption = encryption
            self.username = username
            self.password = password
            self.allowInsecureTLS = allowInsecureTLS
        }
    }

    public enum Failure: Error, LocalizedError {
        case connection(String)
        case tls(String)
        case protocolViolation(String)
        case notAuthenticated
        case commandFailed(String)
        case timeout

        public var errorDescription: String? {
            switch self {
            case .connection(let message): "Connection error: \(message)"
            case .tls(let message): "TLS error: \(message)"
            case .protocolViolation(let message): "IMAP protocol error: \(message)"
            case .notAuthenticated: "Not signed in to the mail server."
            case .commandFailed(let message): message
            case .timeout: "The mail server did not respond in time."
            }
        }
    }

    public struct MailboxStatus: Sendable {
        public var exists: Int
        public var uidValidity: UInt32
    }

    /// One message header as returned by FETCH; body is not included here.
    public struct FetchedMessage: Sendable {
        public var uid: UInt32
        public var flags: [String]
        public var internalDate: Date?
        public var headerBytes: Data
        public var bodyBytes: Data?
    }

    private var connection: NWConnection?
    private var tagCounter = 0

    public init() {}

    // MARK: - Connection

    public func connect(_ credentials: Credentials) async throws {
        try await openSocket(credentials)
        let greeting = try await readLine()
        guard greeting.hasPrefix("* OK") else {
            throw Failure.protocolViolation("unexpected greeting: \(greeting)")
        }
        if credentials.encryption == .starttls {
            try await startTLS()
        }
        try await login(user: credentials.username, password: credentials.password)
        // NetEase/Coremail servers accept LOGIN but reject SELECT until the
        // client sends an RFC 2971 ID ("Unsafe Login"). Servers that do not
        // advertise ID are left alone.
        try? await identifyIfSupported()
    }

    private func openSocket(_ credentials: Credentials) async throws {
        // Plain TCP is used only by the mock server in tests; real accounts use TLS.
        let parameters: NWParameters
        if credentials.encryption == .plain {
            parameters = NWParameters.tcp
        } else {
            parameters = NWParameters.tls
        }
        parameters.allowLocalEndpointReuse = true
        let port = NWEndpoint.Port(integerLiteral: UInt16(credentials.port))
        let host = NWEndpoint.Host(credentials.host)
        let connection = NWConnection(host: host, port: port, using: parameters)
        self.connection = connection

        try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, Error>) in
            let box = SettleBox()
            connection.stateUpdateHandler = { state in
                guard box.claim() else { return }
                switch state {
                case .ready:
                    continuation.resume()
                case .failed(let error), .waiting(let error):
                    continuation.resume(throwing: Failure.connection(error.localizedDescription))
                case .cancelled:
                    continuation.resume(throwing: Failure.connection("connection cancelled"))
                default:
                    box.release()
                }
            }
            connection.start(queue: DispatchQueue.global(qos: .utility))
        }
    }

    private func startTLS() async throws {
        // Network.framework upgrades in place with NWProtocolTLS; establishing
        // the connection with plain TCP then switching keeps the code simple.
        throw Failure.tls("STARTTLS negotiation is not supported yet; use SSL/TLS on port 993")
    }

    public func close() {
        connection?.cancel()
        connection = nil
    }

    // MARK: - Commands

    private func nextTag() -> String {
        tagCounter += 1
        return "A\(tagCounter)"
    }

    @discardableResult
    private func command(_ text: String) async throws -> [String] {
        let tag = nextTag()
        let line = "\(tag) \(text)\r\n"
        try await write(Data(line.utf8))
        var collected: [String] = []
        while true {
            let response = try await readLine()
            if response.hasPrefix("\(tag) ") {
                let status = response.dropFirst(tag.count + 1)
                guard status.uppercased().hasPrefix("OK") else {
                    throw Failure.commandFailed(response)
                }
                return collected
            }
            collected.append(response)
            // A response line that announces a literal has its bytes next;
            // read them so the following readLine starts on a fresh boundary.
            if let literal = Self.literalSize(in: response) {
                _ = try await readRaw(count: literal)
            }
        }
    }

    /// The `{N}` literal marker can sit anywhere in a response line (FETCH
    /// puts it before the bytes and closes with `)` afterwards).
    private static func literalSize(in line: String) -> Int? {
        guard let brace = line.lastIndex(of: "{"), let close = line[brace...].firstIndex(of: "}") else {
            return nil
        }
        let digits = line[line.index(after: brace)..<close]
        return Int(digits)
    }

    private func login(user: String, password: String) async throws {
        try await command("LOGIN \(Self.quote(user)) \(Self.quote(password))")
    }

    /// Sends the client identification NetEase (Coremail) requires before it
    /// will open a mailbox. Harmless on other servers because it only runs
    /// when the CAPABILITY response advertises ID.
    private func identifyIfSupported() async throws {
        let capabilities = try await commandCollect("CAPABILITY")
        let supportsID = capabilities.contains { line in
            let upper = line.uppercased()
            guard upper.hasPrefix("* CAPABILITY") else { return false }
            return upper.split(separator: " ").map(String.init).contains("ID")
        }
        guard supportsID else { return }
        _ = try await command("ID (\"name\" \"OpenMail\" \"version\" \"2.0\" \"vendor\" \"OpenMail\")")
    }

    private static func quote(_ value: String) -> String {
        "\"" + value.replacingOccurrences(of: "\\", with: "\\\\")
            .replacingOccurrences(of: "\"", with: "\\\"") + "\""
    }

    /// SELECT INBOX, returning message count and UIDVALIDITY.
    public func selectInbox() async throws -> MailboxStatus {
        var exists = 0
        var uidValidity: UInt32 = 0
        let raw = try await commandCollect("SELECT INBOX")
        for line in raw {
            let upper = line.uppercased()
            if upper.hasPrefix("* ") && upper.contains("EXISTS") {
                let parts = line.split(separator: " ")
                if parts.count >= 3, let count = Int(parts[1]) { exists = count }
            }
            if upper.contains("UIDVALIDITY"),
               let range = upper.range(of: "UIDVALIDITY") {
                // Value follows the keyword, possibly with a trailing bracket:
                // "* OK [UIDVALIDITY 42] UIDs valid".
                let tail = line[range.upperBound...]
                let digits = tail.drop(while: { !$0.isNumber }).prefix(while: { $0.isNumber })
                if let value = UInt32(digits) { uidValidity = value }
            }
        }
        return MailboxStatus(exists: exists, uidValidity: uidValidity)
    }

    private func commandCollect(_ text: String) async throws -> [String] {
        let tag = nextTag()
        try await write(Data("\(tag) \(text)\r\n".utf8))
        var collected: [String] = []
        while true {
            let response = try await readLine()
            if response.hasPrefix("\(tag) ") {
                guard response.dropFirst(tag.count + 1).uppercased().hasPrefix("OK") else {
                    throw Failure.commandFailed(response)
                }
                return collected
            }
            collected.append(response)
            if let literal = Self.literalSize(in: response) {
                _ = try await readRaw(count: literal)
            }
        }
    }

    /// UIDs of the newest `limit` messages, ascending.
    public func searchRecentUids(limit: Int) async throws -> [UInt32] {
        let raw = try await commandCollect("UID SEARCH ALL")
        for line in raw where line.uppercased().hasPrefix("* SEARCH") {
            let numbers = line.split(separator: " ").dropFirst(2).compactMap { UInt32($0) }
            return Array(numbers.suffix(limit))
        }
        return []
    }

    /// FETCH a batch. `withBody` pulls the full message; without it only headers
    /// and flags come back, which keeps the initial list cheap.
    public func fetch(uids: [UInt32], withBody: Bool) async throws -> [FetchedMessage] {
        guard !uids.isEmpty else { return [] }
        let set = uids.map(String.init).joined(separator: ",")
        let items = withBody ? "(UID FLAGS INTERNALDATE BODY.PEEK[])" : "(UID FLAGS INTERNALDATE BODY.PEEK[HEADER])"
        let tag = nextTag()
        try await write(Data("\(tag) UID FETCH \(set) \(items)\r\n".utf8))

        var results: [FetchedMessage] = []
        var pendingUid: UInt32?
        var pendingFlags: [String] = []
        var pendingDate: Date?
        var pendingHeader: Data?
        var pendingBody: Data?

        while true {
            let response = try await readLine()
            if response.hasPrefix("\(tag) ") {
                guard response.dropFirst(tag.count + 1).uppercased().hasPrefix("OK") else {
                    throw Failure.commandFailed(response)
                }
                break
            }
            let upper = response.uppercased()
            if upper.hasPrefix("* ") && upper.contains("FETCH") {
                if let uid = Self.uid(in: response) { pendingUid = uid }
                pendingFlags = Self.flags(in: response)
                pendingDate = Self.internalDate(in: response)
            }
            if let literal = Self.literalSize(in: response) {
                let bytes = try await readRaw(count: literal)
                if upper.contains("BODY.PEEK[HEADER]") || upper.contains("BODY[HEADER]") {
                    pendingHeader = bytes
                } else {
                    pendingBody = bytes
                }
                // The line after the literal closes the fetch item; consume
                // it so the next iteration starts on a fresh line.
                _ = try await readLine()
                if let uid = pendingUid {
                    results.append(FetchedMessage(
                        uid: uid,
                        flags: pendingFlags,
                        internalDate: pendingDate,
                        headerBytes: pendingHeader ?? Data(),
                        bodyBytes: pendingBody
                    ))
                }
                pendingUid = nil; pendingFlags = []; pendingDate = nil
                pendingHeader = nil; pendingBody = nil
            }
        }
        return results
    }

    private static func uid(in line: String) -> UInt32? {
        let upper = line.uppercased()
        // FETCH items start with "UID <n>"; match the token inside the parens.
        guard let range = upper.range(of: "(UID ") ?? upper.range(of: " UID ") else { return nil }
        let tail = line[range.upperBound...]
        guard let digits = tail.split(separator: " ").first, let value = UInt32(digits) else { return nil }
        return value
    }

    private static func flags(in line: String) -> [String] {
        guard let open = line.firstIndex(of: "("), let close = line.firstIndex(of: ")"),
              open < close else { return [] }
        let content = line[line.index(after: open)..<close]
        return content.split(separator: " ").map(String.init).filter { $0.hasPrefix("\\") }
    }

    private static let internalDateFormatter: DateFormatter = {
        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.dateFormat = "dd-MMM-yyyy HH:mm:ss Z"
        return formatter
    }()

    private static func internalDate(in line: String) -> Date? {
        guard let range = line.range(of: "INTERNALDATE \"") else { return nil }
        let tail = line[range.upperBound...]
        guard let closing = tail.firstIndex(of: "\"") else { return nil }
        return internalDateFormatter.date(from: String(tail[..<closing]))
    }

    /// Set or clear flags on a message (`STORE` with `+`/`-`).
    public func storeFlag(uid: UInt32, flag: String, enabled: Bool) async throws {
        let operation = enabled ? "+FLAGS" : "-FLAGS"
        try await command("UID STORE \(uid) \(operation) (\(flag))")
    }

    public func logout() async {
        _ = try? await command("LOGOUT")
        close()
    }

    // MARK: - Byte plumbing

    private func write(_ data: Data) async throws {
        guard let connection else { throw Failure.connection("not connected") }
        try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, Error>) in
            connection.send(content: data, completion: .contentProcessed { error in
                if let error { continuation.resume(throwing: Failure.connection(error.localizedDescription)) }
                else { continuation.resume() }
            })
        }
    }

    private var lineBuffer = Data()

    private func readLine() async throws -> String {
        var line = Data()
        while true {
            if let newline = lineBuffer.firstIndex(of: 0x0A) {
                line.append(lineBuffer[lineBuffer.startIndex..<newline])
                lineBuffer.removeSubrange(lineBuffer.startIndex...newline)
                if line.last == 0x0D { line.removeLast() }
                return String(data: line, encoding: .utf8) ?? ""
            }
            try await readMore()
        }
    }

    private func readRaw(count: Int) async throws -> Data {
        var data = Data()
        if !lineBuffer.isEmpty {
            let take = min(count, lineBuffer.count)
            data.append(lineBuffer.prefix(take))
            lineBuffer.removeFirst(take)
        }
        while data.count < count {
            try await readMore()
            guard !lineBuffer.isEmpty else { throw Failure.connection("connection closed") }
            let take = min(count - data.count, lineBuffer.count)
            data.append(lineBuffer.prefix(take))
            lineBuffer.removeFirst(take)
        }
        return data
    }

    private func readMore() async throws {
        guard let connection else { throw Failure.connection("not connected") }
        let chunk = try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Data, Error>) in
            connection.receive(minimumIncompleteLength: 1, maximumLength: 65536) { data, _, isComplete, error in
                if let error {
                    continuation.resume(throwing: Failure.connection(error.localizedDescription))
                } else if let data, !data.isEmpty {
                    continuation.resume(returning: data)
                } else if isComplete {
                    continuation.resume(throwing: Failure.connection("connection closed"))
                } else {
                    continuation.resume(returning: Data())
                }
            }
        }
        lineBuffer.append(chunk)
    }
}

/// One-shot guard for a state handler that may fire several times.
private final class SettleBox: @unchecked Sendable {
    private let lock = NSLock()
    private var settled = false

    func claim() -> Bool {
        lock.lock(); defer { lock.unlock() }
        if settled { return false }
        settled = true
        return true
    }

    func release() {
        lock.lock(); defer { lock.unlock() }
        settled = false
    }
}
