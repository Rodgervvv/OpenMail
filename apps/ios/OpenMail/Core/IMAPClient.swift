import Foundation

public struct MailboxInfo: Sendable {
    public let exists: Int
    public let uidValidity: Int64
}

public struct IMAPFetchedMessage: Sendable {
    public let uid: Int64
    public let flags: [String]
    public let parsed: ParsedMessage
    public let bodyFetched: Bool
}

public actor IMAPClient {
    private struct ResponseLine: Sendable {
        let line: String
        let literal: Data?
    }

    private var stream: MailStream?
    private var tagNumber = 0

    public init() {}

    public func connect(account: MailAccount, password: String, allowInsecureTLS: Bool = false) async throws {
        guard account.imap.encryption == .ssl || account.imap.encryption == .starttls else {
            throw OpenMailError.invalidInput("IMAP requires SSL/TLS or STARTTLS. Unencrypted connections are not supported.")
        }
        let stream = MailStream(host: account.imap.host, port: account.imap.port, encryption: account.imap.encryption, allowInsecureTLS: allowInsecureTLS)
        self.stream = stream
        do {
            try await stream.connect()
            let greeting = try await stream.readLine()
            guard greeting.uppercased().hasPrefix("* OK") else { throw OpenMailError.protocolError(greeting) }
            if account.imap.encryption == .starttls {
                _ = try await command("STARTTLS")
                try await stream.upgradeToTLS()
            }
            let capabilities = try await command("CAPABILITY").map(\.line).joined(separator: "\n").uppercased()
            try await login(user: account.loginUser, password: password)
            if capabilities.contains(" ID ") || capabilities.contains("ID ") {
                _ = try? await command("ID (\"name\" \"OpenMail\" \"version\" \"3.0\" \"vendor\" \"OpenMail\")")
            }
        } catch {
            stream.close()
            self.stream = nil
            throw mapError(error)
        }
    }

    public func close() async {
        _ = try? await command("LOGOUT")
        stream?.close()
        stream = nil
    }

    public func verify(account: MailAccount, password: String, allowInsecureTLS: Bool = false) async throws {
        try await connect(account: account, password: password, allowInsecureTLS: allowInsecureTLS)
        _ = try await selectFolder(.inbox)
        await close()
    }

    public func selectFolder(_ folder: MessageFolder) async throws -> MailboxInfo? {
        let candidates: [String]
        switch folder {
        case .inbox: candidates = ["INBOX"]
        case .sent: candidates = ["Sent", "Sent Messages", "已发送", "Sent Items"]
        case .drafts: candidates = ["Drafts", "草稿箱", "Draft"]
        }
        for name in candidates {
            do {
                let responses = try await command("SELECT \(quote(name))")
                var exists = 0
                var uidValidity: Int64 = 0
                for response in responses {
                    let upper = response.line.uppercased()
                    if upper.hasPrefix("* ") && upper.contains("EXISTS") {
                        let parts = response.line.split(separator: " ")
                        if parts.count >= 3, let count = Int(parts[1]) { exists = count }
                    }
                    if let range = upper.range(of: "UIDVALIDITY") {
                        let tail = response.line[response.line.index(response.line.startIndex, offsetBy: response.line.distance(from: response.line.startIndex, to: range.upperBound))...]
                        let digits = tail.drop(while: { !$0.isNumber }).prefix(while: { $0.isNumber })
                        if let value = Int64(digits) { uidValidity = value }
                    }
                }
                return MailboxInfo(exists: exists, uidValidity: uidValidity)
            } catch {
                if folder == .inbox { throw error }
            }
        }
        return nil
    }

    public func fetchMessages(account: MailAccount, folder: MessageFolder, limit: Int = 30) async throws -> (info: MailboxInfo?, messages: [MailMessage]) {
        guard let info = try await selectFolder(folder) else { return (nil, []) }
        let uids = try await searchUids().suffix(max(0, limit))
        guard !uids.isEmpty else { return (info, []) }
        let set = uids.map(String.init).joined(separator: ",")
        let responses = try await command("UID FETCH \(set) (UID FLAGS INTERNALDATE BODY.PEEK[])")
        var messages: [MailMessage] = []
        for response in responses {
            guard let uid = firstNumber(after: "UID", in: response.line), let literal = response.literal else { continue }
            let parsed = MimeParser.parse(literal)
            let flags = flags(in: response.line)
            let date = parsed.dateMs > 0 ? parsed.dateMs : parseInternalDate(response.line) ?? Int64(Date().timeIntervalSince1970 * 1000)
            let text = parsed.text ?? parsed.html.map(MimeParser.stripHTML)
            let code = MimeParser.extractVerificationCode((parsed.subject ?? "") + "\n" + (text ?? ""))
            let message = MailMessage(
                accountId: account.id, folder: folder, uidValidity: info.uidValidity, uid: uid,
                messageId: parsed.messageId, subject: parsed.subject, from: parsed.from, to: parsed.to, cc: parsed.cc,
                dateMs: date, seen: flags.contains("\\Seen"), flagged: flags.contains("\\Flagged"),
                snippet: text.map { String($0.prefix(240)) }, bodyText: parsed.text, bodyHtml: parsed.html,
                hasAttachments: parsed.hasAttachments, verificationCode: code
            )
            messages.append(message)
        }
        return (info, messages)
    }

    public func fetchMessage(account: MailAccount, folder: MessageFolder, uid: Int64) async throws -> MailMessage? {
        guard let info = try await selectFolder(folder) else { return nil }
        let responses = try await command("UID FETCH \(uid) (UID FLAGS INTERNALDATE BODY.PEEK[])")
        guard let response = responses.first(where: { firstNumber(after: "UID", in: $0.line) == uid }), let literal = response.literal else { return nil }
        let parsed = MimeParser.parse(literal)
        let flags = flags(in: response.line)
        let date = parsed.dateMs > 0 ? parsed.dateMs : parseInternalDate(response.line) ?? 0
        let text = parsed.text ?? parsed.html.map(MimeParser.stripHTML)
        return MailMessage(accountId: account.id, folder: folder, uidValidity: info.uidValidity, uid: uid, messageId: parsed.messageId, subject: parsed.subject, from: parsed.from, to: parsed.to, cc: parsed.cc, dateMs: date, seen: flags.contains("\\Seen"), flagged: flags.contains("\\Flagged"), snippet: text.map { String($0.prefix(240)) }, bodyText: parsed.text, bodyHtml: parsed.html, hasAttachments: parsed.hasAttachments, verificationCode: MimeParser.extractVerificationCode((parsed.subject ?? "") + "\n" + (text ?? "")))
    }

    public func setSeen(uid: Int64, seen: Bool) async throws {
        _ = try await command("UID STORE \(uid) \(seen ? "+" : "-")FLAGS.SILENT (\\Seen)")
    }

    public func setFlagged(uid: Int64, flagged: Bool) async throws {
        _ = try await command("UID STORE \(uid) \(flagged ? "+" : "-")FLAGS.SILENT (\\Flagged)")
    }

    public func move(uid: Int64, to target: String) async throws {
        do {
            _ = try await command("UID MOVE \(uid) \(quote(target))")
        } catch {
            _ = try await command("UID COPY \(uid) \(quote(target))")
            _ = try await command("UID STORE \(uid) +FLAGS.SILENT (\\Deleted)")
            _ = try await command("EXPUNGE")
        }
    }

    private func searchUids() async throws -> [Int64] {
        let responses = try await command("UID SEARCH ALL")
        for response in responses where response.line.uppercased().hasPrefix("* SEARCH") {
            return response.line.split(separator: " ").dropFirst(2).compactMap { Int64($0) }
        }
        return []
    }

    private func login(user: String, password: String) async throws {
        do {
            _ = try await command("LOGIN \(quote(user)) \(quote(password))")
        } catch {
            throw OpenMailError.authentication(error.localizedDescription)
        }
    }

    private func command(_ text: String) async throws -> [ResponseLine] {
        guard let stream else { throw OpenMailError.connection("not connected") }
        tagNumber += 1
        let tag = "A\(tagNumber)"
        try await stream.write(Data("\(tag) \(text)\r\n".utf8))
        var responses: [ResponseLine] = []
        while true {
            let line = try await stream.readLine()
            if line.hasPrefix("\(tag) ") {
                let status = String(line.dropFirst(tag.count + 1))
                guard status.uppercased().hasPrefix("OK") else { throw OpenMailError.protocolError(line) }
                return responses
            }
            var literal: Data?
            if let size = literalSize(in: line) { literal = try await stream.readExact(size) }
            responses.append(ResponseLine(line: line, literal: literal))
        }
    }

    private func literalSize(in line: String) -> Int? {
        guard let open = line.lastIndex(of: "{"), let close = line.lastIndex(of: "}"), open < close else { return nil }
        return Int(line[line.index(after: open)..<close])
    }

    private func quote(_ value: String) -> String {
        "\"" + value.replacingOccurrences(of: "\\", with: "\\\\").replacingOccurrences(of: "\"", with: "\\\"") + "\""
    }

    private func firstNumber(after keyword: String, in line: String) -> Int64? {
        guard let regex = try? NSRegularExpression(pattern: "(?i)\\b\(keyword)\\s+(\\d+)"), let match = regex.firstMatch(in: line, range: NSRange(line.startIndex..., in: line)), let range = Range(match.range(at: 1), in: line) else { return nil }
        return Int64(line[range])
    }

    private func flags(in line: String) -> Set<String> {
        guard let regex = try? NSRegularExpression(pattern: "(?i)FLAGS\\s*\\(([^)]*)\\)"), let match = regex.firstMatch(in: line, range: NSRange(line.startIndex..., in: line)), let range = Range(match.range(at: 1), in: line) else { return [] }
        return Set(line[range].split(separator: " ").map(String.init))
    }

    private func parseInternalDate(_ line: String) -> Int64? {
        guard let regex = try? NSRegularExpression(pattern: "INTERNALDATE\\s+\"([^\"]+)\""), let match = regex.firstMatch(in: line, range: NSRange(line.startIndex..., in: line)), let range = Range(match.range(at: 1), in: line) else { return nil }
        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.dateFormat = "d-MMM-yyyy HH:mm:ss Z"
        return formatter.date(from: String(line[range])).map { Int64($0.timeIntervalSince1970 * 1000) }
    }

    private func mapError(_ error: Error) -> Error {
        if let openMail = error as? OpenMailError { return openMail }
        let message = (error as NSError).localizedDescription.lowercased()
        if message.contains("auth") || message.contains("login") || message.contains("password") { return OpenMailError.authentication(message) }
        return OpenMailError.connection(message)
    }
}
