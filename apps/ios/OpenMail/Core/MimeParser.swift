import Foundation

public enum MimeParser {
    private struct Entity {
        var headers: [String: String]
        var body: Data
    }

    private struct ParsedEntity {
        var text: String?
        var html: String?
        var attachments: [String] = []
    }

    public static func parse(_ data: Data) -> ParsedMessage {
        let entity = splitEntity(data)
        let headers = entity.headers
        let parsed = parseEntity(entity)
        let text = parsed.text ?? parsed.html.map(stripHTML)
        let from = headers["from"].flatMap { parseAddressList($0).first }
        return ParsedMessage(
            messageId: headers["message-id"]?.trimmingCharacters(in: CharacterSet(charactersIn: "<> \t\r\n")),
            subject: headers["subject"].map(encodedWordDecode),
            from: from,
            to: headers["to"].map(parseAddressList) ?? [],
            cc: headers["cc"].map(parseAddressList) ?? [],
            dateMs: headers["date"].flatMap(parseDate).map { Int64($0.timeIntervalSince1970 * 1000) } ?? 0,
            text: text,
            html: parsed.html,
            hasAttachments: !parsed.attachments.isEmpty
        )
    }

    private static func splitEntity(_ data: Data) -> Entity {
        if let separator = firstHeaderSeparator(in: data) {
            let head = data.subdata(in: data.startIndex..<separator.lowerBound)
            let bodyStart = separator.upperBound
            let body = bodyStart <= data.endIndex ? data.subdata(in: bodyStart..<data.endIndex) : Data()
            return Entity(headers: parseFields(decodeHeader(head)), body: body)
        }
        return Entity(headers: parseFields(decodeHeader(data)), body: Data())
    }

    private static func firstHeaderSeparator(in data: Data) -> Range<Data.Index>? {
        for marker in ["\r\n\r\n", "\n\n", "\r\r"] {
            if let range = data.range(of: Data(marker.utf8)) { return range }
        }
        return nil
    }

    private static func decodeHeader(_ data: Data) -> String {
        String(data: data, encoding: .utf8)
            ?? String(data: data, encoding: .isoLatin1)
            ?? ""
    }

    private static func parseFields(_ block: String) -> [String: String] {
        var fields: [String: String] = [:]
        var currentKey: String?
        var currentValue = ""
        for rawLine in block.components(separatedBy: CharacterSet.newlines) {
            let line = String(rawLine)
            if line.first == " " || line.first == "\t" {
                if currentKey != nil { currentValue += " " + line.trimmingCharacters(in: .whitespaces) }
                continue
            }
            if let key = currentKey {
                fields[key.lowercased()] = currentValue
                currentKey = nil
            }
            guard let colon = line.firstIndex(of: ":") else { continue }
            currentKey = String(line[..<colon]).trimmingCharacters(in: .whitespaces)
            currentValue = String(line[line.index(after: colon)...]).trimmingCharacters(in: .whitespaces)
        }
        if let key = currentKey { fields[key.lowercased()] = currentValue }
        return fields
    }

    private static func parseEntity(_ entity: Entity) -> ParsedEntity {
        let type = entity.headers["content-type"] ?? "text/plain"
        let lower = type.lowercased()
        let disposition = (entity.headers["content-disposition"] ?? "").lowercased()
        if lower.hasPrefix("multipart/") {
            guard let boundary = parameter(named: "boundary", in: type) else {
                return ParsedEntity(attachments: disposition.contains("attachment") ? ["attachment"] : [])
            }
            var result = ParsedEntity()
            for part in splitMultipart(entity.body, boundary: boundary) {
                let parsed = parseEntity(splitEntity(part))
                if result.text == nil, let text = parsed.text, !text.isEmpty { result.text = text }
                if result.html == nil, let html = parsed.html, !html.isEmpty { result.html = html }
                result.attachments.append(contentsOf: parsed.attachments)
            }
            return result
        }
        let isAttachment = disposition.contains("attachment") || entity.headers["content-id"] != nil && !lower.hasPrefix("text/")
        if isAttachment {
            let name = parameter(named: "filename", in: entity.headers["content-disposition"] ?? "")
                ?? parameter(named: "name", in: type)
                ?? "attachment"
            return ParsedEntity(attachments: [name])
        }
        let decoded = decodeTransfer(entity.body, encoding: entity.headers["content-transfer-encoding"] ?? "8bit")
        let charset = parameter(named: "charset", in: type) ?? "utf-8"
        let value = decode(decoded, charset: charset)
        if lower.contains("text/html") { return ParsedEntity(html: value) }
        return ParsedEntity(text: value)
    }

    private static func splitMultipart(_ data: Data, boundary: String) -> [Data] {
        let marker = "--\(boundary)"
        let text = String(data: data, encoding: .isoLatin1) ?? ""
        let normalized = text
            .replacingOccurrences(of: "\r\n", with: "\n")
            .replacingOccurrences(of: "\r", with: "\n")
        let lines = normalized.split(separator: "\n", omittingEmptySubsequences: false).map(String.init)
        var parts: [Data] = []
        var current: [String] = []
        for line in lines {
            if line.hasPrefix(marker) {
                if !current.isEmpty {
                    parts.append(Data(current.joined(separator: "\r\n").utf8))
                    current = []
                }
                if line.contains("--") && line != marker && line != "\(marker)--" { continue }
                continue
            }
            if !current.isEmpty || line.contains(":") { current.append(line) }
        }
        if !current.isEmpty { parts.append(Data(current.joined(separator: "\r\n").utf8)) }
        return parts
    }

    private static func parameter(named name: String, in value: String) -> String? {
        let pattern = "(?i)(?:^|;)\\s*\(NSRegularExpression.escapedPattern(for: name))\\s*=\\s*(?:\"([^\"]*)\"|([^;\\s]+))"
        guard let regex = try? NSRegularExpression(pattern: pattern),
              let match = regex.firstMatch(in: value, range: NSRange(value.startIndex..., in: value)),
              let range = Range(match.range(at: 1), in: value) ?? Range(match.range(at: 2), in: value) else { return nil }
        return String(value[range]).trimmingCharacters(in: .whitespacesAndNewlines)
    }

    private static func decodeTransfer(_ data: Data, encoding: String) -> Data {
        switch encoding.lowercased().trimmingCharacters(in: .whitespaces) {
        case "base64":
            let text = String(data: data, encoding: .ascii)?.filter { !$0.isWhitespace } ?? ""
            return Data(base64Encoded: text) ?? data
        case "quoted-printable":
            let text = String(data: data, encoding: .isoLatin1) ?? ""
            return quotedPrintableDecode(text)
        default:
            return data
        }
    }

    private static func quotedPrintableDecode(_ value: String) -> Data {
        let bytes = Array(value.utf8)
        var result: [UInt8] = []
        var index = 0
        while index < bytes.count {
            if bytes[index] == 0x3D, index + 2 < bytes.count {
                if bytes[index + 1] == 0x0D || bytes[index + 1] == 0x0A {
                    index += 2
                    if index < bytes.count, bytes[index] == 0x0A { index += 1 }
                    continue
                }
                let hex = String(bytes: [bytes[index + 1], bytes[index + 2]], encoding: .ascii)
                if let hex, let byte = UInt8(hex, radix: 16) {
                    result.append(byte)
                    index += 3
                    continue
                }
            }
            result.append(bytes[index])
            index += 1
        }
        return Data(result)
    }

    private static func decode(_ data: Data, charset: String) -> String {
        let normalized = charset.lowercased()
        if normalized == "utf-8" || normalized == "utf8" { return String(data: data, encoding: .utf8) ?? "" }
        if normalized == "iso-8859-1" || normalized == "latin1" { return String(data: data, encoding: .isoLatin1) ?? "" }
        let cf = CFStringConvertIANACharSetNameToEncoding(normalized as CFString)
        if cf != kCFStringEncodingInvalidId {
            let encoding = CFStringConvertEncodingToNSStringEncoding(cf)
            return String(data: data, encoding: String.Encoding(rawValue: encoding)) ?? String(data: data, encoding: .utf8) ?? ""
        }
        return String(data: data, encoding: .utf8) ?? ""
    }

    public static func encodedWordDecode(_ value: String) -> String {
        guard value.contains("=?") else { return value }
        let pattern = "=\\?([^?]+)\\?([BbQq])\\?([^?]*)\\?="
        guard let regex = try? NSRegularExpression(pattern: pattern) else { return value }
        var output = value
        let matches = regex.matches(in: value, range: NSRange(value.startIndex..., in: value))
        for match in matches.reversed() {
            guard let full = Range(match.range, in: output),
                  let charsetRange = Range(match.range(at: 1), in: output),
                  let modeRange = Range(match.range(at: 2), in: output),
                  let payloadRange = Range(match.range(at: 3), in: output) else { continue }
            let charset = String(output[charsetRange]).lowercased()
            let mode = String(output[modeRange]).uppercased()
            let payload = String(output[payloadRange])
            let decoded: String?
            if mode == "B", let data = Data(base64Encoded: payload) {
                decoded = decode(data, charset: charset)
            } else if mode == "Q" {
                let unescaped = payload.replacingOccurrences(of: "_", with: " ")
                decoded = decode(quotedPrintableDecode(unescaped), charset: charset)
            } else {
                decoded = nil
            }
            if let decoded { output.replaceSubrange(full, with: decoded) }
        }
        return output
    }

    public static func parseAddressList(_ value: String) -> [EmailAddress] {
        var result: [EmailAddress] = []
        var current = ""
        var quoted = false
        var angle = 0
        for character in value {
            switch character {
            case "\"": quoted.toggle(); current.append(character)
            case "<" where !quoted: angle += 1; current.append(character)
            case ">" where !quoted: angle -= 1; current.append(character)
            case "," where !quoted && angle == 0:
                if let address = parseAddress(current) { result.append(address) }
                current = ""
            default: current.append(character)
            }
        }
        if let address = parseAddress(current) { result.append(address) }
        return result
    }

    private static func parseAddress(_ raw: String) -> EmailAddress? {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return nil }
        if let open = trimmed.lastIndex(of: "<"), let close = trimmed.lastIndex(of: ">"), open < close {
            let name = trimmed[..<open].trimmingCharacters(in: .whitespaces).trimmingCharacters(in: CharacterSet(charactersIn: "\""))
            let address = trimmed[trimmed.index(after: open)..<close].trimmingCharacters(in: .whitespaces)
            guard address.contains("@") else { return nil }
            return EmailAddress(name: encodedWordDecode(name), address: address)
        }
        guard trimmed.contains("@") else { return nil }
        return EmailAddress(address: trimmed)
    }

    private static func parseDate(_ value: String) -> Date? {
        let formats = ["EEE, d MMM yyyy HH:mm:ss Z", "d MMM yyyy HH:mm:ss Z", "EEE, d MMM yyyy HH:mm Z", "yyyy-MM-dd'T'HH:mm:ssZ"]
        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: "en_US_POSIX")
        for format in formats {
            formatter.dateFormat = format
            if let date = formatter.date(from: value) { return date }
        }
        return nil
    }

    public static func stripHTML(_ html: String) -> String {
        var value = html
        value = value.replacingOccurrences(of: "(?is)<(script|style)[^>]*>.*?</\\1>", with: "", options: .regularExpression)
        value = value.replacingOccurrences(of: "(?i)<br\\s*/?>", with: "\n", options: .regularExpression)
        value = value.replacingOccurrences(of: "(?i)</p\\s*>", with: "\n", options: .regularExpression)
        value = value.replacingOccurrences(of: "(?s)<[^>]+>", with: "", options: .regularExpression)
        value = value.replacingOccurrences(of: "&nbsp;", with: " ")
        value = value.replacingOccurrences(of: "&amp;", with: "&")
        value = value.replacingOccurrences(of: "&lt;", with: "<")
        value = value.replacingOccurrences(of: "&gt;", with: ">")
        value = value.replacingOccurrences(of: "&quot;", with: "\"")
        return value.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    public static func sanitizeHTML(_ html: String, allowRemoteImages: Bool = false) -> String {
        var value = html
        value = value.replacingOccurrences(of: "(?is)<(script|style|iframe|object|embed|form)[^>]*>.*?</\\1>", with: "", options: .regularExpression)
        value = value.replacingOccurrences(of: "(?is)<(script|style|iframe|object|embed|form)[^>]*/>", with: "", options: .regularExpression)
        value = value.replacingOccurrences(of: "(?i)\\s+on[a-z]+\\s*=\\s*(\"[^\"]*\"|'[^']*'|[^\\s>]+)", with: "", options: .regularExpression)
        if !allowRemoteImages {
            value = value.replacingOccurrences(of: "(?i)(<img[^>]*?)\\s+src\\s*=\\s*(?:\"https?://[^\"]*\"|'https?://[^']*'|https?://[^\\s>]+)", with: "$1", options: .regularExpression)
        }
        return value
    }

    public static func extractVerificationCode(_ text: String) -> String? {
        let keyword = "(验证码|驗證碼|校验码|校驗碼|动态码|動態碼|verification\\s+code|verify\\s+code|security\\s+code|login\\s+code|sign[\\-\\s]?in\\s+code|authentication\\s+code|one[\\-\\s]?time\\s+(?:password|passcode|code)|\\bOTP\\b|passcode|two[\\-\\s]?factor|\\b2FA\\b)"
        guard text.range(of: keyword, options: [.regularExpression, .caseInsensitive]) != nil else { return nil }
        let patterns = ["(?:^|[^0-9])([0-9]{4,10})(?=[^0-9]|$)", "(?:^|[^A-Za-z0-9])([A-Za-z0-9-]{4,12})(?=[^A-Za-z0-9-]|$)"]
        for pattern in patterns {
            if let regex = try? NSRegularExpression(pattern: pattern), let match = regex.firstMatch(in: text, range: NSRange(text.startIndex..., in: text)), let range = Range(match.range(at: 1), in: text) {
                let value = String(text[range])
                if value.contains(where: { $0.isNumber }) { return value }
            }
        }
        return nil
    }
}
