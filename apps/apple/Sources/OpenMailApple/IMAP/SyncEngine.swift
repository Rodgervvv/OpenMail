import Foundation

/// Pulls new mail for every account into the store, then hands the new
/// messages to the categorizer.
@MainActor
public final class SyncEngine {
    public struct Summary: Sendable {
        public var added = 0
        public var accounts = 0
        public var errorMessages: [String] = []
        public var isEmpty: Bool { added == 0 && errorMessages.isEmpty }
    }

    private let store: MailStore
    private let categorizer: (([MailMessage]) async -> Void)?

    public init(store: MailStore, categorizer: (([MailMessage]) async -> Void)? = nil) {
        self.store = store
        self.categorizer = categorizer
    }

    /// Sync every account; one account failing does not stop the others.
    public func syncAll(limitPerAccount: Int = 300) async -> Summary {
        var summary = Summary()
        let accounts = (try? store.accounts()) ?? []
        summary.accounts = accounts.count
        for account in accounts {
            do {
                let added = try await sync(account: account, limit: limitPerAccount)
                summary.added += added.count
                if !added.isEmpty, let categorizer {
                    await categorizer(added)
                }
            } catch {
                summary.errorMessages.append("\(account.title): \(error.localizedDescription)")
            }
        }
        return summary
    }

    public func sync(account: MailAccount, limit: Int = 300) async throws -> [MailMessage] {
        guard let password = KeychainStore.read(account: KeychainStore.passwordAccountKey(for: account.id)) else {
            throw IMAPClient.Failure.notAuthenticated
        }
        let client = IMAPClient()
        try await client.connect(.init(
            host: account.imap.host,
            port: account.imap.port,
            encryption: account.imap.encryption,
            username: account.loginUser,
            password: password
        ))
        defer { Task { await client.close() } }

        let status = try await client.selectInbox()
        let previous = try store.syncState(accountId: account.id)
        // A UIDVALIDITY change means the server renumbered everything; treat
        // the mailbox as new rather than diffing against stale UIDs.
        let fresh = previous == nil || previous?.uidValidity != status.uidValidity

        let uids = try await client.searchRecentUids(limit: limit)
        let known = fresh ? [] : (try recentlyKnownUids(accountId: account.id, uids: uids))
        let wanted = uids.filter { !known.contains($0) }
        guard !wanted.isEmpty else {
            try store.setSyncState(accountId: account.id, state: .init(uidValidity: status.uidValidity, lastUid: uids.max() ?? 0, lastSync: Date().timeIntervalSince1970))
            return []
        }

        var newMessages: [MailMessage] = []
        // Headers first so the list fills fast, then bodies for the same set.
        let headers = try await client.fetch(uids: wanted, withBody: false)
        var staged: [MailMessage] = []
        for fetched in headers {
            let parsed = MimeParser.parse(headers: fetched.headerBytes, body: nil)
            staged.append(MailMessage(
                accountId: account.id,
                uid: fetched.uid,
                uidValidity: status.uidValidity,
                messageId: parsed.messageId,
                subject: parsed.subject,
                from: parsed.from,
                to: parsed.to,
                cc: parsed.cc,
                date: (fetched.internalDate ?? parsed.date ?? Date()).timeIntervalSince1970 * 1000,
                seen: fetched.flags.contains("\\Seen"),
                flagged: fetched.flags.contains("\\Flagged"),
                snippet: nil,
                categoryId: nil,
                aiSummary: nil,
                aiPriority: nil,
                hasAttachments: false
            ))
        }

        let bodies = try await client.fetch(uids: wanted, withBody: true)
        let byUid = Dictionary(uniqueKeysWithValues: bodies.map { ($0.uid, $0) })
        for index in staged.indices {
            guard let body = byUid[staged[index].uid] else { continue }
            let parsed = MimeParser.parse(headers: body.headerBytes, body: body.bodyBytes)
            staged[index].htmlBody = parsed.html
            staged[index].textBody = parsed.text
            staged[index].snippet = MimeParser.snippet(from: parsed.text, html: parsed.html)
            staged[index].hasAttachments = parsed.hasAttachments
        }

        try store.upsert(messages: staged)
        for message in staged where !message.seen { newMessages.append(message) }
        try store.setSyncState(accountId: account.id, state: .init(
            uidValidity: status.uidValidity,
            lastUid: uids.max() ?? 0,
            lastSync: Date().timeIntervalSince1970
        ))
        return newMessages
    }

    private func recentlyKnownUids(accountId: UUID, uids: [UInt32]) throws -> Set<UInt32> {
        // Ask the store which of these it already has, cheaply: reuse the list
        // fetch and intersect. Fine for the few hundred we sync at a time.
        let existing = (try store.messages(accountId: accountId, limit: 1000)).map(\.uid)
        return Set(existing).intersection(Set(uids))
    }

    /// Load the body for a message opened in the reader, if not already stored.
    public func loadBody(account: MailAccount, message: MailMessage) async throws -> (html: String?, text: String?) {
        if let stored = try? store.messageBody(accountId: account.id, uidValidity: message.uidValidity, uid: message.uid),
           stored.html != nil || stored.text != nil {
            return stored
        }
        guard let password = KeychainStore.read(account: KeychainStore.passwordAccountKey(for: account.id)) else {
            throw IMAPClient.Failure.notAuthenticated
        }
        let client = IMAPClient()
        try await client.connect(.init(
            host: account.imap.host, port: account.imap.port, encryption: account.imap.encryption,
            username: account.loginUser, password: password
        ))
        defer { Task { await client.close() } }
        _ = try await client.selectInbox()
        let fetched = try await client.fetch(uids: [message.uid], withBody: true)
        guard let first = fetched.first else { return (nil, nil) }
        let parsed = MimeParser.parse(headers: first.headerBytes, body: first.bodyBytes)
        try store.upsert(messages: [MailMessage(
            accountId: account.id, uid: message.uid, uidValidity: message.uidValidity,
            messageId: message.messageId, subject: message.subject, from: message.from,
            to: message.to, cc: message.cc, date: message.date, seen: message.seen,
            flagged: message.flagged, snippet: MimeParser.snippet(from: parsed.text, html: parsed.html),
            categoryId: message.categoryId, aiSummary: message.aiSummary,
            aiPriority: message.aiPriority, htmlBody: parsed.html, textBody: parsed.text,
            hasAttachments: parsed.hasAttachments
        )])
        return (parsed.html, parsed.text)
    }

    /// Apply the category's action to a message on the server.
    public func perform(action: MailCategory.Action, account: MailAccount, message: MailMessage) async throws {
        switch action {
        case .none, .archive:
            // Archive without a server-side target folder only marks it read.
            if action == .archive {
                try await setSeen(account: account, message: message, seen: true)
            }
            return
        case .markRead:
            try await setSeen(account: account, message: message, seen: true)
        case .delete:
            try store.deleteMessage(accountId: account.id, uidValidity: message.uidValidity, uid: message.uid)
        }
    }

    public func setSeen(account: MailAccount, message: MailMessage, seen: Bool) async throws {
        guard let password = KeychainStore.read(account: KeychainStore.passwordAccountKey(for: account.id)) else {
            throw IMAPClient.Failure.notAuthenticated
        }
        let client = IMAPClient()
        try await client.connect(.init(
            host: account.imap.host, port: account.imap.port, encryption: account.imap.encryption,
            username: account.loginUser, password: password
        ))
        defer { Task { await client.close() } }
        _ = try await client.selectInbox()
        try await client.storeFlag(uid: message.uid, flag: "\\Seen", enabled: seen)
        try store.updateFlags(accountId: account.id, uidValidity: message.uidValidity, uid: message.uid, seen: seen, flagged: nil)
    }
}
