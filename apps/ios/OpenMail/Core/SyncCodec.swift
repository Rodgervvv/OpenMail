import Foundation
import CryptoKit
import zlib

public enum JSONValue: Codable, Hashable, Sendable {
    case string(String)
    case number(Double)
    case bool(Bool)
    case object([String: JSONValue])
    case array([JSONValue])
    case null

    public init(any: Any) {
        switch any {
        case is NSNull: self = .null
        case let value as String: self = .string(value)
        case let value as NSNumber:
            if CFGetTypeID(value) == CFBooleanGetTypeID() { self = .bool(value.boolValue) }
            else { self = .number(value.doubleValue) }
        case let value as [String: Any]: self = .object(value.mapValues { JSONValue(any: $0) })
        case let value as [Any]: self = .array(value.map { JSONValue(any: $0) })
        default: self = .null
        }
    }

    public var anyValue: Any {
        switch self {
        case .string(let value): return value
        case .number(let value): return value
        case .bool(let value): return value
        case .object(let value): return value.mapValues { $0.anyValue }
        case .array(let value): return value.map { $0.anyValue }
        case .null: return NSNull()
        }
    }

    public init(from decoder: Decoder) throws {
        let container = try decoder.singleValueContainer()
        if container.decodeNil() { self = .null }
        else if let value = try? container.decode(Bool.self) { self = .bool(value) }
        else if let value = try? container.decode(Double.self) { self = .number(value) }
        else if let value = try? container.decode(String.self) { self = .string(value) }
        else if let value = try? container.decode([String: JSONValue].self) { self = .object(value) }
        else if let value = try? container.decode([JSONValue].self) { self = .array(value) }
        else { self = .null }
    }

    public func encode(to encoder: Encoder) throws {
        var container = encoder.singleValueContainer()
        switch self {
        case .string(let value): try container.encode(value)
        case .number(let value): try container.encode(value)
        case .bool(let value): try container.encode(value)
        case .object(let value): try container.encode(value)
        case .array(let value): try container.encode(value)
        case .null: try container.encodeNil()
        }
    }
}

public struct SyncDevice: Codable, Hashable, Sendable {
    public var id: String
    public var name: String
    public var appVersion: String
    public init(id: String, name: String, appVersion: String) { self.id = id; self.name = name; self.appVersion = appVersion }
}

public struct SyncRecord: Codable, Hashable, Sendable {
    public var updatedAt: Int64
    public var deletedAt: Int64?
    public var value: JSONValue?
    public init(updatedAt: Int64, deletedAt: Int64? = nil, value: JSONValue? = nil) {
        self.updatedAt = updatedAt; self.deletedAt = deletedAt; self.value = value
    }
}

public struct SyncSnapshot: Codable, Hashable, Sendable {
    public var formatVersion: Int
    public var device: SyncDevice
    public var records: [String: SyncRecord]
    public init(formatVersion: Int = 1, device: SyncDevice, records: [String: SyncRecord] = [:]) {
        self.formatVersion = formatVersion; self.device = device; self.records = records
    }
}

public enum SyncCodec {
    private static let magic = Array("OMSYNC1".utf8)
    private static let saltLength = 16
    private static let ivLength = 12
    private static let tagLength = 16
    public static let maxSnapshotBytes = 25 * 1024 * 1024

    public static func encrypt(json: String, passphrase: String?) throws -> Data {
        let compressed = try gzip(Data(json.utf8))
        var flags: UInt8 = 2
        guard let passphrase, !passphrase.isEmpty else {
            return Data(magic) + Data([flags]) + compressed
        }
        flags |= 1
        let salt = Data((0..<saltLength).map { _ in UInt8.random(in: 0...255) })
        let iv = Data((0..<ivLength).map { _ in UInt8.random(in: 0...255) })
        let keyBytes = try scrypt(password: Array(passphrase.utf8), salt: Array(salt), n: 16384, r: 8, p: 1, dkLen: 32)
        let key = SymmetricKey(data: Data(keyBytes))
        let sealed = try AES.GCM.seal(compressed, using: key, nonce: try AES.GCM.Nonce(data: iv))
        return Data(magic) + Data([flags]) + salt + iv + sealed.tag + sealed.ciphertext
    }

    public static func decrypt(_ data: Data, passphrase: String?) throws -> String {
        let bytes = Array(data)
        guard bytes.count >= magic.count + 1, Array(bytes.prefix(magic.count)) == magic else { throw OpenMailError.syncFormat }
        let flags = bytes[magic.count]
        var offset = magic.count + 1
        let encrypted = (flags & 1) != 0
        let compressed = (flags & 2) != 0
        let payload: Data
        if encrypted {
            guard let passphrase, !passphrase.isEmpty else { throw OpenMailError.syncPassphrase }
            guard bytes.count >= offset + saltLength + ivLength + tagLength + 1 else { throw OpenMailError.syncFormat }
            let salt = Data(bytes[offset..<offset + saltLength]); offset += saltLength
            let iv = Data(bytes[offset..<offset + ivLength]); offset += ivLength
            let tag = Data(bytes[offset..<offset + tagLength]); offset += tagLength
            let ciphertext = Data(bytes[offset...])
            let keyBytes = try scrypt(password: Array(passphrase.utf8), salt: Array(salt), n: 16384, r: 8, p: 1, dkLen: 32)
            let box = try AES.GCM.SealedBox(nonce: try AES.GCM.Nonce(data: iv), ciphertext: ciphertext, tag: tag)
            do {
                payload = try AES.GCM.open(box, using: SymmetricKey(data: Data(keyBytes)))
            } catch {
                throw OpenMailError.syncPassphrase
            }
        } else {
            payload = Data(bytes[offset...])
        }
        let raw = compressed ? try gunzip(payload) : payload
        guard let text = String(data: raw, encoding: .utf8) else { throw OpenMailError.syncFormat }
        return text
    }

    public static func merge(_ snapshots: [(origin: String, snapshot: SyncSnapshot)]) -> [String: SyncRecord] {
        var merged: [String: SyncRecord] = [:]
        var origins: [String: String] = [:]
        for item in snapshots.sorted(by: { $0.origin < $1.origin }) {
            for (key, raw) in item.snapshot.records {
                guard let candidate = normalizeRecord(key: key, raw) else { continue }
                if let current = merged[key] {
                    if candidate.updatedAt > current.updatedAt || (candidate.updatedAt == current.updatedAt && (origins[key] ?? "") <= item.origin) {
                        merged[key] = candidate
                        origins[key] = item.origin
                    }
                } else {
                    merged[key] = candidate
                    origins[key] = item.origin
                }
            }
        }
        return merged
    }

    public static func normalizeRecord(key: String, _ raw: SyncRecord) -> SyncRecord? {
        let allowedKv: Set<String> = ["summaryLanguage", "uncategorizedAction", "allowUncategorized", "uncategorizedCountMode"]
        if key.hasPrefix("cat:") {
            guard key.count > 4 else { return nil }
            if let deletedAt = raw.deletedAt { return SyncRecord(updatedAt: max(raw.updatedAt, deletedAt), deletedAt: deletedAt, value: nil) }
            guard case .object(let object)? = raw.value, case .string? = object["id"], case .string? = object["name"] else { return nil }
            return SyncRecord(updatedAt: raw.updatedAt, deletedAt: nil, value: raw.value)
        }
        if key.hasPrefix("kv:") {
            let name = String(key.dropFirst(3))
            guard allowedKv.contains(name) else { return nil }
            if let deletedAt = raw.deletedAt { return SyncRecord(updatedAt: max(raw.updatedAt, deletedAt), deletedAt: deletedAt, value: nil) }
            return SyncRecord(updatedAt: raw.updatedAt, deletedAt: nil, value: raw.value)
        }
        if key.hasPrefix("ovl:") {
            guard key.count > 4 else { return nil }
            if let deletedAt = raw.deletedAt { return SyncRecord(updatedAt: max(raw.updatedAt, deletedAt), deletedAt: deletedAt, value: nil) }
            return SyncRecord(updatedAt: raw.updatedAt, deletedAt: nil, value: raw.value)
        }
        return nil
    }

    private static func gzip(_ input: Data) throws -> Data {
        var stream = z_stream()
        let status = deflateInit2_(&stream, Z_DEFAULT_COMPRESSION, Z_DEFLATED, 15 + 16, 8, Z_DEFAULT_STRATEGY, ZLIB_VERSION, Int32(MemoryLayout<z_stream>.size))
        guard status == Z_OK else { throw OpenMailError.storage("gzip init failed") }
        defer { deflateEnd(&stream) }
        var output = Data()
        let bufferSize = 16384
        var buffer = [UInt8](repeating: 0, count: bufferSize)
        let result: Int32 = input.withUnsafeBytes { raw in
            stream.next_in = UnsafeMutablePointer<Bytef>(mutating: raw.bindMemory(to: Bytef.self).baseAddress)
            stream.avail_in = uInt(input.count)
            repeat {
                let produced: Int = buffer.withUnsafeMutableBytes { rawBuffer in
                    stream.next_out = rawBuffer.bindMemory(to: Bytef.self).baseAddress
                    stream.avail_out = uInt(bufferSize)
                    let code = deflate(&stream, Z_FINISH)
                    return code == Z_OK || code == Z_STREAM_END ? bufferSize - Int(stream.avail_out) : -1
                }
                if produced < 0 { return -1 }
                output.append(contentsOf: buffer[0..<produced])
                if stream.avail_out != 0 { return Z_OK }
            } while true
        }
        guard result == Z_OK else { throw OpenMailError.storage("gzip failed") }
        return output
    }

    private static func gunzip(_ input: Data) throws -> Data {
        var stream = z_stream()
        let status = inflateInit2_(&stream, 15 + 16, ZLIB_VERSION, Int32(MemoryLayout<z_stream>.size))
        guard status == Z_OK else { throw OpenMailError.syncFormat }
        defer { inflateEnd(&stream) }
        var output = Data()
        let bufferSize = 16384
        var buffer = [UInt8](repeating: 0, count: bufferSize)
        let result: Int32 = input.withUnsafeBytes { raw in
            stream.next_in = UnsafeMutablePointer<Bytef>(mutating: raw.bindMemory(to: Bytef.self).baseAddress)
            stream.avail_in = uInt(input.count)
            repeat {
                let produced: Int = buffer.withUnsafeMutableBytes { rawBuffer in
                    stream.next_out = rawBuffer.bindMemory(to: Bytef.self).baseAddress
                    stream.avail_out = uInt(bufferSize)
                    let code = inflate(&stream, Z_NO_FLUSH)
                    return code == Z_OK || code == Z_STREAM_END ? bufferSize - Int(stream.avail_out) : -1
                }
                if produced < 0 { return -1 }
                output.append(contentsOf: buffer[0..<produced])
                if stream.avail_out != 0 { return Z_OK }
            } while true
        }
        guard result == Z_OK else { throw OpenMailError.syncFormat }
        return output
    }

    public static func scrypt(password: [UInt8], salt: [UInt8], n: Int, r: Int, p: Int, dkLen: Int) throws -> [UInt8] {
        guard n > 1, n & (n - 1) == 0, r > 0, p > 0, dkLen > 0 else { throw OpenMailError.syncFormat }
        let blockSize = 128 * r
        let b = try pbkdf2(password: Data(password), salt: Data(salt), iterations: 1, keyLength: p * blockSize)
        var mixed: [UInt8] = []
        mixed.reserveCapacity(p * blockSize)
        for block in 0..<p {
            let start = block * blockSize
            let x = Array(b[start..<start + blockSize])
            mixed.append(contentsOf: romix(x: x, n: n, r: r))
        }
        return try pbkdf2(password: Data(password), salt: Data(mixed), iterations: 1, keyLength: dkLen)
    }

    private static func romix(x input: [UInt8], n: Int, r: Int) -> [UInt8] {
        var x = input
        var v: [[UInt8]] = []
        v.reserveCapacity(n)
        for _ in 0..<n { v.append(x); x = blockMix(x, r: r) }
        for _ in 0..<n {
            let lastBlock = Array(x[(2 * r - 1) * 64..<(2 * r) * 64])
            let integer = lastBlock.prefix(8).enumerated().reduce(UInt64(0)) { $0 | (UInt64($1.element) << UInt64(8 * $1.offset)) }
            let j = Int(integer & UInt64(n - 1))
            let other = v[j]
            x = zip(x, other).map { $0 ^ $1 }
            x = blockMix(x, r: r)
        }
        return x
    }

    private static func blockMix(_ input: [UInt8], r: Int) -> [UInt8] {
        var x = Array(input[(2 * r - 1) * 64..<(2 * r) * 64])
        var y: [[UInt8]] = []
        for index in 0..<(2 * r) {
            let block = Array(input[index * 64..<(index + 1) * 64])
            x = salsa20_8(zip(x, block).map { $0 ^ $1 })
            y.append(x)
        }
        var result: [UInt8] = []
        result.reserveCapacity(input.count)
        for index in stride(from: 0, to: 2 * r, by: 2) { result.append(contentsOf: y[index]) }
        for index in stride(from: 1, to: 2 * r, by: 2) { result.append(contentsOf: y[index]) }
        return result
    }

    private static func salsa20_8(_ input: [UInt8]) -> [UInt8] {
        var state = (0..<16).map { load32(input, $0 * 4) }
        let original = state
        func rotl(_ value: UInt32, _ amount: UInt32) -> UInt32 { (value << amount) | (value >> (32 - amount)) }
        for _ in 0..<4 {
            state[4] ^= rotl(state[0] &+ state[12], 7); state[8] ^= rotl(state[4] &+ state[0], 9); state[12] ^= rotl(state[8] &+ state[4], 13); state[0] ^= rotl(state[12] &+ state[8], 18)
            state[9] ^= rotl(state[5] &+ state[1], 7); state[13] ^= rotl(state[9] &+ state[5], 9); state[1] ^= rotl(state[13] &+ state[9], 13); state[5] ^= rotl(state[1] &+ state[13], 18)
            state[14] ^= rotl(state[10] &+ state[6], 7); state[2] ^= rotl(state[14] &+ state[10], 9); state[6] ^= rotl(state[2] &+ state[14], 13); state[10] ^= rotl(state[6] &+ state[2], 18)
            state[3] ^= rotl(state[15] &+ state[11], 7); state[7] ^= rotl(state[3] &+ state[15], 9); state[11] ^= rotl(state[7] &+ state[3], 13); state[15] ^= rotl(state[11] &+ state[7], 18)
            state[1] ^= rotl(state[0] &+ state[3], 7); state[2] ^= rotl(state[1] &+ state[0], 9); state[3] ^= rotl(state[2] &+ state[1], 13); state[0] ^= rotl(state[3] &+ state[2], 18)
            state[6] ^= rotl(state[5] &+ state[4], 7); state[7] ^= rotl(state[6] &+ state[5], 9); state[4] ^= rotl(state[7] &+ state[6], 13); state[5] ^= rotl(state[4] &+ state[7], 18)
            state[11] ^= rotl(state[10] &+ state[9], 7); state[8] ^= rotl(state[11] &+ state[10], 9); state[9] ^= rotl(state[8] &+ state[11], 13); state[10] ^= rotl(state[9] &+ state[8], 18)
            state[12] ^= rotl(state[15] &+ state[14], 7); state[13] ^= rotl(state[12] &+ state[15], 9); state[14] ^= rotl(state[13] &+ state[12], 13); state[15] ^= rotl(state[14] &+ state[13], 18)
        }
        var output: [UInt8] = []
        for index in 0..<16 {
            let value = state[index] &+ original[index]
            output.append(UInt8(value & 0xff)); output.append(UInt8((value >> 8) & 0xff)); output.append(UInt8((value >> 16) & 0xff)); output.append(UInt8((value >> 24) & 0xff))
        }
        return output
    }

    private static func load32(_ bytes: [UInt8], _ offset: Int) -> UInt32 {
        let b0 = UInt32(bytes[offset])
        let b1 = UInt32(bytes[offset + 1]) << 8
        let b2 = UInt32(bytes[offset + 2]) << 16
        let b3 = UInt32(bytes[offset + 3]) << 24
        return b0 | b1 | b2 | b3
    }

    private static func pbkdf2(password: Data, salt: Data, iterations: Int, keyLength: Int) throws -> [UInt8] {
        let key = SymmetricKey(data: password)
        let hmacLength = 32
        var result: [UInt8] = []
        var block: UInt32 = 1
        while result.count < keyLength {
            var input = salt
            input.append(contentsOf: [UInt8((block >> 24) & 0xff), UInt8((block >> 16) & 0xff), UInt8((block >> 8) & 0xff), UInt8(block & 0xff)])
            var u = Array(HMAC<SHA256>.authenticationCode(for: input, using: key))
            var t = u
            if iterations > 1 {
                for _ in 2...iterations {
                    u = Array(HMAC<SHA256>.authenticationCode(for: Data(u), using: key))
                    for index in 0..<hmacLength { t[index] ^= u[index] }
                }
            }
            result.append(contentsOf: t)
            block += 1
        }
        return Array(result.prefix(keyLength))
    }
}
