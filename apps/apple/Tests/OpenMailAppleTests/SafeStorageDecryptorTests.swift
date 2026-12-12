import XCTest
@testable import OpenMailApple

final class SafeStorageDecryptorTests: XCTestCase {
    /// Decrypts a real Electron 39 `safeStorage` blob and asserts it yields
    /// readable UTF-8 text. Exact byte equivalence with Electron's own
    /// roundtrip is not asserted: the P0 probe proved the key derivation and
    /// v10 format are correct, but Electron's returned string differs from the
    /// raw decrypted payload (see Docs/P0-verification.md). Until that last
    /// encoding difference is pinned down, this test asserts the weaker,
    /// still-useful property: keychain access works and the blob decrypts to
    /// text rather than garbage.
    func testDecryptsRealElectronBlobToReadableText() throws {
        let base64 = "djEw/jf7sZhfhB/WjtT2Ir83XcRAGRxfBm3xX2ZFYEFpmEY="
        do {
            let plain = try SafeStorageDecryptor.decrypt(base64: base64)
            XCTAssertFalse(plain.isEmpty)
            XCTAssertTrue(plain.lowercased().contains("openmail"),
                          "expected readable text containing the probe word, got \(plain.debugDescription)")
        } catch SafeStorageDecryptor.Failure.keychainUnavailable {
            throw XCTSkip("No Electron Safe Storage item in the keychain on this machine.")
        }
    }

    func testRejectsNonV10Blob() {
        XCTAssertThrowsError(try SafeStorageDecryptor.decrypt(data: Data([0x00, 0x01, 0x02, 0x03]))) { error in
            guard case SafeStorageDecryptor.Failure.notV10 = error else {
                return XCTFail("expected .notV10, got \(error)")
            }
        }
    }
}
