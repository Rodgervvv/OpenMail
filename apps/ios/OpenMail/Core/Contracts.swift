import Foundation

public enum AppLanguage: String, CaseIterable, Sendable {
    case english = "en"
    case chinese = "zh-CN"

    public var title: String { self == .chinese ? "中文" : "English" }
}

public struct ProviderCatalog: Sendable {
    public let groups: [ProviderGroup]
    public let presets: [MailProvider]

    public init() throws {
        guard let data = Data(base64Encoded: MobileContracts.providersJSONBase64) else {
            throw OpenMailError.invalidInput("Invalid generated provider contract")
        }
        let payload = try JSONDecoder().decode(Payload.self, from: data)
        self.groups = payload.groups
        self.presets = payload.presets
    }

    public func preset(_ id: String) -> MailProvider? {
        presets.first { $0.id == id }
    }

    public func detect(email: String) -> MailProvider? {
        guard let at = email.lastIndex(of: "@") else { return nil }
        let domain = email[email.index(after: at)...].lowercased()
        return presets.first { $0.domains.contains(domain) }
    }

    private struct Payload: Decodable {
        let groups: [ProviderGroup]
        let presets: [MailProvider]
    }
}

public struct MessageCatalog: Sendable {
    private let english: [String: String]
    private let chinese: [String: String]

    public init() throws {
        guard let data = Data(base64Encoded: MobileContracts.messagesJSONBase64) else {
            throw OpenMailError.invalidInput("Invalid generated message contract")
        }
        let raw = try JSONSerialization.jsonObject(with: data) as? [String: Any] ?? [:]
        var en: [String: String] = [:]
        var zh: [String: String] = [:]
        for (key, value) in raw {
            if let text = value as? String {
                en[key] = text
                zh[key] = text
            } else if let pair = value as? [String: Any] {
                en[key] = (pair["en"] as? String) ?? (pair["en"] as? [String: Any])?["one"] as? String ?? key
                zh[key] = (pair["zh-CN"] as? String) ?? (pair["zh-CN"] as? [String: Any])?["one"] as? String ?? en[key] ?? key
            }
        }
        self.english = en
        self.chinese = zh
    }

    public func text(_ key: String, language: AppLanguage, fallback: String? = nil) -> String {
        let value = language == .chinese ? chinese[key] : english[key]
        return value ?? fallback ?? key
    }
}

public struct SyncVector: Codable, Sendable {
    public let name: String
    public let passphrase: String?
    public let envelope: String
    public let plaintext: String?
    public let expect: String?
}

public struct SyncVectorFile: Codable, Sendable {
    public let version: Int
    public let kdf: Kdf
    public let cipher: String
    public let vectors: [SyncVector]

    public struct Kdf: Codable, Sendable {
        public let algorithm: String
        public let n: Int
        public let r: Int
        public let p: Int
        public let keyLength: Int
    }
}

public enum MobileContractData {
    public static func syncVectors() throws -> SyncVectorFile {
        guard let data = Data(base64Encoded: MobileContracts.syncVectorsJSONBase64) else {
            throw OpenMailError.invalidInput("Invalid generated sync vectors")
        }
        return try JSONDecoder().decode(SyncVectorFile.self, from: data)
    }
}
