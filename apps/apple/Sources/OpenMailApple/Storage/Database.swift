import Foundation
import SQLite3

/// Thin wrapper over the system SQLite. The app's database is a single file in
/// the user's Application Support directory; messages are stored with enough
/// fields for a mail list and the body is written lazily on first open.
public final class Database {
    private var handle: OpaquePointer?
    public let url: URL

    public enum Failure: Error, CustomStringConvertible {
        case open(String)
        case statement(String)

        public var description: String {
            switch self {
            case .open(let message): "database open failed: \(message)"
            case .statement(let message): "sqlite: \(message)"
            }
        }
    }

    public init(url: URL) throws {
        self.url = url
        try FileManager.default.createDirectory(
            at: url.deletingLastPathComponent(),
            withIntermediateDirectories: true
        )
        var db: OpaquePointer?
        guard sqlite3_open(url.path, &db) == SQLITE_OK, let db else {
            throw Failure.open(String(cString: sqlite3_errmsg(db)))
        }
        handle = db
        try execute("PRAGMA journal_mode = WAL;")
        try execute("PRAGMA synchronous = NORMAL;")
        try execute("PRAGMA foreign_keys = ON;")
        try migrate()
    }

    deinit { if let handle { sqlite3_close(handle) } }

    /// Exposed so callers can surface sqlite's error text after a failed step.
    var handleForError: OpaquePointer? { handle }

    // MARK: - Schema

    private func migrate() throws {
        try execute("""
            CREATE TABLE IF NOT EXISTS accounts (
                id TEXT PRIMARY KEY,
                display_name TEXT NOT NULL DEFAULT '',
                email TEXT NOT NULL,
                username TEXT NOT NULL DEFAULT '',
                provider_id TEXT NOT NULL DEFAULT 'custom',
                imap_host TEXT NOT NULL, imap_port INTEGER NOT NULL, imap_enc TEXT NOT NULL,
                smtp_host TEXT NOT NULL, smtp_port INTEGER NOT NULL, smtp_enc TEXT NOT NULL,
                created_at REAL NOT NULL
            );
            CREATE TABLE IF NOT EXISTS categories (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                prompt TEXT NOT NULL DEFAULT '',
                color TEXT NOT NULL DEFAULT '#5B7FFF',
                symbol TEXT NOT NULL DEFAULT 'tag',
                action TEXT NOT NULL DEFAULT 'none',
                sort_index INTEGER NOT NULL DEFAULT 0
            );
            CREATE TABLE IF NOT EXISTS messages (
                account_id TEXT NOT NULL,
                uid INTEGER NOT NULL,
                uid_validity INTEGER NOT NULL DEFAULT 0,
                message_id TEXT,
                subject TEXT,
                from_name TEXT,
                from_address TEXT,
                to_json TEXT,
                cc_json TEXT,
                date REAL NOT NULL,
                seen INTEGER NOT NULL DEFAULT 0,
                flagged INTEGER NOT NULL DEFAULT 0,
                snippet TEXT,
                category_id TEXT,
                ai_summary TEXT,
                ai_priority TEXT,
                ai_needs_reply INTEGER NOT NULL DEFAULT 0,
                html_body TEXT,
                text_body TEXT,
                has_attachments INTEGER NOT NULL DEFAULT 0,
                PRIMARY KEY (account_id, uid_validity, uid)
            );
            CREATE INDEX IF NOT EXISTS idx_messages_date ON messages(date DESC);
            CREATE TABLE IF NOT EXISTS sync_state (
                account_id TEXT PRIMARY KEY,
                uid_validity INTEGER NOT NULL DEFAULT 0,
                last_uid INTEGER NOT NULL DEFAULT 0,
                last_sync REAL NOT NULL DEFAULT 0
            );
            CREATE TABLE IF NOT EXISTS preferences (
                key TEXT PRIMARY KEY,
                value TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS ai_usage (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                kind TEXT NOT NULL,
                prompt_tokens INTEGER NOT NULL DEFAULT 0,
                completion_tokens INTEGER NOT NULL DEFAULT 0,
                at REAL NOT NULL
            );
            """)
    }

    // MARK: - Primitives

    func execute(_ sql: String) throws {
        var error: UnsafeMutablePointer<Int8>?
        if sqlite3_exec(handle, sql, nil, nil, &error) != SQLITE_OK {
            let message = error.map { String(cString: $0) } ?? "unknown"
            sqlite3_free(error)
            throw Failure.statement(message)
        }
    }

    func prepare(_ sql: String) throws -> OpaquePointer {
        var statement: OpaquePointer?
        guard sqlite3_prepare_v2(handle, sql, -1, &statement, nil) == SQLITE_OK,
              let statement else {
            throw Failure.statement(String(cString: sqlite3_errmsg(handle)))
        }
        return statement
    }

    func bind(_ statement: OpaquePointer, _ values: [Any?]) throws {
        for (offset, value) in values.enumerated() {
            let index = Int32(offset + 1)
            switch value {
            case nil:
                sqlite3_bind_null(statement, index)
            case let text as String:
                // SQLITE_TRANSIENT (-1) tells sqlite to copy the string; it is
                // a destructor sentinel, not a pointer.
                let transient = unsafeBitCast(-1, to: sqlite3_destructor_type.self)
                sqlite3_bind_text(statement, index, text, -1, transient)
            case let number as Int:
                sqlite3_bind_int64(statement, index, Int64(number))
            case let number as Int64:
                sqlite3_bind_int64(statement, index, number)
            case let number as Double:
                sqlite3_bind_double(statement, index, number)
            case let flag as Bool:
                sqlite3_bind_int(statement, index, flag ? 1 : 0)
            default:
                sqlite3_bind_null(statement, index)
            }
        }
    }

    func step(_ statement: OpaquePointer) -> Bool {
        sqlite3_step(statement) == SQLITE_ROW
    }

    func run(_ sql: String, _ values: [Any?] = []) throws {
        let statement = try prepare(sql)
        defer { sqlite3_finalize(statement) }
        try bind(statement, values)
        guard sqlite3_step(statement) == SQLITE_DONE else {
            throw Failure.statement(String(cString: sqlite3_errmsg(handle)))
        }
    }

    func string(_ statement: OpaquePointer, _ column: Int32) -> String? {
        guard let cString = sqlite3_column_text(statement, column) else { return nil }
        return String(cString: cString)
    }

    func int(_ statement: OpaquePointer, _ column: Int32) -> Int {
        Int(sqlite3_column_int64(statement, column))
    }
}
