import Foundation
import Network

public final class MailStream: @unchecked Sendable {
    private enum Backend {
        case network(NWConnection)
        case stream(URLSessionStreamTask, URLSession)
    }

    private let host: String
    private let port: Int
    private let encryption: MailEncryption
    private let allowInsecureTLS: Bool
    private let queue = DispatchQueue(label: "openmail.mail-stream")
    private var backend: Backend?
    private var buffer = Data()

    public init(host: String, port: Int, encryption: MailEncryption, allowInsecureTLS: Bool = false) {
        self.host = host
        self.port = port
        self.encryption = encryption
        self.allowInsecureTLS = allowInsecureTLS
    }

    public func connect() async throws {
        guard encryption == .ssl || encryption == .starttls else {
            throw OpenMailError.invalidInput("Unencrypted mail connections are not supported.")
        }
        switch encryption {
        case .ssl:
            let tls = NWProtocolTLS.Options()
            if allowInsecureTLS {
                sec_protocol_options_set_verify_block(tls.securityProtocolOptions, { _, _, complete in complete(true) }, queue)
            }
            let parameters = NWParameters(tls: tls, tcp: NWProtocolTCP.Options())
            parameters.allowLocalEndpointReuse = true
            let connection = NWConnection(host: NWEndpoint.Host(host), port: NWEndpoint.Port(rawValue: UInt16(port))!, using: parameters)
            backend = .network(connection)
            try await waitUntilReady(connection)
        case .starttls:
            let delegate = InsecureSessionDelegate(allowInsecureTLS: allowInsecureTLS)
            let configuration = URLSessionConfiguration.ephemeral
            configuration.timeoutIntervalForRequest = 30
            let session = URLSession(configuration: configuration, delegate: delegate, delegateQueue: nil)
            let task = session.streamTask(withHostName: host, port: port)
            task.resume()
            backend = .stream(task, session)
        case .plain, .none:
            throw OpenMailError.invalidInput("Unencrypted mail connections are not supported.")
        }
    }

    private func waitUntilReady(_ connection: NWConnection) async throws {
        try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, Error>) in
            let box = SettleBox()
            connection.stateUpdateHandler = { state in
                guard box.claim() else { return }
                switch state {
                case .ready:
                    continuation.resume()
                case .failed(let error), .waiting(let error):
                    continuation.resume(throwing: OpenMailError.connection(error.localizedDescription))
                case .cancelled:
                    continuation.resume(throwing: OpenMailError.connection("connection cancelled"))
                default:
                    box.release()
                }
            }
            connection.start(queue: queue)
        }
    }

    public func upgradeToTLS() async throws {
        guard case .stream(let task, _) = backend else { return }
        guard buffer.isEmpty else { throw OpenMailError.protocolError("unexpected bytes before TLS upgrade") }
        task.startSecureConnection()
        // URLSessionStreamTask queues the upgrade before the next write/read.
        try await Task.sleep(nanoseconds: 50_000_000)
    }

    public func write(_ data: Data) async throws {
        guard let backend else { throw OpenMailError.connection("not connected") }
        switch backend {
        case .network(let connection):
            try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, Error>) in
                connection.send(content: data, completion: .contentProcessed { error in
                    if let error { continuation.resume(throwing: OpenMailError.connection(error.localizedDescription)) }
                    else { continuation.resume() }
                })
            }
        case .stream(let task, _):
            try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, Error>) in
                task.write(data, timeout: 30) { error in
                    if let error { continuation.resume(throwing: OpenMailError.connection(error.localizedDescription)) }
                    else { continuation.resume() }
                }
            }
        }
    }

    public func readLine() async throws -> String {
        while true {
            if let newline = buffer.firstIndex(of: 0x0A) {
                var line = buffer.subdata(in: buffer.startIndex..<newline)
                buffer.removeSubrange(buffer.startIndex...newline)
                if line.last == 0x0D { line.removeLast() }
                return String(data: line, encoding: .utf8) ?? String(data: line, encoding: .isoLatin1) ?? ""
            }
            try await fill()
        }
    }

    public func readExact(_ count: Int) async throws -> Data {
        guard count >= 0 else { throw OpenMailError.protocolError("negative literal size") }
        while buffer.count < count { try await fill() }
        let result = buffer.prefix(count)
        buffer.removeFirst(count)
        return Data(result)
    }

    private func fill() async throws {
        guard let backend else { throw OpenMailError.connection("not connected") }
        switch backend {
        case .network(let connection):
            let chunk: Data = try await withCheckedThrowingContinuation { continuation in
                connection.receive(minimumIncompleteLength: 1, maximumLength: 65536) { data, _, complete, error in
                    if let error { continuation.resume(throwing: OpenMailError.connection(error.localizedDescription)) }
                    else if let data, !data.isEmpty { continuation.resume(returning: data) }
                    else if complete { continuation.resume(throwing: OpenMailError.connection("connection closed")) }
                    else { continuation.resume(returning: Data()) }
                }
            }
            if chunk.isEmpty { try await Task.sleep(nanoseconds: 10_000_000) } else { buffer.append(chunk) }
        case .stream(let task, _):
            let chunk: Data = try await withCheckedThrowingContinuation { continuation in
                task.readData(ofMinLength: 1, maxLength: 65536, timeout: 30) { data, eof, error in
                    if let error { continuation.resume(throwing: OpenMailError.connection(error.localizedDescription)) }
                    else if let data, !data.isEmpty { continuation.resume(returning: data) }
                    else if eof { continuation.resume(throwing: OpenMailError.connection("connection closed")) }
                    else { continuation.resume(returning: Data()) }
                }
            }
            if chunk.isEmpty { try await Task.sleep(nanoseconds: 10_000_000) } else { buffer.append(chunk) }
        }
    }

    public func close() {
        if case .network(let connection) = backend { connection.cancel() }
        if case .stream(let task, let session) = backend { task.cancel(); session.invalidateAndCancel() }
        backend = nil
        buffer.removeAll()
    }
}

private final class SettleBox: @unchecked Sendable {
    private let lock = NSLock()
    private var settled = false
    func claim() -> Bool { lock.lock(); defer { lock.unlock() }; if settled { return false }; settled = true; return true }
    func release() { lock.lock(); defer { lock.unlock() }; settled = false }
}

private final class InsecureSessionDelegate: NSObject, URLSessionDelegate {
    private let allowInsecureTLS: Bool
    init(allowInsecureTLS: Bool) { self.allowInsecureTLS = allowInsecureTLS }

    func urlSession(_ session: URLSession, didReceive challenge: URLAuthenticationChallenge, completionHandler: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void) {
        if allowInsecureTLS, let trust = challenge.protectionSpace.serverTrust {
            completionHandler(.useCredential, URLCredential(trust: trust))
        } else {
            completionHandler(.performDefaultHandling, nil)
        }
    }
}
