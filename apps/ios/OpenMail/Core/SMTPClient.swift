import Foundation

public actor SMTPClient {
    private var stream: MailStream?

    public init() {}

    public func verify(account: MailAccount, password: String, allowInsecureTLS: Bool = false) async throws {
        try await connect(account: account, password: password, allowInsecureTLS: allowInsecureTLS)
        _ = try await command("QUIT", expect: [221])
        stream?.close(); stream = nil
    }

    public func send(account: MailAccount, password: String, draft: EmailDraft, allowInsecureTLS: Bool = false) async throws {
        try await connect(account: account, password: password, allowInsecureTLS: allowInsecureTLS)
        defer { stream?.close(); stream = nil }
        _ = try await command("MAIL FROM:<\(sanitize(account.email))>", expect: [250])
        for recipient in draft.to + draft.cc {
            _ = try await command("RCPT TO:<\(sanitize(recipient.address))>", expect: [250, 251])
        }
        _ = try await command("DATA", expect: [354])
        let message = buildMessage(account: account, draft: draft)
        do {
            try await write(Data(message.utf8))
            _ = try await expect([250])
        } catch {
            throw OpenMailError.sendUnconfirmed
        }
        _ = try await command("QUIT", expect: [221])
    }

    private func connect(account: MailAccount, password: String, allowInsecureTLS: Bool) async throws {
        guard account.smtp.encryption == .ssl || account.smtp.encryption == .starttls else {
            throw OpenMailError.invalidInput("SMTP requires SSL/TLS or STARTTLS. Unencrypted connections are not supported.")
        }
        let stream = MailStream(host: account.smtp.host, port: account.smtp.port, encryption: account.smtp.encryption, allowInsecureTLS: allowInsecureTLS)
        self.stream = stream
        do {
            try await stream.connect()
            _ = try await expect([220])
            _ = try await command("EHLO openmail.local", expect: [250])
            if account.smtp.encryption == .starttls {
                _ = try await command("STARTTLS", expect: [220])
                try await stream.upgradeToTLS()
                _ = try await command("EHLO openmail.local", expect: [250])
            }
            let payload = Data("\0".utf8) + Data("\(account.loginUser)\0\(password)".utf8)
            _ = try await command("AUTH PLAIN \(payload.base64EncodedString())", expect: [235])
        } catch {
            stream.close(); self.stream = nil
            if let openMail = error as? OpenMailError { throw openMail }
            throw OpenMailError.connection((error as NSError).localizedDescription)
        }
    }

    private func command(_ text: String, expect codes: [Int]) async throws -> String {
        try await write(Data("\(text)\r\n".utf8))
        return try await expect(codes)
    }

    private func write(_ data: Data) async throws {
        guard let stream else { throw OpenMailError.connection("not connected") }
        try await stream.write(data)
    }

    private func expect(_ codes: [Int]) async throws -> String {
        guard let stream else { throw OpenMailError.connection("not connected") }
        while true {
            let line = try await stream.readLine()
            if line.count >= 3, let code = Int(line.prefix(3)), codes.contains(code) {
                return line
            }
            if line.count >= 3, let code = Int(line.prefix(3)), (400...599).contains(code) {
                if code == 535 || code == 530 { throw OpenMailError.authentication(line) }
                throw OpenMailError.protocolError(line)
            }
        }
    }

    private func sanitize(_ value: String) -> String {
        let firstLine = value.components(separatedBy: .newlines).first ?? ""
        if let open = firstLine.lastIndex(of: "<"), let close = firstLine.lastIndex(of: ">"), open < close {
            return String(firstLine[firstLine.index(after: open)..<close])
        }
        return firstLine.trimmingCharacters(in: .whitespaces)
    }

    /// Builds the RFC 5322 payload. Internal (not private) so tests can assert
    /// header injection defenses without opening a network connection.
    func buildMessage(account: MailAccount, draft: EmailDraft) -> String {
        var headers: [String] = []
        headers.append("From: \(sanitize(account.email))")
        headers.append("To: \(draft.to.map { formatAddress($0) }.joined(separator: ", "))")
        if !draft.cc.isEmpty { headers.append("Cc: \(draft.cc.map { formatAddress($0) }.joined(separator: ", "))") }
        headers.append("Subject: \(MimeEncoder.encodedHeader(draft.subject))")
        headers.append("Date: \(MimeEncoder.rfc1123Date())")
        headers.append("Message-ID: <\(messageId(for: draft))>")
        headers.append("MIME-Version: 1.0")
        if let reply = draft.inReplyToMessageId.map(sanitizeHeaderValue), !reply.isEmpty {
            headers.append("In-Reply-To: <\(reply)>")
            headers.append("References: <\(reply)>")
        }
        headers.append("Content-Type: text/plain; charset=utf-8")
        headers.append("Content-Transfer-Encoding: 8bit")
        let body = (draft.bodyHtml.map(MimeParser.stripHTML) ?? draft.bodyText)
            .replacingOccurrences(of: "\r\n", with: "\n")
            .replacingOccurrences(of: "\n", with: "\r\n")
        let stuffed = body.split(separator: "\n", omittingEmptySubsequences: false).map { line -> String in
            let value = String(line)
            return value.hasPrefix(".") ? "." + value : value
        }.joined(separator: "\r\n")
        return headers.joined(separator: "\r\n") + "\r\n\r\n" + stuffed + "\r\n.\r\n"
    }

    /// Deterministic Message-ID derived from the persisted submit id so an
    /// interrupted delivery can be matched against the Sent folder and a retry
    /// of the same submission cannot create a second distinct message id.
    private func messageId(for draft: EmailDraft) -> String {
        let raw = draft.submitId ?? "\(draft.id)-\(draft.revision)"
        let allowed = raw.lowercased().filter { $0.isASCII && ($0.isLetter || $0.isNumber || $0 == "-" || $0 == ".") }
        let bounded = String(allowed.prefix(120))
        return "\(bounded.isEmpty ? "openmail-draft" : bounded)@openmail.local"
    }

    private func sanitizeHeaderValue(_ value: String) -> String {
        let firstLine = value.components(separatedBy: .newlines).first ?? ""
        return firstLine
            .replacingOccurrences(of: "<", with: "")
            .replacingOccurrences(of: ">", with: "")
            .trimmingCharacters(in: .whitespaces)
    }

    private func formatAddress(_ address: EmailAddress) -> String {
        let bare = sanitize(address.address)
        guard let name = address.name else { return bare }
        let singleLine = (name.components(separatedBy: .newlines).first ?? "")
            .trimmingCharacters(in: .whitespaces)
        guard !singleLine.isEmpty else { return bare }
        let escaped = singleLine
            .replacingOccurrences(of: "\\", with: "\\\\")
            .replacingOccurrences(of: "\"", with: "\\\"")
        return "\"\(MimeEncoder.encodedHeader(escaped))\" <\(bare)>"
    }
}

public enum MimeEncoder {
    public static func encodedHeader(_ value: String) -> String {
        let clean = value
            .replacingOccurrences(of: "\r", with: " ")
            .replacingOccurrences(of: "\n", with: " ")
        guard clean.unicodeScalars.contains(where: { $0.value > 127 }) else { return clean }
        return "=?UTF-8?B?\(Data(clean.utf8).base64EncodedString())?="
    }

    public static func rfc1123Date(_ date: Date = Date()) -> String {
        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.dateFormat = "EEE, d MMM yyyy HH:mm:ss Z"
        formatter.timeZone = TimeZone(secondsFromGMT: 0)
        return formatter.string(from: date)
    }
}
