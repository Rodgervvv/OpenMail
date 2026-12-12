import Foundation
import CryptoKit
import CommonCrypto
import Security

/// Reads credentials that the Electron build encrypted with `safeStorage`.
///
/// Electron on macOS uses Chromium's `v10` scheme: an AES-128-CBC blob whose
/// key is PBKDF2-HMAC-SHA1 over the Keychain "Safe Storage" password
/// (salt `saltysalt`, 1003 iterations, 16 bytes) with an all-zero IV.
/// Verified against a real Electron 39 ciphertext — see Docs/P0-verification.md.
public enum SafeStorageDecryptor {
    /// Keychain service/item Electron creates on macOS.
    public static let keychainService = "Electron Safe Storage"
    public static let keychainAccount = "Electron"

    public enum Failure: Error, CustomStringConvertible {
        case keychainUnavailable(OSStatus)
        case notV10
        case derivationFailed
        case decryptionFailed
        case emptyPlaintext

        public var description: String {
            switch self {
            case .keychainUnavailable(let status): "keychain item missing (OSStatus \(status))"
            case .notV10: "ciphertext is not a v10 blob"
            case .derivationFailed: "PBKDF2 derivation failed"
            case .decryptionFailed: "AES-CBC decryption failed"
            case .emptyPlaintext: "decrypted payload was empty"
            }
        }
    }

    /// The raw password bytes Electron stored in the login keychain.
    ///
    /// Chromium derives the AES key from the keychain entry as UTF-8 text, so
    /// the bytes matter exactly — going through `String` and back has proven
    /// to introduce representation differences on this machine.
    public static func storagePasswordData() throws -> Data {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: keychainService,
            kSecAttrAccount as String: keychainAccount,
            kSecReturnData as String: true,
            kSecMatchLimit as String: kSecMatchLimitOne
        ]
        var item: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &item)
        guard status == errSecSuccess, let data = item as? Data else {
            throw Failure.keychainUnavailable(status)
        }
        return data
    }

    /// Decrypt one base64 `safeStorage` value.
    public static func decrypt(base64 blob: String) throws -> String {
        guard let data = Data(base64Encoded: blob) else { throw Failure.notV10 }
        return try decrypt(data: data)
    }

    /// Decrypt one raw `safeStorage` buffer.
    public static func decrypt(data: Data) throws -> String {
        guard data.count > 19, data.prefix(3).map({ $0 }) == [0x76, 0x31, 0x30] else {
            throw Failure.notV10
        }
        guard let plaintext = decryptV10(data, password: try storagePasswordData()) else {
            throw Failure.decryptionFailed
        }
        guard !plaintext.isEmpty else { throw Failure.emptyPlaintext }
        return plaintext
    }

    // MARK: - v10

    static func decryptV10(_ blob: Data, password: Data) -> String? {
        guard let key = pbkdf2SHA1(password: password,
                                   salt: Data("saltysalt".utf8),
                                   iterations: 1003,
                                   keyLength: 16) else { return nil }
        let cipher = blob.subdata(in: 3..<blob.count)
        return aesCBCDecrypt(cipher, key: key, iv: Data(count: 16))
            .flatMap { String(data: $0, encoding: .utf8) }
    }

    static func pbkdf2SHA1(password: Data, salt: Data, iterations: Int, keyLength: Int) -> Data? {
        var derived = Data(count: keyLength)
        let passwordBytes = password
        let result: Int32 = derived.withUnsafeMutableBytes { out in
            passwordBytes.withUnsafeBytes { pwd in
                salt.withUnsafeBytes { slt in
                    CCKeyDerivationPBKDF(
                        CCPBKDFAlgorithm(kCCPBKDF2),
                        pwd.baseAddress?.assumingMemoryBound(to: Int8.self), passwordBytes.count,
                        slt.baseAddress?.assumingMemoryBound(to: UInt8.self), salt.count,
                        CCPseudoRandomAlgorithm(kCCPRFHmacAlgSHA1), UInt32(iterations),
                        out.baseAddress?.assumingMemoryBound(to: UInt8.self), keyLength
                    )
                }
            }
        }
        return result == kCCSuccess ? derived : nil
    }

    static func aesCBCDecrypt(_ cipher: Data, key: Data, iv: Data) -> Data? {
        var out = Data(count: cipher.count + kCCBlockSizeAES128)
        let capacity = out.count
        var written = 0
        let result: Int32 = out.withUnsafeMutableBytes { outBytes in
            cipher.withUnsafeBytes { cipherBytes in
                key.withUnsafeBytes { keyBytes in
                    iv.withUnsafeBytes { ivBytes in
                        CCCrypt(
                            CCOperation(kCCDecrypt),
                            CCAlgorithm(kCCAlgorithmAES),
                            CCOptions(0),
                            keyBytes.baseAddress, key.count,
                            ivBytes.baseAddress,
                            cipherBytes.baseAddress, cipher.count,
                            outBytes.baseAddress, capacity,
                            &written
                        )
                    }
                }
            }
        }
        guard result == kCCSuccess else { return nil }
        out.removeSubrange(written..<out.count)
        return out
    }
}
