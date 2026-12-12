import Foundation
import SQLite3

/// Account, message, category and preference persistence. One instance owns
/// the database; the sync engine and the UI both go through it.
@MainActor
public final class MailStore {
    public let database: Database

    public init(database: Database) {
        self.database = database
    }

    public static func defaultURL() -> URL {
        let base = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
        return base.appendingPathComponent("OpenMailNative", isDirectory: true)
            .appendingPathComponent("mail.sqlite")
    }

    // MARK: - Accounts

    public func accounts() throws -> [MailAccount] {
        let statement = try database.prepare("""
            SELECT id, display_name, email, username, provider_id,
                   imap_host, imap_port, imap_enc, smtp_host, smtp_port, smtp_enc, created_at
            FROM accounts ORDER BY created_at
            """)
        defer { sqlite3_finalize(statement) }
        var result: [MailAccount] = []
        while database.step(statement) {
            guard let id = database.string(statement, 0).flatMap(UUID.init(uuidString:)) else { continue }
            result.append(MailAccount(
                id: id,
                displayName: database.string(statement, 1) ?? "",
                email: database.string(statement, 2) ?? "",
                username: database.string(statement, 3) ?? "",
                providerId: database.string(statement, 4) ?? "custom",
                imap: ServerEndpoint(
                    host: database.string(statement, 5) ?? "",
                    port: database.int(statement, 6),
                    encryption: MailEncryption(rawValue: database.string(statement, 7) ?? "ssl") ?? .ssl
                ),
                smtp: ServerEndpoint(
                    host: database.string(statement, 8) ?? "",
                    port: database.int(statement, 9),
                    encryption: MailEncryption(rawValue: database.string(statement, 10) ?? "ssl") ?? .ssl
                ),
                createdAt: sqlite3_column_double(statement, 11)
            ))
        }
        return result
    }

    public func save(account: MailAccount) throws {
        try database.run("""
            INSERT INTO accounts (id, display_name, email, username, provider_id,
                                  imap_host, imap_port, imap_enc, smtp_host, smtp_port, smtp_enc, created_at)
            VALUES (?,?,?,?,?,?,?,?,?,?,?,?)
            ON CONFLICT(id) DO UPDATE SET
                display_name=excluded.display_name, email=excluded.email, username=excluded.username,
                provider_id=excluded.provider_id, imap_host=excluded.imap_host, imap_port=excluded.imap_port,
                imap_enc=excluded.imap_enc, smtp_host=excluded.smtp_host, smtp_port=excluded.smtp_port,
                smtp_enc=excluded.smtp_enc
            """, [
            account.id.uuidString, account.displayName, account.email, account.username,
            account.providerId,
            account.imap.host, account.imap.port, account.imap.encryption.rawValue,
            account.smtp.host, account.smtp.port, account.smtp.encryption.rawValue,
            account.createdAt
        ])
    }

    public func delete(accountId: UUID) throws {
        try database.run("DELETE FROM messages WHERE account_id = ?", [accountId.uuidString])
        try database.run("DELETE FROM sync_state WHERE account_id = ?", [accountId.uuidString])
        try database.run("DELETE FROM accounts WHERE id = ?", [accountId.uuidString])
    }

    // MARK: - Sync state

    public struct SyncState {
        public var uidValidity: UInt32
        public var lastUid: UInt32
        public var lastSync: TimeInterval
    }

    public func syncState(accountId: UUID) throws -> SyncState? {
        let statement = try database.prepare(
            "SELECT uid_validity, last_uid, last_sync FROM sync_state WHERE account_id = ?"
        )
        defer { sqlite3_finalize(statement) }
        try database.bind(statement, [accountId.uuidString])
        guard database.step(statement) else { return nil }
        return SyncState(
            uidValidity: UInt32(database.int(statement, 0)),
            lastUid: UInt32(database.int(statement, 1)),
            lastSync: sqlite3_column_double(statement, 2)
        )
    }

    public func setSyncState(accountId: UUID, state: SyncState) throws {
        try database.run("""
            INSERT INTO sync_state (account_id, uid_validity, last_uid, last_sync) VALUES (?,?,?,?)
            ON CONFLICT(account_id) DO UPDATE SET
                uid_validity=excluded.uid_validity, last_uid=excluded.last_uid, last_sync=excluded.last_sync
            """, [accountId.uuidString, Int(state.uidValidity), Int(state.lastUid), state.lastSync])
    }

    // MARK: - Messages

    public func messages(accountId: UUID? = nil, limit: Int = 500) throws -> [MailMessage] {
        var sql = """
            SELECT account_id, uid, uid_validity, message_id, subject, from_name, from_address,
                   to_json, cc_json, date, seen, flagged, snippet, category_id, ai_summary,
                   ai_priority, ai_needs_reply, has_attachments
            FROM messages
            """
        if accountId != nil { sql += " WHERE account_id = ?" }
        sql += " ORDER BY date DESC LIMIT ?"

        let statement = try database.prepare(sql)
        defer { sqlite3_finalize(statement) }
        var values: [Any?] = []
        if let accountId { values.append(accountId.uuidString) }
        values.append(limit)
        try database.bind(statement, values)

        var result: [MailMessage] = []
        while database.step(statement) {
            result.append(message(from: statement))
        }
        return result
    }

    public func messageBody(accountId: UUID, uidValidity: UInt32, uid: UInt32) throws -> (html: String?, text: String?) {
        let statement = try database.prepare("""
            SELECT html_body, text_body FROM messages
            WHERE account_id = ? AND uid_validity = ? AND uid = ?
            """)
        defer { sqlite3_finalize(statement) }
        try database.bind(statement, [accountId.uuidString, Int(uidValidity), Int(uid)])
        guard database.step(statement) else { return (nil, nil) }
        return (database.string(statement, 0), database.string(statement, 1))
    }

    public func upsert(messages items: [MailMessage]) throws {
        let statement = try database.prepare("""
            INSERT INTO messages (account_id, uid, uid_validity, message_id, subject,
                from_name, from_address, to_json, cc_json, date, seen, flagged, snippet,
                category_id, ai_summary, ai_priority, ai_needs_reply, html_body, text_body, has_attachments)
            VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
            ON CONFLICT(account_id, uid_validity, uid) DO UPDATE SET
                message_id=excluded.message_id, subject=excluded.subject,
                from_name=excluded.from_name, from_address=excluded.from_address,
                to_json=excluded.to_json, cc_json=excluded.cc_json, date=excluded.date,
                seen=excluded.seen, flagged=excluded.flagged, snippet=excluded.snippet,
                html_body=COALESCE(excluded.html_body, messages.html_body),
                text_body=COALESCE(excluded.text_body, messages.text_body),
                has_attachments=excluded.has_attachments
            """)
        defer { sqlite3_finalize(statement) }

        let encoder = JSONEncoder()
        for message in items {
            sqlite3_reset(statement)
            sqlite3_clear_bindings(statement)
            let toJSON = (try? encoder.encode(message.to)).flatMap { String(data: $0, encoding: .utf8) }
            let ccJSON = (try? encoder.encode(message.cc)).flatMap { String(data: $0, encoding: .utf8) }
            try database.bind(statement, [
                message.accountId.uuidString, Int(message.uid), Int(message.uidValidity),
                message.messageId, message.subject,
                message.from?.name, message.from?.address,
                toJSON ?? "[]", ccJSON ?? "[]",
                message.date, message.seen, message.flagged, message.snippet,
                message.categoryId?.uuidString, message.aiSummary, message.aiPriority?.rawValue,
                message.aiNeedsReply, message.htmlBody, message.textBody, message.hasAttachments
            ])
            guard sqlite3_step(statement) == SQLITE_DONE else {
                throw Database.Failure.statement(String(cString: sqlite3_errmsg(database.handleForError)))
            }
        }
    }

    public func updateFlags(accountId: UUID, uidValidity: UInt32, uid: UInt32, seen: Bool?, flagged: Bool?) throws {
        var clauses: [String] = []
        var values: [Any?] = []
        if let seen { clauses.append("seen = ?"); values.append(seen) }
        if let flagged { clauses.append("flagged = ?"); values.append(flagged) }
        guard !clauses.isEmpty else { return }
        values.append(accountId.uuidString)
        values.append(Int(uidValidity))
        values.append(Int(uid))
        try database.run("""
            UPDATE messages SET \(clauses.joined(separator: ", "))
            WHERE account_id = ? AND uid_validity = ? AND uid = ?
            """, values)
    }

    public func setCategory(accountId: UUID, uidValidity: UInt32, uid: UInt32,
                            categoryId: UUID?, summary: String?, priority: AiPriority?,
                            needsReply: Bool = false) throws {
        try database.run("""
            UPDATE messages SET category_id = ?, ai_summary = ?, ai_priority = ?, ai_needs_reply = ?
            WHERE account_id = ? AND uid_validity = ? AND uid = ?
            """, [categoryId?.uuidString, summary, priority?.rawValue, needsReply,
                  accountId.uuidString, Int(uidValidity), Int(uid)])
    }

    public func deleteMessage(accountId: UUID, uidValidity: UInt32, uid: UInt32) throws {
        try database.run("DELETE FROM messages WHERE account_id = ? AND uid_validity = ? AND uid = ?",
                         [accountId.uuidString, Int(uidValidity), Int(uid)])
    }

    /// Additive migration for databases created before the reply verdict existed.
    public func ensureSchema() throws {
        let columns = (try? database.prepare("PRAGMA table_info(messages)"))
            .map { statement -> Set<String> in
                var names = Set<String>()
                while database.step(statement) { if let name = database.string(statement, 1) { names.insert(name) } }
                sqlite3_finalize(statement)
                return names
            } ?? []
        if !columns.isEmpty, !columns.contains("ai_needs_reply") {
            try database.run("ALTER TABLE messages ADD COLUMN ai_needs_reply INTEGER NOT NULL DEFAULT 0")
        }
    }

    private func message(from statement: OpaquePointer) -> MailMessage {
        let decoder = JSONDecoder()
        let toData = (database.string(statement, 7) ?? "[]").data(using: .utf8)
        let ccData = (database.string(statement, 8) ?? "[]").data(using: .utf8)
        let from = database.string(statement, 6).map {
            EmailAddress(name: database.string(statement, 5), address: $0)
        }
        return MailMessage(
            accountId: UUID(uuidString: database.string(statement, 0) ?? "") ?? UUID(),
            uid: UInt32(database.int(statement, 1)),
            uidValidity: UInt32(database.int(statement, 2)),
            messageId: database.string(statement, 3),
            subject: database.string(statement, 4),
            from: from,
            to: toData.flatMap { try? decoder.decode([EmailAddress].self, from: $0) } ?? [],
            cc: ccData.flatMap { try? decoder.decode([EmailAddress].self, from: $0) } ?? [],
            // Stored as epoch milliseconds, which is what MailMessage.date is.
            date: sqlite3_column_double(statement, 9),
            seen: database.int(statement, 10) != 0,
            flagged: database.int(statement, 11) != 0,
            snippet: database.string(statement, 12),
            categoryId: database.string(statement, 13).flatMap(UUID.init(uuidString:)),
            aiSummary: database.string(statement, 14),
            aiPriority: database.string(statement, 15).flatMap(AiPriority.init(rawValue:)),
            aiNeedsReply: database.int(statement, 16) != 0,
            hasAttachments: database.int(statement, 17) != 0
        )
    }

    // MARK: - Categories

    public func categories() throws -> [MailCategory] {
        let statement = try database.prepare("""
            SELECT id, name, prompt, color, symbol, action, sort_index
            FROM categories ORDER BY sort_index, name
            """)
        defer { sqlite3_finalize(statement) }
        var result: [MailCategory] = []
        while database.step(statement) {
            guard let id = database.string(statement, 0).flatMap(UUID.init(uuidString:)) else { continue }
            result.append(MailCategory(
                id: id,
                name: database.string(statement, 1) ?? "",
                prompt: database.string(statement, 2) ?? "",
                colorHex: database.string(statement, 3) ?? "#5B7FFF",
                symbol: database.string(statement, 4) ?? "tag",
                action: MailCategory.Action(rawValue: database.string(statement, 5) ?? "none") ?? .none,
                sortIndex: database.int(statement, 6)
            ))
        }
        return result
    }

    public func save(category: MailCategory) throws {
        try database.run("""
            INSERT INTO categories (id, name, prompt, color, symbol, action, sort_index)
            VALUES (?,?,?,?,?,?,?)
            ON CONFLICT(id) DO UPDATE SET
                name=excluded.name, prompt=excluded.prompt, color=excluded.color,
                symbol=excluded.symbol, action=excluded.action, sort_index=excluded.sort_index
            """, [category.id.uuidString, category.name, category.prompt, category.colorHex,
                  category.symbol, category.action.rawValue, category.sortIndex])
    }

    public func delete(categoryId: UUID) throws {
        try database.run("UPDATE messages SET category_id = NULL WHERE category_id = ?", [categoryId.uuidString])
        try database.run("DELETE FROM categories WHERE id = ?", [categoryId.uuidString])
    }

    // MARK: - Preferences

    public func preferences() -> AppPreferences {
        guard let data = (try? database.prepare("SELECT value FROM preferences WHERE key = 'app'"))
            .flatMap({ statement -> Data? in
                defer { sqlite3_finalize(statement) }
                guard database.step(statement), let json = database.string(statement, 0) else { return nil }
                return json.data(using: .utf8)
            }) else { return AppPreferences() }
        return (try? JSONDecoder().decode(AppPreferences.self, from: data)) ?? AppPreferences()
    }

    public func save(preferences: AppPreferences) throws {
        let data = try JSONEncoder().encode(preferences)
        let json = String(data: data, encoding: .utf8) ?? "{}"
        try database.run("""
            INSERT INTO preferences (key, value) VALUES ('app', ?)
            ON CONFLICT(key) DO UPDATE SET value = excluded.value
            """, [json])
    }

    // MARK: - AI usage

    public struct AiUsage: Sendable {
        public var prompt: Int
        public var completion: Int
        public var count: Int
    }

    public func recordUsage(kind: String, prompt: Int, completion: Int) throws {
        try database.run("INSERT INTO ai_usage (kind, prompt_tokens, completion_tokens, at) VALUES (?,?,?,?)",
                         [kind, prompt, completion, Date().timeIntervalSince1970])
    }

    public func usage() throws -> AiUsage {
        let statement = try database.prepare(
            "SELECT COALESCE(SUM(prompt_tokens),0), COALESCE(SUM(completion_tokens),0), COUNT(*) FROM ai_usage")
        defer { sqlite3_finalize(statement) }
        guard database.step(statement) else { return AiUsage(prompt: 0, completion: 0, count: 0) }
        return AiUsage(prompt: database.int(statement, 0), completion: database.int(statement, 1),
                       count: database.int(statement, 2))
    }
}
