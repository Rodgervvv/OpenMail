import Foundation
import Network

/// SMTP sender over implicit TLS (port 465). The app composes and sends from
/// the same account it reads, so only AUTH PLAIN and the standard envelope are
/// needed.
public actor SMTPSender {
    public struct Config: Sendable {
        public var host: String
        public var port: Int
        public var encryption: MailEncryption
        public var username: String
        public var password: String
        public var from: String
        public init(host: String, port: Int, encryption: MailEncryption,
                    username: String, password: String, from: String) {
            self.host = host
            self.port = port
            self.encryption = encryption
            self.username = username
            self.password = password
            self.from = from
        }
    }

    public struct Outgoing: Sendable {
        public var to: [String]
        public var cc: [String]
        public var subject: String
        public var body: String
        public var isHTML: Bool
        public var inReplyTo: String?
        public init(to: [String], cc: [String], subject: String, body: String,
                    isHTML: Bool = false, inReplyTo: String? = nil) {
            self.to = to
            self.cc = cc
            self.subject = subject
            self.body = body
            self.isHTML = isHTML
            self.inReplyTo = inReplyTo
        }
    }

    private var connection: NWConnection?
    private var buffer = Data()

    public init() {}

    /// Signs in to the outgoing server without sending anything. The
    /// add-account form uses it so a wrong SMTP host or password is caught
    /// before the account is saved.
    public func verify(_ config: Config) async throws {
        try await connect(config)
        defer { connection?.cancel(); connection = nil }
        _ = try await expect([220])
        try await command("EHLO openmail.local", expect: [250])
        let payload = Data("\0".utf8)
            + Data("\(config.username)\0\(config.password)".utf8)
        try await command("AUTH PLAIN \(payload.base64EncodedString())", expect: [235])
        try await command("QUIT", expect: [221])
    }

    public func send(_ outgoing: Outgoing, config: Config) async throws {
        try await connect(config)
        defer { connection?.cancel(); connection = nil }
        _ = try await expect([220])
        try await command("EHLO openmail.local", expect: [250])
        // AUTH PLAIN base64("\0user\0pass")
        let payload = Data("\0".utf8)
            + Data("\(config.username)\0\(config.password)".utf8)
        try await command("AUTH PLAIN \(payload.base64EncodedString())", expect: [235])
        try await command("MAIL FROM:<\(sanitizeAddress(config.from))>", expect: [250])
        for address in outgoing.to + outgoing.cc {
            try await command("RCPT TO:<\(sanitizeAddress(address))>", expect: [250, 251])
        }
        try await command("DATA", expect: [354])
        let message = buildMessage(outgoing, from: config.from)
        try await write(Data(message.utf8))
        _ = try await expect([250])
        try await command("QUIT", expect: [221])
    }

    private func sanitizeAddress(_ value: String) -> String {
        if let open = value.lastIndex(of: "<"), let close = value.lastIndex(of: ">"), open < close {
            return String(value[value.index(after: open)..<close])
        }
        return value.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    private func buildMessage(_ outgoing: Outgoing, from: String) -> String {
        var headers: [String] = []
        headers.append("From: \(from)")
        headers.append("To: \(outgoing.to.joined(separator: ", "))")
        if !outgoing.cc.isEmpty { headers.append("Cc: \(outgoing.cc.joined(separator: ", "))") }
        headers.append("Subject: \(MimeEncoder.encodedHeader(outgoing.subject))")
        headers.append("Date: \(MimeEncoder.rfc1123Date())")
        headers.append("MIME-Version: 1.0")
        if let reply = outgoing.inReplyTo { headers.append("In-Reply-To: <\(reply)>") }
        headers.append("Content-Type: \(outgoing.isHTML ? "text/html" : "text/plain"); charset=utf-8")
        headers.append("Content-Transfer-Encoding: 8bit")
        let body = outgoing.body
            .replacingOccurrences(of: "\r\n", with: "\n")
            .replacingOccurrences(of: "\n", with: "\r\n")
        return headers.joined(separator: "\r\n") + "\r\n\r\n" + body + "\r\n.\r\n"
    }

    // MARK: - Transport

    private func connect(_ config: Config) async throws {
        // Implicit TLS is the norm (465); plain TCP exists for local bridges
        // and servers on a trusted network. STARTTLS is not implemented yet,
        // so say that instead of failing the handshake.
        if config.encryption == .starttls {
            throw IMAPClient.Failure.tls("STARTTLS is not supported yet; use SSL/TLS (465) or no encryption.")
        }
        let parameters = config.encryption == .plain ? NWParameters.tcp : NWParameters.tls
        let port = NWEndpoint.Port(integerLiteral: UInt16(config.port))
        let connection = NWConnection(host: NWEndpoint.Host(config.host), port: port, using: parameters)
        self.connection = connection
        try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, Error>) in
            let box = SettleBox()
            connection.stateUpdateHandler = { state in
                guard box.claim() else { return }
                switch state {
                case .ready: continuation.resume()
                case .failed(let error), .waiting(let error):
                    continuation.resume(throwing: IMAPClient.Failure.connection(error.localizedDescription))
                case .cancelled:
                    continuation.resume(throwing: IMAPClient.Failure.connection("connection cancelled"))
                default: box.release()
                }
            }
            connection.start(queue: DispatchQueue.global(qos: .utility))
        }
    }

    private func write(_ data: Data) async throws {
        guard let connection else { throw IMAPClient.Failure.connection("not connected") }
        try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, Error>) in
            connection.send(content: data, completion: .contentProcessed { error in
                if let error { continuation.resume(throwing: IMAPClient.Failure.connection(error.localizedDescription)) }
                else { continuation.resume() }
            })
        }
    }

    private func command(_ text: String, expect codes: [Int]) async throws {
        try await write(Data((text + "\r\n").utf8))
        _ = try await expect(codes)
    }

    private func expect(_ codes: [Int]) async throws -> String {
        while true {
            let line = try await readLine()
            if line.count >= 3, let code = Int(line.prefix(3)), codes.contains(code), line.dropFirst(3).first == " " {
                return line
            }
            if line.count >= 3, Int(line.prefix(3)) != nil, line.dropFirst(3).first == "-" {
                continue // multiline reply continues
            }
        }
    }

    private func readLine() async throws -> String {
        var line = Data()
        while true {
            if let newline = buffer.firstIndex(of: 0x0A) {
                line.append(buffer[buffer.startIndex..<newline])
                buffer.removeSubrange(buffer.startIndex...newline)
                if line.last == 0x0D { line.removeLast() }
                return String(data: line, encoding: .utf8) ?? ""
            }
            guard let connection else { throw IMAPClient.Failure.connection("not connected") }
            let chunk = try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Data, Error>) in
                connection.receive(minimumIncompleteLength: 1, maximumLength: 65536) { data, _, isComplete, error in
                    if let error { continuation.resume(throwing: IMAPClient.Failure.connection(error.localizedDescription)) }
                    else if let data, !data.isEmpty { continuation.resume(returning: data) }
                    else if isComplete { continuation.resume(throwing: IMAPClient.Failure.connection("connection closed")) }
                    else { continuation.resume(returning: Data()) }
                }
            }
            buffer.append(chunk)
        }
    }
}

public enum MimeEncoder {
    public static func encodedHeader(_ value: String) -> String {
        // Non-ASCII subjects use RFC 2047 base64 so every client renders them.
        guard value.unicodeScalars.contains(where: { $0.value > 127 }) else { return value }
        let data = Data(value.utf8)
        return "=?UTF-8?B?\(data.base64EncodedString())?="
    }

    public static func rfc1123Date(_ date: Date = Date()) -> String {
        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.dateFormat = "EEE, d MMM yyyy HH:mm:ss Z"
        formatter.timeZone = TimeZone(secondsFromGMT: 0)
        return formatter.string(from: date)
    }
}

private final class SettleBox: @unchecked Sendable {
    private let lock = NSLock()
    private var settled = false
    func claim() -> Bool { lock.lock(); defer { lock.unlock() }; if settled { return false }; settled = true; return true }
    func release() { lock.lock(); defer { lock.unlock() }; settled = false }
}
