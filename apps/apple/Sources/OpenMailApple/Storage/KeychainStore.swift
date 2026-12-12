import Foundation
import Security

/// Secrets live in the login keychain, never on disk.
///
/// Reads are cached for the life of the process: a mail client touches the
/// keychain on every sync, and querying it each time both costs a syscall and
/// — for an ad-hoc signed build — can surface an authorisation prompt. One
/// live value per key per launch is all the app needs.
public enum KeychainStore {
    private static let service = "com.rodgervvv.openmail.native"
    private static let secretCache = SecretCache()

    public enum Failure: Error, CustomStringConvertible {
        case unavailable(OSStatus)
        public var description: String {
            switch self {
            case .unavailable(let status): "keychain error \(status)"
            }
        }
    }

    public static func save(_ secret: String, account: String) throws {
        let data = Data(secret.utf8)
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account
        ]
        SecItemDelete(query as CFDictionary)
        var attributes = query
        attributes[kSecValueData as String] = data
        attributes[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlock
        let status = SecItemAdd(attributes as CFDictionary, nil)
        guard status == errSecSuccess else { throw Failure.unavailable(status) }
        secretCache.set(secret, for: account)
    }

    public static func read(account: String) -> String? {
        if let cached = secretCache.get(account) { return cached }

        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
            kSecReturnData as String: true,
            kSecMatchLimit as String: kSecMatchLimitOne
        ]
        var item: CFTypeRef?
        guard SecItemCopyMatching(query as CFDictionary, &item) == errSecSuccess,
              let data = item as? Data,
              let value = String(data: data, encoding: .utf8) else { return nil }
        secretCache.set(value, for: account)
        return value
    }

    /// Cheap presence check that never prompts once the value is cached.
    public static func has(account: String) -> Bool {
        read(account: account)?.isEmpty == false
    }

    public static func delete(account: String) {
        secretCache.remove(account)
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account
        ]
        SecItemDelete(query as CFDictionary)
    }

    public static func passwordAccountKey(for accountId: UUID) -> String {
        "account-password.\(accountId.uuidString)"
    }
    public static let aiAPIKeyAccount = "ai-api-key"
}

/// Thread-safe in-process store for decrypted secrets.
private final class SecretCache: @unchecked Sendable {
    private let lock = NSLock()
    private var values: [String: String] = [:]

    func get(_ key: String) -> String? {
        lock.lock(); defer { lock.unlock() }
        return values[key]
    }

    func set(_ value: String, for key: String) {
        lock.lock(); defer { lock.unlock() }
        values[key] = value
    }

    func remove(_ key: String) {
        lock.lock(); defer { lock.unlock() }
        values.removeValue(forKey: key)
    }
}
