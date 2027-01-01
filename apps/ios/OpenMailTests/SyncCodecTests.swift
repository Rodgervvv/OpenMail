import XCTest
@testable import OpenMail

final class SyncCodecTests: XCTestCase {
    func testAllSharedOMSYNC1Vectors() throws {
        let vectors = try MobileContractData.syncVectors().vectors
        XCTAssertEqual(vectors.count, 6)
        for vector in vectors {
            let envelope = try XCTUnwrap(Data(base64Encoded: vector.envelope), vector.name)
            if let expected = vector.expect {
                XCTAssertThrowsError(try SyncCodec.decrypt(envelope, passphrase: vector.passphrase), vector.name) { error in
                    guard let openMail = error as? OpenMailError else {
                        return XCTFail("\(vector.name): unexpected error \(error)")
                    }
                    switch expected {
                    case "auth-failure":
                        XCTAssertEqual(openMail, .syncPassphrase, vector.name)
                    case "format-error":
                        XCTAssertEqual(openMail, .syncFormat, vector.name)
                    default:
                        XCTFail("\(vector.name): unknown expectation \(expected)")
                    }
                }
            } else {
                XCTAssertEqual(
                    try SyncCodec.decrypt(envelope, passphrase: vector.passphrase),
                    vector.plaintext,
                    vector.name
                )
            }
        }
    }

    func testEncryptDecryptRoundTripAndWrongPassphrase() throws {
        let json = "{\"formatVersion\":1,\"device\":{\"id\":\"test\"},\"records\":{}}"
        let encrypted = try SyncCodec.encrypt(json: json, passphrase: "correct horse battery staple")
        XCTAssertTrue(encrypted.starts(with: Data("OMSYNC1".utf8)))
        XCTAssertEqual(try SyncCodec.decrypt(encrypted, passphrase: "correct horse battery staple"), json)
        XCTAssertThrowsError(try SyncCodec.decrypt(encrypted, passphrase: "wrong")) { error in
            XCTAssertEqual(error as? OpenMailError, .syncPassphrase)
        }
    }

    func testCorruptEnvelopeIsRejected() {
        XCTAssertThrowsError(try SyncCodec.decrypt(Data("not base64!".utf8), passphrase: "x")) { error in
            XCTAssertEqual(error as? OpenMailError, .syncFormat)
        }
        XCTAssertThrowsError(try SyncCodec.decrypt(Data("AAAA".utf8), passphrase: nil)) { error in
            XCTAssertEqual(error as? OpenMailError, .syncFormat)
        }
    }
}
