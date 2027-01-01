import Foundation
import CryptoKit

public struct RemoteDeviceFile: Hashable, Sendable {
    public let deviceId: String
    public let etag: String
    public init(deviceId: String, etag: String = "") { self.deviceId = deviceId; self.etag = etag }
}

public protocol SyncTransport {
    func test() async throws
    func list() async throws -> [RemoteDeviceFile]
    func download(deviceId: String) async throws -> Data
    func upload(deviceId: String, data: Data) async throws
}

public final class WebDavTransport: SyncTransport, @unchecked Sendable {
    private let config: WebDavConfig
    private let password: String
    private let session: URLSession
    private let trustDelegate: AllowingSelfSignedDelegate?
    private let devicesURL: URL
    private let directoryURL: URL

    public init(config: WebDavConfig, password: String, allowSelfSigned: Bool = false) throws {
        guard var base = URL(string: config.url.trimmingCharacters(in: .whitespacesAndNewlines)), let scheme = base.scheme?.lowercased(), scheme == "http" || scheme == "https" else {
            throw OpenMailError.invalidInput("WebDAV URL must start with http:// or https://")
        }
        let segments = config.directory.split(separator: "/").map(String.init).filter { !$0.isEmpty }
        for segment in (segments.isEmpty ? ["OpenMail"] : segments) { base.appendPathComponent(segment) }
        self.directoryURL = base
        self.devicesURL = base.appendingPathComponent("devices", isDirectory: true)
        self.config = config
        self.password = password
        if allowSelfSigned {
            let delegate = AllowingSelfSignedDelegate()
            self.trustDelegate = delegate
            self.session = URLSession(configuration: .ephemeral, delegate: delegate, delegateQueue: nil)
        } else {
            self.trustDelegate = nil
            self.session = URLSession(configuration: .ephemeral)
        }
    }

    public func test() async throws {
        try await ensureDirectories()
        _ = try await list()
    }

    public func list() async throws -> [RemoteDeviceFile] {
        try await ensureDirectories()
        var request = makeRequest(url: devicesURL, method: "PROPFIND")
        request.setValue("1", forHTTPHeaderField: "Depth")
        request.setValue("application/xml; charset=utf-8", forHTTPHeaderField: "Content-Type")
        request.httpBody = Data("<?xml version=\"1.0\" encoding=\"utf-8\"?><d:propfind xmlns:d=\"DAV:\"><d:prop><d:getetag/></d:prop></d:propfind>".utf8)
        let (data, response) = try await session.data(for: request)
        guard let http = response as? HTTPURLResponse, (200..<300).contains(http.statusCode) else {
            throw OpenMailError.connection("WebDAV listing failed")
        }
        let xml = String(data: data, encoding: .utf8) ?? ""
        let hrefPattern = "(?is)<(?:[^:>]+:)?href[^>]*>(.*?)</(?:[^:>]+:)?href>"
        let etagPattern = "(?is)<(?:[^:>]+:)?getetag[^>]*>(.*?)</(?:[^:>]+:)?getetag>"
        let hrefs = matches(hrefPattern, xml)
        let etags = matches(etagPattern, xml)
        var files: [RemoteDeviceFile] = []
        for (index, href) in hrefs.enumerated() {
            let decoded = href.removingPercentEncoding ?? href
            guard decoded.hasSuffix(".omsync") else { continue }
            let name = decoded.split(separator: "/").last.map(String.init) ?? decoded
            let id = String(name.dropLast(".omsync".count))
            files.append(RemoteDeviceFile(deviceId: id, etag: index < etags.count ? etags[index].trimmingCharacters(in: CharacterSet(charactersIn: "\" \r\n")) : ""))
        }
        return files
    }

    public func download(deviceId: String) async throws -> Data {
        let (data, response) = try await session.data(for: makeRequest(url: devicesURL.appendingPathComponent("\(deviceId).omsync"), method: "GET"))
        guard let http = response as? HTTPURLResponse, (200..<300).contains(http.statusCode) else { throw OpenMailError.connection("WebDAV download failed") }
        guard data.count <= SyncCodec.maxSnapshotBytes else { throw OpenMailError.syncFormat }
        return data
    }

    public func upload(deviceId: String, data: Data) async throws {
        var request = makeRequest(url: devicesURL.appendingPathComponent("\(deviceId).omsync"), method: "PUT")
        request.setValue("application/octet-stream", forHTTPHeaderField: "Content-Type")
        request.httpBody = data
        let (_, response) = try await session.data(for: request)
        guard let http = response as? HTTPURLResponse, (200..<300).contains(http.statusCode) else { throw OpenMailError.connection("WebDAV upload failed") }
    }

    private func ensureDirectories() async throws {
        for url in [directoryURL, devicesURL] {
            var request = makeRequest(url: url, method: "MKCOL")
            let (_, response) = try await session.data(for: request)
            if let http = response as? HTTPURLResponse, !(200..<300).contains(http.statusCode), http.statusCode != 405, http.statusCode != 301, http.statusCode != 409 {
                throw OpenMailError.connection("WebDAV MKCOL failed (\(http.statusCode))")
            }
            request.httpMethod = "PROPFIND"
        }
    }

    private func makeRequest(url: URL, method: String) -> URLRequest {
        var request = URLRequest(url: url)
        request.httpMethod = method
        request.timeoutInterval = 30
        if !config.username.isEmpty {
            let auth = Data("\(config.username):\(password)".utf8).base64EncodedString()
            request.setValue("Basic \(auth)", forHTTPHeaderField: "Authorization")
        }
        return request
    }

    private func matches(_ pattern: String, _ text: String) -> [String] {
        guard let regex = try? NSRegularExpression(pattern: pattern), !text.isEmpty else { return [] }
        return regex.matches(in: text, range: NSRange(text.startIndex..., in: text)).compactMap { match in
            guard let range = Range(match.range(at: 1), in: text) else { return nil }
            return String(text[range]).trimmingCharacters(in: .whitespacesAndNewlines)
        }
    }
}

private final class AllowingSelfSignedDelegate: NSObject, URLSessionDelegate, @unchecked Sendable {
    func urlSession(
        _ session: URLSession,
        didReceive challenge: URLAuthenticationChallenge,
        completionHandler: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void
    ) {
        guard challenge.protectionSpace.authenticationMethod == NSURLAuthenticationMethodServerTrust,
              let trust = challenge.protectionSpace.serverTrust else {
            completionHandler(.performDefaultHandling, nil)
            return
        }
        completionHandler(.useCredential, URLCredential(trust: trust))
    }
}

public struct DeviceSyncResult: Sendable {
    public let deviceCount: Int
    public let pulledRecords: Int
    public let pushedRecords: Int
    public let pushedHash: String?
    public let mergedRecords: [String: SyncRecord]
    public init(deviceCount: Int = 0, pulledRecords: Int = 0, pushedRecords: Int = 0, pushedHash: String? = nil, mergedRecords: [String: SyncRecord] = [:]) {
        self.deviceCount = deviceCount; self.pulledRecords = pulledRecords; self.pushedRecords = pushedRecords; self.pushedHash = pushedHash; self.mergedRecords = mergedRecords
    }
}

public enum DeviceSyncEngine {
    public static func run(transport: SyncTransport, device: SyncDevice, localRecords: [String: SyncRecord], passphrase: String?, lastPushedHash: String? = nil) async throws -> DeviceSyncResult {
        let files = try await transport.list()
        var remote: [(origin: String, snapshot: SyncSnapshot)] = []
        for file in files where file.deviceId != device.id {
            let bytes = try await transport.download(deviceId: file.deviceId)
            let json: String
            do { json = try SyncCodec.decrypt(bytes, passphrase: passphrase) }
            catch {
                let encrypted = bytes.count > 8 && Array(bytes.prefix(7)) == Array("OMSYNC1".utf8) && (bytes[7] & 1) != 0
                if encrypted { throw error }
                continue
            }
            guard let data = json.data(using: .utf8), let snapshot = try? JSONDecoder().decode(SyncSnapshot.self, from: data), snapshot.formatVersion == 1 else { continue }
            remote.append((file.deviceId, snapshot))
        }
        let merged = SyncCodec.merge([(device.id, SyncSnapshot(device: device, records: localRecords))] + remote)
        let hashData = try JSONSerialization.data(withJSONObject: merged.mapValues { $0.value?.anyValue ?? NSNull() }, options: [.sortedKeys])
        let hash = SHA256.hash(data: hashData).map { String(format: "%02x", $0) }.joined()
        var pushed: String? = nil
        if hash != lastPushedHash {
            let snapshot = SyncSnapshot(device: device, records: merged)
            let data = try JSONEncoder().encode(snapshot)
            let json = String(data: data, encoding: .utf8) ?? "{}"
            try await transport.upload(deviceId: device.id, data: try SyncCodec.encrypt(json: json, passphrase: passphrase))
            pushed = hash
        }
        return DeviceSyncResult(deviceCount: files.filter { $0.deviceId != device.id }.count + 1, pulledRecords: remote.reduce(0) { $0 + $1.snapshot.records.count }, pushedRecords: merged.count, pushedHash: pushed, mergedRecords: merged)
    }
}
