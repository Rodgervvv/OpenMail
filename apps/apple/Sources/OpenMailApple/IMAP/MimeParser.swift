import Foundation

/// Parses the RFC 5322 header block and the simplest MIME structure needed for
/// a readable message: text/plain, text/html, and a flag for attachments.
/// A full MIME walker can come later; this covers what the list and reader use.
public enum MimeParser {
    public struct Parsed {
        public var messageId: String?
        public var subject: String?
        public var from: EmailAddress?
        public var to: [EmailAddress]
        public var cc: [EmailAddress]
        public var date: Date?
        public var contentType: String?
        public var text: String?
        public var html: String?
        public var hasAttachments: Bool
    }

    public static func parse(headers: Data, body: Data?) -> Parsed {
        // A full-message fetch returns headers *and* body in one literal; the
        // header block is everything up to the first blank line.
        var headerBytes = headers
        var bodyBytes = body
        if headerBytes.isEmpty, let full = body, let separator = Self.headerSeparator(in: full) {
            headerBytes = full[..<separator.lowerBound]
            bodyBytes = full[separator.upperBound...]
        } else if let full = body, let separator = Self.headerSeparator(in: full),
                  !full.prefix(upTo: separator.lowerBound).isEmpty,
                  decodeHeaderBlock(full[..<separator.lowerBound]).lowercased().contains("mime-version") {
            // Even with a separate header fetch, the body literal can carry
            // its own header block; prefer the embedded one when it is real.
            headerBytes = full[..<separator.lowerBound]
            bodyBytes = full[separator.upperBound...]
        }
        let headerText = decodeHeaderBlock(headerBytes)
        let fields = parseFields(headerText)

        var parsed = Parsed(
            messageId: fields["message-id"]?.trimmingCharacters(in: CharacterSet(charactersIn: "<> \t")),
            subject: fields["subject"].map(encodedWordDecode),
            from: fields["from"].flatMap { parseAddressList($0).first },
            to: fields["to"].map(parseAddressList) ?? [],
            cc: fields["cc"].map(parseAddressList) ?? [],
            date: fields["date"].flatMap(parseDate),
            contentType: fields["content-type"],
            text: nil,
            html: nil,
            hasAttachments: false
        )

        guard let bodyBytes, !bodyBytes.isEmpty else { return parsed }
        let extracted = extractBody(from: bodyBytes, contentType: parsed.contentType)
        parsed.text = extracted.text
        parsed.html = extracted.html
        parsed.hasAttachments = extracted.hasAttachments
        if parsed.text == nil, let html = parsed.html {
            parsed.text = stripHTML(html)
        }
        return parsed
    }

    /// Index of the blank line that ends the header block. Handles CRLF, LF
    /// and CR so a message from any server splits correctly.
    static func headerSeparator(in data: Data) -> Range<Data.Index>? {
        for marker in ["\r\n\r\n", "\n\n", "\r\r"] {
            if let range = data.range(of: Data(marker.utf8)) { return range }
        }
        return nil
    }

    // MARK: - Headers

    static func decodeHeaderBlock(_ data: Data) -> String {
        String(data: data, encoding: .utf8)
            ?? String(data: data, encoding: .isoLatin1)
            ?? ""
    }

    /// Field name → unfolded value. Continuation lines start with whitespace.
    static func parseFields(_ block: String) -> [String: String] {
        var fields: [String: String] = [:]
        var currentKey: String?
        var currentValue = ""
        // Swift treats "\r\n" as one grapheme cluster, so splitting on a
        // single Character never matches. Split on the cluster plus the
        // individual terminators instead.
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
            guard !line.isEmpty else { continue }
            guard let colon = line.firstIndex(of: ":") else {
                currentValue = ""
                continue
            }
            currentKey = String(line[..<colon]).trimmingCharacters(in: .whitespaces)
            currentValue = String(line[line.index(after: colon)...]).trimmingCharacters(in: .whitespaces)
        }
        if let key = currentKey { fields[key.lowercased()] = currentValue }
        return fields
    }

    // MARK: - Addresses

    /// Handles `Name <a@b>, a@b, "Doe, John" <j@d>` well enough for display.
    public static func parseAddressList(_ value: String) -> [EmailAddress] {
        var result: [EmailAddress] = []
        var depth = 0
        var current = ""
        var inQuotes = false
        for character in value {
            switch character {
            case "\"":
                inQuotes.toggle(); current.append(character)
            case "<" where !inQuotes:
                depth += 1; current.append(character)
            case ">" where !inQuotes:
                depth -= 1; current.append(character)
            case "," where !inQuotes && depth == 0:
                if let address = parseSingle(current) { result.append(address) }
                current = ""
            default:
                current.append(character)
            }
        }
        if let address = parseSingle(current) { result.append(address) }
        return result
    }

    private static func parseSingle(_ raw: String) -> EmailAddress? {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return nil }
        if let open = trimmed.lastIndex(of: "<"), let close = trimmed.lastIndex(of: ">"), open < close {
            let name = trimmed[..<open].trimmingCharacters(in: .whitespaces)
                .trimmingCharacters(in: CharacterSet(charactersIn: "\""))
            let address = trimmed[trimmed.index(after: open)..<close].trimmingCharacters(in: .whitespaces)
            guard address.contains("@") else { return nil }
            return EmailAddress(name: encodedWordDecode(String(name)), address: address)
        }
        guard trimmed.contains("@") else { return nil }
        return EmailAddress(address: trimmed)
    }

    // MARK: - Dates

    static func parseDate(_ value: String) -> Date? {
        let formats = [
            "EEE, d MMM yyyy HH:mm:ss Z",
            "d MMM yyyy HH:mm:ss Z",
            "EEE, d MMM yyyy HH:mm Z",
            "yyyy-MM-ddTHH:mm:ssZ"
        ]
        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: "en_US_POSIX")
        for format in formats {
            formatter.dateFormat = format
            if let date = formatter.date(from: value) { return date }
        }
        return nil
    }

    // MARK: - Encoded words

    /// `=?UTF-8?B?...?=` and `=?UTF-8?Q?...?=` from RFC 2047.
    public static func encodedWordDecode(_ value: String) -> String {
        guard value.contains("=?") else { return value }
        var output = value
        let pattern = #"=\?([^?]+)\?([BbQq])\?([^?]*)\?="#
        guard let regex = try? NSRegularExpression(pattern: pattern) else { return value }
        let range = NSRange(output.startIndex..., in: output)
        var replacements: [(Range<String.Index>, String)] = []
        for match in regex.matches(in: output, range: range) {
            guard let full = Range(match.range, in: output),
                  let charsetRange = Range(match.range(at: 1), in: output),
                  let modeRange = Range(match.range(at: 2), in: output),
                  let textRange = Range(match.range(at: 3), in: output) else { continue }
            let charset = String(output[charsetRange]).lowercased()
            let mode = String(output[modeRange]).uppercased()
            let payload = String(output[textRange])
            var decoded: String?
            if mode == "B", let data = Data(base64Encoded: payload) {
                decoded = decode(data, charset: charset)
            } else if mode == "Q" {
                let unescaped = payload.replacingOccurrences(of: "_", with: " ")
                decoded = decode(percentDecode(unescaped), charset: charset)
            }
            if let decoded { replacements.append((full, decoded)) }
        }
        for (range, replacement) in replacements.reversed() {
            output.replaceSubrange(range, with: replacement)
        }
        return output
    }

    private static func percentDecode(_ value: String) -> Data {
        var data = Data()
        var index = value.startIndex
        while index < value.endIndex {
            if value[index] == "=", value.distance(from: index, to: value.endIndex) >= 3 {
                let hex = String(value[value.index(after: index)...].prefix(2))
                if let byte = UInt8(hex, radix: 16) {
                    data.append(byte)
                    index = value.index(index, offsetBy: 3)
                    continue
                }
            }
            data.append(contentsOf: Array(String(value[index]).utf8))
            index = value.index(after: index)
        }
        return data
    }

    private static func decode(_ data: Data, charset: String) -> String? {
        switch charset {
        case "utf-8", "utf8": return String(data: data, encoding: .utf8)
        case "iso-8859-1", "latin1": return String(data: data, encoding: .isoLatin1)
        case "gb2312", "gbk", "gb18030", "big5", "shift_jis", "euc-jp", "euc-kr", "koi8-r":
            let cf = CFStringConvertIANACharSetNameToEncoding(charset as CFString)
            if cf != kCFStringEncodingInvalidId {
                let encoding = CFStringConvertEncodingToNSStringEncoding(cf)
                return String(data: data, encoding: String.Encoding(rawValue: encoding))
            }
            return String(data: data, encoding: .utf8)
        default: return String(data: data, encoding: .utf8)
        }
    }

    // MARK: - Body

    struct Extracted {
        var text: String?
        var html: String?
        var hasAttachments: Bool
    }

    static func extractBody(from data: Data, contentType: String?) -> Extracted {
        let lower = (contentType ?? "").lowercased()
        if lower.hasPrefix("multipart/") {
            let boundary = boundaryValue(in: lower)
            guard let boundary, let partition = splitMultipart(data, boundary: boundary) else {
                return Extracted(text: nil, html: nil, hasAttachments: lower.contains("attachment"))
            }
        var text: String?
            var html: String?
            var attachments = false
            for part in partition {
                let separator = part.range(of: Data("\r\n\r\n".utf8))
                let headerBytes = separator.map { part[..<$0.lowerBound] } ?? Data()
                let bodyBytes = separator.map { part[$0.upperBound...] } ?? part
                let partHeaders = parseFields(decodeHeaderBlock(headerBytes))
                let partType = (partHeaders["content-type"] ?? "").lowercased()
                let disposition = (partHeaders["content-disposition"] ?? "").lowercased()
                if partType.hasPrefix("multipart/") {
                    let nested = extractBody(from: Data(bodyBytes), contentType: partType)
                    if text == nil { text = nested.text }
                    if html == nil { html = nested.html }
                    attachments = attachments || nested.hasAttachments
                } else if disposition.contains("attachment") {
                    attachments = true
                } else if partType.hasPrefix("text/plain") && text == nil {
                    text = decodeTextPart(Data(bodyBytes), headers: partHeaders).trimmingCharacters(in: .whitespacesAndNewlines)
                } else if partType.hasPrefix("text/html") && html == nil {
                    html = decodeTextPart(Data(bodyBytes), headers: partHeaders).trimmingCharacters(in: .whitespacesAndNewlines)
                } else if !partType.isEmpty && !partType.hasPrefix("multipart/") && !partType.hasPrefix("text/") {
                    attachments = true
                }
            }
            return Extracted(text: text?.isEmpty == false ? text : nil,
                             html: html?.isEmpty == false ? html : nil,
                             hasAttachments: attachments)
        }

        if lower.hasPrefix("text/html") {
            return Extracted(text: nil, html: decodeTextPart(data, contentType: contentType).trimmingCharacters(in: .whitespacesAndNewlines), hasAttachments: false)
        }
        // Default: treat as text/plain.
        return Extracted(text: decodeTextPart(data, contentType: contentType).trimmingCharacters(in: .whitespacesAndNewlines),
                         html: nil, hasAttachments: lower.contains("attachment"))
    }

    static func boundaryValue(in contentType: String) -> String? {
        guard let range = contentType.range(of: "boundary=") else { return nil }
        var value = String(contentType[range.upperBound...]).trimmingCharacters(in: .whitespaces)
        if value.hasPrefix("\"") {
            value.removeFirst()
            if let closing = value.firstIndex(of: "\"") { value = String(value[..<closing]) }
        } else {
            value = value.split(separator: ";").first.map(String.init) ?? value
            value = value.trimmingCharacters(in: .whitespaces)
        }
        return value.isEmpty ? nil : value
    }

    static func splitMultipart(_ data: Data, boundary: String) -> [Data]? {
        let delimiter = Data("--\(boundary)".utf8)
        guard let first = data.range(of: delimiter) else { return nil }
        var parts: [Data] = []
        var cursor = first.upperBound
        while cursor < data.endIndex {
            guard let next = data.range(of: delimiter, in: cursor..<data.endIndex) else { break }
            var part = data[cursor..<next.lowerBound]
            if part.last == 0x0A { part = part.dropLast() }
            if part.last == 0x0D { part = part.dropLast() }
            // The closing delimiter is followed by "--".
            let afterNext = next.upperBound
            if afterNext < data.endIndex {
                let tail = data[afterNext...].prefix(2)
                if tail == Data("--".utf8) {
                    if !part.isEmpty { parts.append(Data(part)) }
                    break
                }
            }
            if !part.isEmpty { parts.append(Data(part)) }
            cursor = next.upperBound
        }
        return parts.isEmpty ? nil : parts
    }

    static func decodeTextPart(_ data: Data, headers: [String: String]? = nil, contentType: String? = nil) -> String {
        let type = contentType ?? headers?["content-type"] ?? ""
        let charset = charsetValue(in: type.lowercased()) ?? "utf-8"
        let transfer = (headers?["content-transfer-encoding"] ?? "").lowercased()
        var bytes = data
        if transfer.contains("base64") {
            let cleaned = String(data: data, encoding: .utf8)?
                .replacingOccurrences(of: "\r\n", with: "")
                .replacingOccurrences(of: "\n", with: "")
                .trimmingCharacters(in: .whitespaces)
            if let cleaned, let decoded = Data(base64Encoded: cleaned, options: .ignoreUnknownCharacters) {
                bytes = decoded
            }
        } else if transfer.contains("quoted-printable") {
            bytes = quotedPrintableDecode(data)
        }
        return decode(bytes, charset: charset) ?? String(decoding: bytes, as: UTF8.self)
    }

    static func charsetValue(in contentType: String) -> String? {
        guard let range = contentType.range(of: "charset=") else { return nil }
        var value = String(contentType[range.upperBound...]).trimmingCharacters(in: .whitespaces)
        if value.hasPrefix("\"") { value.removeFirst() }
        value = value.split(whereSeparator: { $0 == "\"" || $0 == ";" }).first.map(String.init) ?? value
        return value.isEmpty ? nil : value
    }

    static func quotedPrintableDecode(_ data: Data) -> Data {
        var output = Data()
        var index = data.startIndex
        while index < data.endIndex {
            if data[index] == 0x3D, data.index(index, offsetBy: 2, limitedBy: data.endIndex) != nil {
                let hex = String(data: data[data.index(after: index)...data.index(index, offsetBy: 2)], encoding: .utf8)
                if let hex, let byte = UInt8(hex, radix: 16) {
                    output.append(byte)
                    index = data.index(index, offsetBy: 3)
                    continue
                }
            }
            output.append(data[index])
            index = data.index(after: index)
        }
        return output
    }

    /// Very small HTML → text fallback for when only HTML is available.
    public static func stripHTML(_ html: String) -> String {
        var text = html
        text = removingBlocks(tag: "script", in: text)
        text = removingBlocks(tag: "style", in: text)
        text = text.replacingOccurrences(of: "<br[^>]*>", with: "\n", options: [.regularExpression, .caseInsensitive])
        text = text.replacingOccurrences(of: "</p>", with: "\n\n", options: [.caseInsensitive])
        text = text.replacingOccurrences(of: "<[^>]+>", with: "", options: .regularExpression)
        text = text.replacingOccurrences(of: "&nbsp;", with: " ")
        text = text.replacingOccurrences(of: "&amp;", with: "&")
        text = text.replacingOccurrences(of: "&lt;", with: "<")
        text = text.replacingOccurrences(of: "&gt;", with: ">")
        text = text.replacingOccurrences(of: "&quot;", with: "\"")
        text = text.replacingOccurrences(of: "&#39;", with: "'")
        text = text.replacingOccurrences(of: "\n{3,}", with: "\n\n", options: .regularExpression)
        return text.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    private static func removingBlocks(tag: String, in html: String) -> String {
        let pattern = "<\(tag)[^>]*>[\\s\\S]*?</\(tag)>"
        let regex = try? NSRegularExpression(pattern: pattern, options: [.caseInsensitive])
        let range = NSRange(html.startIndex..., in: html)
        return regex?.stringByReplacingMatches(in: html, range: range, withTemplate: "") ?? html
    }

    /// ~200-character list snippet.
    public static func snippet(from text: String?, html: String?) -> String? {
        let source = text ?? html.map(stripHTML)
        guard let source else { return nil }
        let collapsed = source
            .replacingOccurrences(of: "\n", with: " ")
            .replacingOccurrences(of: "\t", with: " ")
            .replacingOccurrences(of: "  ", with: " ")
            .trimmingCharacters(in: .whitespacesAndNewlines)
        return collapsed.count > 220 ? String(collapsed.prefix(220)) + "…" : collapsed
    }
}
