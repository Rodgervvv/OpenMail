import Foundation
import Security

public protocol SecretStore {
    func set(_ value: String, for key: String) throws
    func get(_ key: String) throws -> String?
    func delete(_ key: String) throws
}

public final class KeychainStore: SecretStore, @unchecked Sendable {
    private let service: String
    private let lock = NSLock()
    private var cache: [String: String] = [:]

    public init(service: String = "com.rodgervvv.openmail.mobile") {
        self.service = service
    }

    public func set(_ value: String, for key: String) throws {
        lock.lock()
        defer { lock.unlock() }
        let data = Data(value.utf8)
        let query = baseQuery(key)
        let attributes: [String: Any] = [kSecValueData as String: data]
        let status = SecItemUpdate(query as CFDictionary, attributes as CFDictionary)
        if status == errSecItemNotFound {
            var add = query
            add[kSecValueData as String] = data
            add[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
            let addStatus = SecItemAdd(add as CFDictionary, nil)
            guard addStatus == errSecSuccess else {
                throw OpenMailError.keychain("Unable to save secret (\(addStatus))")
            }
        } else if status != errSecSuccess {
            throw OpenMailError.keychain("Unable to update secret (\(status))")
        }
        cache[key] = value
    }

    public func get(_ key: String) throws -> String? {
        lock.lock()
        defer { lock.unlock() }
        if let cached = cache[key] { return cached }
        var query = baseQuery(key)
        query[kSecReturnData as String] = true
        query[kSecMatchLimit as String] = kSecMatchLimitOne
        var result: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &result)
        if status == errSecItemNotFound { return nil }
        guard status == errSecSuccess, let data = result as? Data else {
            throw OpenMailError.keychain("Unable to read secret (\(status))")
        }
        let value = String(data: data, encoding: .utf8) ?? ""
        cache[key] = value
        return value
    }

    public func delete(_ key: String) throws {
        lock.lock()
        defer { lock.unlock() }
        let status = SecItemDelete(baseQuery(key) as CFDictionary)
        guard status == errSecSuccess || status == errSecItemNotFound else {
            throw OpenMailError.keychain("Unable to delete secret (\(status))")
        }
        cache.removeValue(forKey: key)
    }

    private func baseQuery(_ key: String) -> [String: Any] {
        [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: key
        ]
    }
}

public final class InMemorySecretStore: SecretStore, @unchecked Sendable {
    private var values: [String: String] = [:]
    private let lock = NSLock()

    public init() {}
    public func set(_ value: String, for key: String) throws { lock.lock(); defer { lock.unlock() }; values[key] = value }
    public func get(_ key: String) throws -> String? { lock.lock(); defer { lock.unlock() }; return values[key] }
    public func delete(_ key: String) throws { lock.lock(); defer { lock.unlock() }; values.removeValue(forKey: key) }
}

public enum SecretKeys {
    public static func mailPassword(_ accountId: String) -> String { "mail-password:\(accountId)" }
    public static let aiApiKey = "ai-api-key"
    public static let syncPassphrase = "sync-passphrase"
    public static let webDavPassword = "webdav-password"
}
