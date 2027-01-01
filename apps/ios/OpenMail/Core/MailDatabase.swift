import Foundation
import SQLite3

private let sqliteTransient = unsafeBitCast(-1, to: sqlite3_destructor_type.self)

private enum SQLValue {
    case text(String)
    case int(Int64)
    case null
}

public final class MailDatabase: @unchecked Sendable {
    private var db: OpaquePointer?
    private let lock = NSLock()

    public init(path: String) throws {
        if sqlite3_open_v2(path, &db, SQLITE_OPEN_READWRITE | SQLITE_OPEN_CREATE | SQLITE_OPEN_FULLMUTEX, nil) != SQLITE_OK {
            let message = db.map { String(cString: sqlite3_errmsg($0)) } ?? "unable to open database"
            throw OpenMailError.storage(message)
        }
        try migrate()
    }

    deinit { if let db { sqlite3_close_v2(db) } }

    public func close() {
        lock.lock()
        defer { lock.unlock() }
        if let db {
            sqlite3_close_v2(db)
            self.db = nil
        }
    }

    private func migrate() throws {
        try executeScript("""
        CREATE TABLE IF NOT EXISTS accounts (
          id TEXT PRIMARY KEY, display_name TEXT NOT NULL, email TEXT NOT NULL, username TEXT NOT NULL,
          provider_id TEXT NOT NULL, imap_host TEXT NOT NULL, imap_port INTEGER NOT NULL, imap_encryption TEXT NOT NULL,
          smtp_host TEXT NOT NULL, smtp_port INTEGER NOT NULL, smtp_encryption TEXT NOT NULL, created_at INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS messages (
          account_id TEXT NOT NULL, folder TEXT NOT NULL, uid_validity INTEGER NOT NULL, uid INTEGER NOT NULL,
          message_id TEXT, subject TEXT, from_name TEXT, from_address TEXT, to_json TEXT NOT NULL, cc_json TEXT NOT NULL,
          date_ms INTEGER NOT NULL, seen INTEGER NOT NULL, flagged INTEGER NOT NULL, snippet TEXT, body_text TEXT, body_html TEXT,
          has_attachments INTEGER NOT NULL, category_id TEXT, ai_summary TEXT, ai_priority TEXT, ai_needs_reply INTEGER NOT NULL,
          completed_at INTEGER, archived_at INTEGER, verification_code TEXT, verification_platform TEXT, verification_expires_at INTEGER,
          PRIMARY KEY(account_id, folder, uid_validity, uid)
        );
        CREATE INDEX IF NOT EXISTS idx_messages_account_date ON messages(account_id, date_ms DESC);
        CREATE TABLE IF NOT EXISTS categories (
          id TEXT PRIMARY KEY, name TEXT NOT NULL, instructions TEXT NOT NULL, action TEXT NOT NULL,
          icon TEXT NOT NULL, count_mode TEXT NOT NULL, position INTEGER NOT NULL, updated_at INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS drafts (
          id TEXT PRIMARY KEY, account_id TEXT NOT NULL, to_json TEXT NOT NULL, cc_json TEXT NOT NULL,
          subject TEXT NOT NULL, body_text TEXT NOT NULL, body_html TEXT, in_reply_to TEXT,
          revision INTEGER NOT NULL, updated_at INTEGER NOT NULL, status TEXT NOT NULL, submit_id TEXT
        );
        CREATE TABLE IF NOT EXISTS board_actions (
          board_id TEXT NOT NULL, account_id TEXT NOT NULL, folder TEXT NOT NULL, uid_validity INTEGER NOT NULL, uid INTEGER NOT NULL,
          action TEXT NOT NULL, updated_at INTEGER NOT NULL,
          PRIMARY KEY(board_id, account_id, folder, uid_validity, uid)
        );
        CREATE TABLE IF NOT EXISTS sync_records (
          key TEXT PRIMARY KEY, updated_at INTEGER NOT NULL, deleted_at INTEGER, value_json TEXT
        );
        CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value_json TEXT NOT NULL);
        """)
    }

    private func executeScript(_ sql: String) throws {
        guard let db else { throw OpenMailError.storage("database is closed") }
        var error: UnsafeMutablePointer<CChar>?
        if sqlite3_exec(db, sql, nil, nil, &error) != SQLITE_OK {
            let message = error.map { String(cString: $0) } ?? String(cString: sqlite3_errmsg(db))
            sqlite3_free(error)
            throw OpenMailError.storage(message)
        }
    }

    private func execute(_ sql: String, _ values: [SQLValue] = []) throws {
        guard let db else { throw OpenMailError.storage("database is closed") }
        var statement: OpaquePointer?
        guard sqlite3_prepare_v2(db, sql, -1, &statement, nil) == SQLITE_OK, let statement else {
            throw OpenMailError.storage(String(cString: sqlite3_errmsg(db)))
        }
        defer { sqlite3_finalize(statement) }
        for (index, value) in values.enumerated() { try bind(value, to: statement, at: Int32(index + 1)) }
        guard sqlite3_step(statement) == SQLITE_DONE else {
            throw OpenMailError.storage(String(cString: sqlite3_errmsg(db)))
        }
    }

    private func query(_ sql: String, _ values: [SQLValue] = []) throws -> [[String: SQLValue]] {
        guard let db else { throw OpenMailError.storage("database is closed") }
        var statement: OpaquePointer?
        guard sqlite3_prepare_v2(db, sql, -1, &statement, nil) == SQLITE_OK, let statement else {
            throw OpenMailError.storage(String(cString: sqlite3_errmsg(db)))
        }
        defer { sqlite3_finalize(statement) }
        for (index, value) in values.enumerated() { try bind(value, to: statement, at: Int32(index + 1)) }
        var rows: [[String: SQLValue]] = []
        while sqlite3_step(statement) == SQLITE_ROW {
            var row: [String: SQLValue] = [:]
            for column in 0..<sqlite3_column_count(statement) {
                let name = String(cString: sqlite3_column_name(statement, column))
                switch sqlite3_column_type(statement, column) {
                case SQLITE_INTEGER: row[name] = .int(sqlite3_column_int64(statement, column))
                case SQLITE_TEXT: row[name] = .text(String(cString: sqlite3_column_text(statement, column)))
                default: row[name] = .null
                }
            }
            rows.append(row)
        }
        return rows
    }

    private func bind(_ value: SQLValue, to statement: OpaquePointer, at index: Int32) throws {
        switch value {
        case .text(let text): sqlite3_bind_text(statement, index, text, -1, sqliteTransient)
        case .int(let number): sqlite3_bind_int64(statement, index, number)
        case .null: sqlite3_bind_null(statement, index)
        }
    }

    private func text(_ row: [String: SQLValue], _ key: String) -> String? {
        if case .text(let value) = row[key] { return value }
        return nil
    }
    private func int(_ row: [String: SQLValue], _ key: String) -> Int64? {
        if case .int(let value) = row[key] { return value }
        return nil
    }
    private func bool(_ row: [String: SQLValue], _ key: String) -> Bool { (int(row, key) ?? 0) != 0 }
    private func json<T: Decodable>(_ type: T.Type, _ value: String?) -> T? {
        guard let value, let data = value.data(using: .utf8) else { return nil }
        return try? JSONDecoder().decode(type, from: data)
    }
    private func encode<T: Encodable>(_ value: T) -> String {
        guard let data = try? JSONEncoder().encode(value) else { return "null" }
        return String(data: data, encoding: .utf8) ?? "null"
    }

    public func saveAccount(_ account: MailAccount) throws {
        lock.lock(); defer { lock.unlock() }
        try execute("""
        INSERT INTO accounts(id, display_name, email, username, provider_id, imap_host, imap_port, imap_encryption, smtp_host, smtp_port, smtp_encryption, created_at)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET
        display_name=excluded.display_name, email=excluded.email, username=excluded.username, provider_id=excluded.provider_id,
        imap_host=excluded.imap_host, imap_port=excluded.imap_port, imap_encryption=excluded.imap_encryption,
        smtp_host=excluded.smtp_host, smtp_port=excluded.smtp_port, smtp_encryption=excluded.smtp_encryption
        """, [.text(account.id), .text(account.displayName), .text(account.email), .text(account.username), .text(account.providerId), .text(account.imap.host), .int(Int64(account.imap.port)), .text(account.imap.encryption.rawValue), .text(account.smtp.host), .int(Int64(account.smtp.port)), .text(account.smtp.encryption.rawValue), .int(account.createdAt)])
    }

    public func listAccounts() throws -> [MailAccount] {
        lock.lock(); defer { lock.unlock() }
        return try query("SELECT * FROM accounts ORDER BY created_at, id").compactMap { row in
            guard let id = text(row, "id"), let email = text(row, "email"), let imapHost = text(row, "imap_host"), let smtpHost = text(row, "smtp_host") else { return nil }
            return MailAccount(id: id, displayName: text(row, "display_name") ?? "", email: email, username: text(row, "username") ?? "", providerId: text(row, "provider_id") ?? "custom", imap: ServerEndpoint(host: imapHost, port: Int(int(row, "imap_port") ?? 993), encryption: MailEncryption(rawValue: text(row, "imap_encryption") ?? "ssl") ?? .ssl), smtp: ServerEndpoint(host: smtpHost, port: Int(int(row, "smtp_port") ?? 465), encryption: MailEncryption(rawValue: text(row, "smtp_encryption") ?? "ssl") ?? .ssl), createdAt: int(row, "created_at") ?? 0)
        }
    }

    public func deleteAccount(_ id: String) throws {
        lock.lock(); defer { lock.unlock() }
        try execute("DELETE FROM accounts WHERE id=?", [.text(id)])
        try execute("DELETE FROM messages WHERE account_id=?", [.text(id)])
        try execute("DELETE FROM drafts WHERE account_id=?", [.text(id)])
        try execute("DELETE FROM board_actions WHERE account_id=?", [.text(id)])
    }

    public func upsertMessages(_ messages: [MailMessage]) throws {
        guard !messages.isEmpty else { return }
        lock.lock(); defer { lock.unlock() }
        try execute("BEGIN IMMEDIATE")
        do {
            for message in messages { try upsertMessage(message) }
            try execute("COMMIT")
        } catch {
            try? execute("ROLLBACK")
            throw error
        }
    }

    private func upsertMessage(_ message: MailMessage) throws {
        let sql = """
        INSERT INTO messages(account_id, folder, uid_validity, uid, message_id, subject, from_name, from_address, to_json, cc_json, date_ms, seen, flagged, snippet, body_text, body_html, has_attachments, category_id, ai_summary, ai_priority, ai_needs_reply, completed_at, archived_at, verification_code, verification_platform, verification_expires_at)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(account_id, folder, uid_validity, uid) DO UPDATE SET
        message_id=excluded.message_id, subject=excluded.subject, from_name=excluded.from_name, from_address=excluded.from_address,
        to_json=excluded.to_json, cc_json=excluded.cc_json, date_ms=excluded.date_ms, seen=excluded.seen, flagged=excluded.flagged,
        snippet=excluded.snippet, body_text=COALESCE(excluded.body_text, messages.body_text), body_html=COALESCE(excluded.body_html, messages.body_html),
        has_attachments=excluded.has_attachments, category_id=COALESCE(excluded.category_id, messages.category_id),
        ai_summary=COALESCE(excluded.ai_summary, messages.ai_summary), ai_priority=COALESCE(excluded.ai_priority, messages.ai_priority),
        ai_needs_reply=excluded.ai_needs_reply, completed_at=COALESCE(excluded.completed_at, messages.completed_at), archived_at=COALESCE(excluded.archived_at, messages.archived_at),
        verification_code=COALESCE(excluded.verification_code, messages.verification_code), verification_platform=COALESCE(excluded.verification_platform, messages.verification_platform), verification_expires_at=COALESCE(excluded.verification_expires_at, messages.verification_expires_at)
        """
        let values: [SQLValue] = [
            .text(message.accountId), .text(message.folder.rawValue), .int(message.uidValidity), .int(message.uid),
            message.messageId.map { .text($0) } ?? .null,
            message.subject.map { .text($0) } ?? .null,
            message.from.map { .text($0.name ?? "") } ?? .null,
            message.from.map { .text($0.address) } ?? .null,
            .text(encode(message.to)), .text(encode(message.cc)), .int(message.dateMs),
            .int(message.seen ? 1 : 0), .int(message.flagged ? 1 : 0),
            message.snippet.map { .text($0) } ?? .null,
            message.bodyText.map { .text($0) } ?? .null,
            message.bodyHtml.map { .text($0) } ?? .null,
            .int(message.hasAttachments ? 1 : 0),
            message.categoryId.map { .text($0) } ?? .null,
            message.aiSummary.map { .text($0) } ?? .null,
            message.aiPriority.map { .text($0.rawValue) } ?? .null,
            .int(message.aiNeedsReply ? 1 : 0),
            message.completedAt.map { .int($0) } ?? .null,
            message.archivedAt.map { .int($0) } ?? .null,
            message.verificationCode.map { .text($0) } ?? .null,
            message.verificationPlatform.map { .text($0) } ?? .null,
            message.verificationExpiresAt.map { .int($0) } ?? .null
        ]
        try execute(sql, values)
    }

    public func messages(accountId: String? = nil, folder: MessageFolder? = nil, view: MailView? = nil, search: String? = nil) throws -> [MailMessage] {
        lock.lock(); defer { lock.unlock() }
        var clauses: [String] = []
        var values: [SQLValue] = []
        if let accountId { clauses.append("account_id=?"); values.append(.text(accountId)) }
        if let folder { clauses.append("folder=?"); values.append(.text(folder.rawValue)) }
        if let view {
            switch view {
            case .inbox: clauses.append("folder='inbox' AND archived_at IS NULL AND completed_at IS NULL")
            case .unread: clauses.append("folder='inbox' AND seen=0 AND archived_at IS NULL AND completed_at IS NULL")
            case .flagged: clauses.append("flagged=1 AND archived_at IS NULL AND completed_at IS NULL")
            case .drafts: clauses.append("folder='drafts'")
            case .sent: clauses.append("folder='sent'")
            }
        }
        if let search, !search.isEmpty {
            clauses.append("(COALESCE(subject,'') LIKE ? OR COALESCE(snippet,'') LIKE ? OR COALESCE(from_address,'') LIKE ?)")
            let pattern = "%\(search)%"; values.append(.text(pattern)); values.append(.text(pattern)); values.append(.text(pattern))
        }
        let whereSQL = clauses.isEmpty ? "" : " WHERE " + clauses.joined(separator: " AND ")
        return try query("SELECT * FROM messages\(whereSQL) ORDER BY date_ms DESC, uid DESC", values).compactMap { row in
            guard let accountId = text(row, "account_id"), let folderValue = text(row, "folder"), let folder = MessageFolder(rawValue: folderValue), let uid = int(row, "uid") else { return nil }
            let fromName = text(row, "from_name"); let fromAddress = text(row, "from_address")
            let from = fromAddress.map { EmailAddress(name: fromName, address: $0) }
            return MailMessage(accountId: accountId, folder: folder, uidValidity: int(row, "uid_validity") ?? 0, uid: uid, messageId: text(row, "message_id"), subject: text(row, "subject"), from: from, to: json([EmailAddress].self, text(row, "to_json")) ?? [], cc: json([EmailAddress].self, text(row, "cc_json")) ?? [], dateMs: int(row, "date_ms") ?? 0, seen: bool(row, "seen"), flagged: bool(row, "flagged"), snippet: text(row, "snippet"), bodyText: text(row, "body_text"), bodyHtml: text(row, "body_html"), hasAttachments: bool(row, "has_attachments"), categoryId: text(row, "category_id"), aiSummary: text(row, "ai_summary"), aiPriority: text(row, "ai_priority").flatMap(AiPriority.init(rawValue:)), aiNeedsReply: bool(row, "ai_needs_reply"), completedAt: int(row, "completed_at"), archivedAt: int(row, "archived_at"), verificationCode: text(row, "verification_code"), verificationPlatform: text(row, "verification_platform"), verificationExpiresAt: int(row, "verification_expires_at"))
        }
    }

    public func message(_ id: String) throws -> MailMessage? {
        let parts = id.split(separator: ":", maxSplits: 3).map(String.init)
        guard parts.count == 4, let folder = MessageFolder(rawValue: parts[1]), let validity = Int64(parts[2]), let uid = Int64(parts[3]) else { return nil }
        lock.lock(); defer { lock.unlock() }
        let rows = try query("SELECT * FROM messages WHERE account_id=? AND folder=? AND uid_validity=? AND uid=?", [.text(parts[0]), .text(folder.rawValue), .int(validity), .int(uid)])
        guard let row = rows.first else { return nil }
        return rowToMessage(row)
    }

    private func rowToMessage(_ row: [String: SQLValue]) -> MailMessage? {
        guard let accountId = text(row, "account_id"), let folder = MessageFolder(rawValue: text(row, "folder") ?? ""), let uid = int(row, "uid") else { return nil }
        let from = text(row, "from_address").map { EmailAddress(name: text(row, "from_name"), address: $0) }
        return MailMessage(accountId: accountId, folder: folder, uidValidity: int(row, "uid_validity") ?? 0, uid: uid, messageId: text(row, "message_id"), subject: text(row, "subject"), from: from, to: json([EmailAddress].self, text(row, "to_json")) ?? [], cc: json([EmailAddress].self, text(row, "cc_json")) ?? [], dateMs: int(row, "date_ms") ?? 0, seen: bool(row, "seen"), flagged: bool(row, "flagged"), snippet: text(row, "snippet"), bodyText: text(row, "body_text"), bodyHtml: text(row, "body_html"), hasAttachments: bool(row, "has_attachments"), categoryId: text(row, "category_id"), aiSummary: text(row, "ai_summary"), aiPriority: text(row, "ai_priority").flatMap(AiPriority.init(rawValue:)), aiNeedsReply: bool(row, "ai_needs_reply"), completedAt: int(row, "completed_at"), archivedAt: int(row, "archived_at"), verificationCode: text(row, "verification_code"), verificationPlatform: text(row, "verification_platform"), verificationExpiresAt: int(row, "verification_expires_at"))
    }

    public func updateFlags(accountId: String, folder: MessageFolder, uidValidity: Int64, uid: Int64, seen: Bool? = nil, flagged: Bool? = nil, completedAt: Int64?? = nil, archivedAt: Int64?? = nil, categoryId: String?? = nil, aiSummary: String?? = nil, aiPriority: AiPriority?? = nil, aiNeedsReply: Bool? = nil) throws {
        lock.lock(); defer { lock.unlock() }
        var sets: [String] = []; var values: [SQLValue] = []
        if let seen { sets.append("seen=?"); values.append(.int(seen ? 1 : 0)) }
        if let flagged { sets.append("flagged=?"); values.append(.int(flagged ? 1 : 0)) }
        if let completedAt { sets.append("completed_at=?"); values.append(completedAt.map(SQLValue.int) ?? .null) }
        if let archivedAt { sets.append("archived_at=?"); values.append(archivedAt.map(SQLValue.int) ?? .null) }
        if let categoryId { sets.append("category_id=?"); values.append(categoryId.map(SQLValue.text) ?? .null) }
        if let aiSummary { sets.append("ai_summary=?"); values.append(aiSummary.map(SQLValue.text) ?? .null) }
        if let aiPriority { sets.append("ai_priority=?"); values.append(aiPriority.map { .text($0.rawValue) } ?? .null) }
        if let aiNeedsReply { sets.append("ai_needs_reply=?"); values.append(.int(aiNeedsReply ? 1 : 0)) }
        guard !sets.isEmpty else { return }
        values.append(.text(accountId)); values.append(.text(folder.rawValue)); values.append(.int(uidValidity)); values.append(.int(uid))
        try execute("UPDATE messages SET \(sets.joined(separator: ", ")) WHERE account_id=? AND folder=? AND uid_validity=? AND uid=?", values)
    }

    public func saveDraft(_ draft: EmailDraft) throws {
        lock.lock(); defer { lock.unlock() }
        let existing = try query("SELECT status, revision FROM drafts WHERE id=?", [.text(draft.id)]).first
        if let existing, text(existing, "status") != "draft" { return }
        if let existing, (int(existing, "revision") ?? 1) > draft.revision { return }
        try upsertDraft(draft)
    }

    private func upsertDraft(_ draft: EmailDraft) throws {
        try execute("""
        INSERT INTO drafts(id, account_id, to_json, cc_json, subject, body_text, body_html, in_reply_to, revision, updated_at, status, submit_id)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET account_id=excluded.account_id, to_json=excluded.to_json, cc_json=excluded.cc_json,
        subject=excluded.subject, body_text=excluded.body_text, body_html=excluded.body_html, in_reply_to=excluded.in_reply_to,
        revision=excluded.revision, updated_at=excluded.updated_at, status=excluded.status, submit_id=excluded.submit_id
        """, [.text(draft.id), .text(draft.accountId), .text(encode(draft.to)), .text(encode(draft.cc)), .text(draft.subject), .text(draft.bodyText), draft.bodyHtml.map(SQLValue.text) ?? .null, draft.inReplyToMessageId.map(SQLValue.text) ?? .null, .int(draft.revision), .int(draft.updatedAt), .text(draft.status), draft.submitId.map(SQLValue.text) ?? .null])
    }

    public func beginSending(_ draft: EmailDraft, submitId: String) throws -> EmailDraft {
        lock.lock(); defer { lock.unlock() }
        if let existing = try query("SELECT status, revision FROM drafts WHERE id=?", [.text(draft.id)]).first {
            guard text(existing, "status") == "draft" else { throw OpenMailError.sendUnconfirmed }
            if let revision = int(existing, "revision"), revision > draft.revision {
                throw OpenMailError.invalidInput("The draft changed. Open the latest revision before sending.")
            }
        }
        let sending = EmailDraft(
            id: draft.id,
            accountId: draft.accountId,
            to: draft.to,
            cc: draft.cc,
            subject: draft.subject,
            bodyText: draft.bodyText,
            bodyHtml: draft.bodyHtml,
            inReplyToMessageId: draft.inReplyToMessageId,
            revision: draft.revision,
            updatedAt: Int64(Date().timeIntervalSince1970 * 1000),
            status: "sending",
            submitId: submitId
        )
        try upsertDraft(sending)
        return sending
    }

    public func finishSending(id: String, submitId: String, status: String) throws {
        lock.lock(); defer { lock.unlock() }
        try execute(
            "UPDATE drafts SET status=?, updated_at=?, submit_id=? WHERE id=? AND status='sending' AND submit_id=?",
            [.text(status), .int(Int64(Date().timeIntervalSince1970 * 1000)), status == "draft" ? .null : .text(submitId), .text(id), .text(submitId)]
        )
    }

    public func setCompleted(_ message: MailMessage, at: Int64?) throws {
        lock.lock(); defer { lock.unlock() }
        try execute("UPDATE messages SET completed_at=? WHERE account_id=? AND folder=? AND uid_validity=? AND uid=?", [at.map(SQLValue.int) ?? .null, .text(message.accountId), .text(message.folder.rawValue), .int(message.uidValidity), .int(message.uid)])
    }

    public func setArchived(_ message: MailMessage, at: Int64?) throws {
        lock.lock(); defer { lock.unlock() }
        try execute("UPDATE messages SET archived_at=? WHERE account_id=? AND folder=? AND uid_validity=? AND uid=?", [at.map(SQLValue.int) ?? .null, .text(message.accountId), .text(message.folder.rawValue), .int(message.uidValidity), .int(message.uid)])
    }

    public func setAi(_ message: MailMessage, summary: String?, priority: AiPriority?, needsReply: Bool, categoryId: String?) throws {
        lock.lock(); defer { lock.unlock() }
        try execute("UPDATE messages SET ai_summary=?, ai_priority=?, ai_needs_reply=?, category_id=COALESCE(?, category_id) WHERE account_id=? AND folder=? AND uid_validity=? AND uid=?", [summary.map(SQLValue.text) ?? .null, priority.map { .text($0.rawValue) } ?? .null, .int(needsReply ? 1 : 0), categoryId.map(SQLValue.text) ?? .null, .text(message.accountId), .text(message.folder.rawValue), .int(message.uidValidity), .int(message.uid)])
    }

    public func setBoardAction(_ boardId: String, messageId: String, action: String) throws {
        let parts = messageId.split(separator: ":", maxSplits: 3).map(String.init)
        guard parts.count == 4, let folder = MessageFolder(rawValue: parts[1]), let validity = Int64(parts[2]), let uid = Int64(parts[3]) else { return }
        lock.lock(); defer { lock.unlock() }
        try execute("INSERT INTO board_actions(board_id, account_id, folder, uid_validity, uid, action, updated_at) VALUES(?,?,?,?,?,?,?) ON CONFLICT(board_id, account_id, folder, uid_validity, uid) DO UPDATE SET action=excluded.action, updated_at=excluded.updated_at", [.text(boardId), .text(parts[0]), .text(folder.rawValue), .int(validity), .int(uid), .text(action), .int(Int64(Date().timeIntervalSince1970 * 1000))])
    }

    public func drafts() throws -> [EmailDraft] {
        lock.lock(); defer { lock.unlock() }
        return try query("SELECT * FROM drafts ORDER BY updated_at DESC").compactMap { row in
            guard let id = text(row, "id"), let accountId = text(row, "account_id") else { return nil }
            return EmailDraft(id: id, accountId: accountId, to: json([EmailAddress].self, text(row, "to_json")) ?? [], cc: json([EmailAddress].self, text(row, "cc_json")) ?? [], subject: text(row, "subject") ?? "", bodyText: text(row, "body_text") ?? "", bodyHtml: text(row, "body_html"), inReplyToMessageId: text(row, "in_reply_to"), revision: int(row, "revision") ?? 1, updatedAt: int(row, "updated_at") ?? 0, status: text(row, "status") ?? "draft", submitId: text(row, "submit_id"))
        }
    }

    public func deleteDraft(_ id: String) throws { lock.lock(); defer { lock.unlock() }; try execute("DELETE FROM drafts WHERE id=?", [.text(id)]) }

    public func saveCategory(_ category: MailCategory) throws {
        lock.lock(); defer { lock.unlock() }
        try execute("INSERT INTO categories(id, name, instructions, action, icon, count_mode, position, updated_at) VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name, instructions=excluded.instructions, action=excluded.action, icon=excluded.icon, count_mode=excluded.count_mode, position=excluded.position, updated_at=excluded.updated_at", [.text(category.id), .text(category.name), .text(category.instructions), .text(category.action), .text(category.icon), .text(category.countMode), .int(Int64(category.position)), .int(category.updatedAt)])
    }

    public func categories() throws -> [MailCategory] {
        lock.lock(); defer { lock.unlock() }
        return try query("SELECT * FROM categories ORDER BY position, id").compactMap { row in
            guard let id = text(row, "id"), let name = text(row, "name") else { return nil }
            return MailCategory(id: id, name: name, instructions: text(row, "instructions") ?? "", action: text(row, "action") ?? "none", icon: text(row, "icon") ?? "Tag", countMode: text(row, "count_mode") ?? "unread", position: Int(int(row, "position") ?? 0), updatedAt: int(row, "updated_at") ?? 0)
        }
    }

    public func setBoardAction(boardId: String, message: MailMessage, action: String) throws {
        lock.lock(); defer { lock.unlock() }
        try execute("INSERT INTO board_actions(board_id, account_id, folder, uid_validity, uid, action, updated_at) VALUES(?,?,?,?,?,?,?) ON CONFLICT(board_id, account_id, folder, uid_validity, uid) DO UPDATE SET action=excluded.action, updated_at=excluded.updated_at", [.text(boardId), .text(message.accountId), .text(message.folder.rawValue), .int(message.uidValidity), .int(message.uid), .text(action), .int(Int64(Date().timeIntervalSince1970 * 1000))])
    }

    public func boardActions(_ boardId: String) throws -> [String: String] {
        lock.lock(); defer { lock.unlock() }
        let rows = try query("SELECT account_id, folder, uid_validity, uid, action FROM board_actions WHERE board_id=?", [.text(boardId)])
        var result: [String: String] = [:]
        for row in rows {
            guard let account = text(row, "account_id"), let folder = text(row, "folder"), let validity = int(row, "uid_validity"), let uid = int(row, "uid"), let action = text(row, "action") else { continue }
            result["\(account):\(folder):\(validity):\(uid)"] = action
        }
        return result
    }

    public func saveSyncRecord(key: String, updatedAt: Int64, deletedAt: Int64?, valueJSON: String?) throws {
        lock.lock(); defer { lock.unlock() }
        try execute("INSERT INTO sync_records(key, updated_at, deleted_at, value_json) VALUES(?,?,?,?) ON CONFLICT(key) DO UPDATE SET updated_at=excluded.updated_at, deleted_at=excluded.deleted_at, value_json=excluded.value_json", [.text(key), .int(updatedAt), deletedAt.map(SQLValue.int) ?? .null, valueJSON.map(SQLValue.text) ?? .null])
    }

    public func syncRecords() throws -> [String: SyncRecord] {
        lock.lock(); defer { lock.unlock() }
        var result: [String: SyncRecord] = [:]
        for row in try query("SELECT * FROM sync_records") {
            guard let key = text(row, "key"), let updatedAt = int(row, "updated_at") else { continue }
            let any = text(row, "value_json").flatMap { $0.data(using: .utf8) }.flatMap { try? JSONSerialization.jsonObject(with: $0) }
            let value = any.map { JSONValue(any: $0) }
            result[key] = SyncRecord(updatedAt: updatedAt, deletedAt: int(row, "deleted_at"), value: value)
        }
        return result
    }

    public func setSetting(_ key: String, value: String) throws {
        lock.lock(); defer { lock.unlock() }
        try execute("INSERT INTO settings(key, value_json) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json", [.text(key), .text(value)])
    }

    public func setting(_ key: String) throws -> String? {
        lock.lock(); defer { lock.unlock() }
        return text(try query("SELECT value_json FROM settings WHERE key=?", [.text(key)]).first ?? [:], "value_json")
    }
}
