import Foundation

public protocol MailTransport: Sendable {
    func verifyIncoming(account: MailAccount, password: String) async throws
    func verifyOutgoing(account: MailAccount, password: String) async throws
    func fetch(account: MailAccount, password: String, folder: MessageFolder, limit: Int) async throws -> [MailMessage]
    func fetchMessage(account: MailAccount, password: String, folder: MessageFolder, uid: Int64) async throws -> MailMessage?
    func setSeen(account: MailAccount, password: String, folder: MessageFolder, uid: Int64, seen: Bool) async throws
    func setFlagged(account: MailAccount, password: String, folder: MessageFolder, uid: Int64, flagged: Bool) async throws
    func move(account: MailAccount, password: String, folder: MessageFolder, uid: Int64, target: String) async throws
    func send(account: MailAccount, password: String, draft: EmailDraft) async throws
}

public struct SystemMailTransport: MailTransport {
    public let allowInsecureTLS: Bool
    public init(allowInsecureTLS: Bool = false) { self.allowInsecureTLS = allowInsecureTLS }

    public func verifyIncoming(account: MailAccount, password: String) async throws {
        let client = IMAPClient()
        try await client.verify(account: account, password: password, allowInsecureTLS: allowInsecureTLS)
    }

    public func verifyOutgoing(account: MailAccount, password: String) async throws {
        let client = SMTPClient()
        try await client.verify(account: account, password: password, allowInsecureTLS: allowInsecureTLS)
    }

    public func fetch(account: MailAccount, password: String, folder: MessageFolder, limit: Int) async throws -> [MailMessage] {
        let client = IMAPClient()
        try await client.connect(account: account, password: password, allowInsecureTLS: allowInsecureTLS)
        defer { Task { await client.close() } }
        let result = try await client.fetchMessages(account: account, folder: folder, limit: limit)
        if folder == .inbox && result.info == nil { throw OpenMailError.protocolError("Inbox folder is unavailable") }
        return result.messages
    }

    public func fetchMessage(account: MailAccount, password: String, folder: MessageFolder, uid: Int64) async throws -> MailMessage? {
        let client = IMAPClient()
        try await client.connect(account: account, password: password, allowInsecureTLS: allowInsecureTLS)
        defer { Task { await client.close() } }
        return try await client.fetchMessage(account: account, folder: folder, uid: uid)
    }

    public func setSeen(account: MailAccount, password: String, folder: MessageFolder, uid: Int64, seen: Bool) async throws {
        let client = IMAPClient()
        try await client.connect(account: account, password: password, allowInsecureTLS: allowInsecureTLS)
        defer { Task { await client.close() } }
        _ = try await client.selectFolder(folder)
        try await client.setSeen(uid: uid, seen: seen)
    }

    public func setFlagged(account: MailAccount, password: String, folder: MessageFolder, uid: Int64, flagged: Bool) async throws {
        let client = IMAPClient()
        try await client.connect(account: account, password: password, allowInsecureTLS: allowInsecureTLS)
        defer { Task { await client.close() } }
        _ = try await client.selectFolder(folder)
        try await client.setFlagged(uid: uid, flagged: flagged)
    }

    public func move(account: MailAccount, password: String, folder: MessageFolder, uid: Int64, target: String) async throws {
        let client = IMAPClient()
        try await client.connect(account: account, password: password, allowInsecureTLS: allowInsecureTLS)
        defer { Task { await client.close() } }
        _ = try await client.selectFolder(folder)
        try await client.move(uid: uid, to: target)
    }

    public func send(account: MailAccount, password: String, draft: EmailDraft) async throws {
        let client = SMTPClient()
        try await client.send(account: account, password: password, draft: draft, allowInsecureTLS: allowInsecureTLS)
    }
}

public actor MailRepository {
    public let database: MailDatabase
    public let secrets: SecretStore
    public let transport: MailTransport
    private let ai = AiClient()
    public private(set) var syncSnapshot = MailSyncSnapshot()
    private var syncAccounts: [String: MailAccountSyncStatus] = [:]
    private var round = 0

    public init(database: MailDatabase, secrets: SecretStore, transport: MailTransport = SystemMailTransport()) {
        self.database = database
        self.secrets = secrets
        self.transport = transport
    }

    public func accounts() throws -> [MailAccount] { try database.listAccounts() }

    public func addAccount(_ draft: AccountDraft) async throws -> MailAccount {
        let email = draft.email.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        guard email.contains("@") else { throw OpenMailError.invalidInput("Enter a valid email address") }
        guard !draft.password.isEmpty else { throw OpenMailError.invalidInput("An app password is required") }
        guard !draft.imap.host.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty, !draft.smtp.host.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { throw OpenMailError.invalidInput("Incoming and outgoing servers are required") }
        guard draft.imap.encryption == .ssl || draft.imap.encryption == .starttls,
              draft.smtp.encryption == .ssl || draft.smtp.encryption == .starttls else {
            throw OpenMailError.invalidInput("SSL/TLS or STARTTLS is required. Unencrypted mail connections are not supported.")
        }
        let account = draft.account
        try await transport.verifyIncoming(account: account, password: draft.password)
        try await transport.verifyOutgoing(account: account, password: draft.password)
        try secrets.set(draft.password, for: SecretKeys.mailPassword(account.id))
        do {
            try database.saveAccount(account)
        } catch {
            try? secrets.delete(SecretKeys.mailPassword(account.id))
            throw error
        }
        return account
    }

    public func removeAccount(_ id: String) throws {
        try database.deleteAccount(id)
        try secrets.delete(SecretKeys.mailPassword(id))
        syncAccounts.removeValue(forKey: id)
        syncSnapshot = MailSyncSnapshot(revision: round, accounts: syncAccounts.values.sorted { $0.accountId < $1.accountId })
    }

    public func refresh(_ request: MailFetchRequest = MailFetchRequest()) async -> FetchSummary {
        let all = (try? database.listAccounts()) ?? []
        let selected = all.filter { account in request.accountIds == nil || request.accountIds!.contains(account.id) }
        round += 1
        var added = 0
        var failed = 0
        for account in selected {
            var status = syncAccounts[account.id] ?? MailAccountSyncStatus(accountId: account.id, email: account.email, label: account.displayName.isEmpty ? nil : account.displayName)
            status.label = account.displayName.isEmpty ? nil : account.displayName
            let password: String
            do { password = try secrets.get(SecretKeys.mailPassword(account.id)) ?? "" } catch { password = "" }
            var accountFailed = false
            for folder in MessageFolder.allCases {
                var folderStatus = MailFolderSyncStatus(phase: "checking", round: round, manual: true, retrying: request.retry)
                status.folders[folder.rawValue] = folderStatus
                do {
                    let fetched = try await transport.fetch(account: account, password: password, folder: folder, limit: 50)
                    let existing = Set((try? database.messages(accountId: account.id, folder: folder))?.map(\.id) ?? [])
                    try database.upsertMessages(fetched)
                    let newCount = fetched.filter { !existing.contains($0.id) }.count
                    added += newCount
                    folderStatus.phase = folder == .inbox ? "succeeded" : (fetched.isEmpty ? "unavailable" : "succeeded")
                    folderStatus.received = newCount
                    folderStatus.lastSuccessfulAt = Int64(Date().timeIntervalSince1970 * 1000)
                    folderStatus.finishedAt = folderStatus.lastSuccessfulAt
                } catch {
                    accountFailed = true
                    folderStatus.phase = "failed"
                    folderStatus.failure = classifyFailure(error)
                    folderStatus.finishedAt = Int64(Date().timeIntervalSince1970 * 1000)
                }
                status.folders[folder.rawValue] = folderStatus
            }
            if accountFailed && status.folders[MessageFolder.inbox.rawValue]?.phase == "failed" {
                failed += 1
            }
            syncAccounts[account.id] = status
        }
        syncSnapshot = MailSyncSnapshot(revision: round, accounts: syncAccounts.values.sorted { $0.accountId < $1.accountId })
        return FetchSummary(added: added, failed: failed)
    }

    public func messages(accountId: String? = nil, view: MailView? = nil, search: String? = nil) throws -> [MailMessage] {
        try database.messages(accountId: accountId, view: view, search: search)
    }

    public func message(_ message: MailMessage) throws -> MailMessage { try database.message(message.id) ?? message }

    public func markSeen(_ message: MailMessage, seen: Bool) async throws {
        guard let account = try database.listAccounts().first(where: { $0.id == message.accountId }), let password = try secrets.get(SecretKeys.mailPassword(message.accountId)) else { throw OpenMailError.notConfigured }
        try await transport.setSeen(account: account, password: password, folder: message.folder, uid: message.uid, seen: seen)
        try database.updateFlags(accountId: message.accountId, folder: message.folder, uidValidity: message.uidValidity, uid: message.uid, seen: seen)
    }

    public func markFlagged(_ message: MailMessage, flagged: Bool) async throws {
        guard let account = try database.listAccounts().first(where: { $0.id == message.accountId }), let password = try secrets.get(SecretKeys.mailPassword(message.accountId)) else { throw OpenMailError.notConfigured }
        try await transport.setFlagged(account: account, password: password, folder: message.folder, uid: message.uid, flagged: flagged)
        try database.updateFlags(accountId: message.accountId, folder: message.folder, uidValidity: message.uidValidity, uid: message.uid, flagged: flagged)
    }

    public func setCompleted(_ message: MailMessage, completed: Bool) throws {
        try database.setCompleted(message, at: completed ? Int64(Date().timeIntervalSince1970 * 1000) : nil)
    }

    public func archive(_ message: MailMessage, archived: Bool) async throws {
        guard let account = try database.listAccounts().first(where: { $0.id == message.accountId }), let password = try secrets.get(SecretKeys.mailPassword(message.accountId)) else { throw OpenMailError.notConfigured }
        try await transport.move(account: account, password: password, folder: message.folder, uid: message.uid, target: archived ? "Archive" : "INBOX")
        try database.setArchived(message, at: archived ? Int64(Date().timeIntervalSince1970 * 1000) : nil)
    }

    public func body(for message: MailMessage) async throws -> MailBody {
        if message.bodyText != nil || message.bodyHtml != nil { return MailBody(text: message.bodyText, html: message.bodyHtml) }
        guard let account = try database.listAccounts().first(where: { $0.id == message.accountId }), let password = try secrets.get(SecretKeys.mailPassword(message.accountId)) else { throw OpenMailError.notConfigured }
        guard let fetched = try await transport.fetchMessage(account: account, password: password, folder: message.folder, uid: message.uid) else { throw OpenMailError.protocolError("Message is no longer available") }
        try database.upsertMessages([fetched])
        return MailBody(text: fetched.bodyText, html: fetched.bodyHtml)
    }

    public func saveDraft(_ draft: EmailDraft) throws { try database.saveDraft(draft) }
    public func drafts() throws -> [EmailDraft] { try database.drafts() }
    public func deleteDraft(_ id: String) throws { try database.deleteDraft(id) }

    public func sendDraft(_ draft: EmailDraft) async throws -> SendOutcome {
        let persisted = try database.drafts().first(where: { $0.id == draft.id })
        let submittedStatuses: Set<String> = ["sending", "sent", "unknown"]
        if submittedStatuses.contains(draft.status) || persisted.map({ submittedStatuses.contains($0.status) }) == true {
            throw OpenMailError.sendUnconfirmed
        }
        let effective = persisted ?? draft
        if draft.revision < effective.revision {
            throw OpenMailError.invalidInput("The draft changed. Open the latest revision before sending.")
        }
        guard !effective.to.isEmpty else { throw OpenMailError.invalidInput("Add at least one recipient.") }
        let recipients = effective.to + effective.cc
        guard recipients.allSatisfy({ address in
            let value = address.address.trimmingCharacters(in: .whitespacesAndNewlines)
            return !value.isEmpty && !value.contains("\r") && !value.contains("\n")
                && !value.contains("<") && !value.contains(">") && value.contains("@")
        }) else {
            throw OpenMailError.invalidInput("Check recipient addresses.")
        }
        guard let account = try database.listAccounts().first(where: { $0.id == effective.accountId }), let password = try secrets.get(SecretKeys.mailPassword(effective.accountId)) else { throw OpenMailError.notConfigured }
        let submitId = effective.submitId ?? UUID().uuidString.lowercased()
        let sending = try database.beginSending(effective, submitId: submitId)
        do {
            try await transport.send(account: account, password: password, draft: sending)
            try database.finishSending(id: sending.id, submitId: submitId, status: "sent")
            return .sent
        } catch let error as OpenMailError where error == .sendUnconfirmed {
            try? database.finishSending(id: sending.id, submitId: submitId, status: "unknown")
            throw error
        } catch {
            try? database.finishSending(id: sending.id, submitId: submitId, status: "draft")
            throw error
        }
    }

    public func categories() throws -> [MailCategory] { try database.categories() }
    public func saveCategory(_ category: MailCategory) throws { try database.saveCategory(category) }

    public func boards() -> [BoardDefinition] { BoardEngine.defaults() }

    public func boardView(_ board: BoardDefinition, messages: [MailMessage]) throws -> BoardView {
        BoardEngine.evaluate(definition: board, messages: messages, actions: try database.boardActions(board.id))
    }

    public func setBoardAction(_ boardId: String, message: MailMessage, action: String) throws { try database.setBoardAction(boardId: boardId, message: message, action: action) }

    public func classify(_ message: MailMessage, categories: [MailCategory]) async throws {
        guard let config = try aiConfig(), config.enabled, let key = try secrets.get(SecretKeys.aiApiKey) ?? (config.authMode == "none" ? "" : nil), !key.isEmpty || config.authMode == "none" else { throw OpenMailError.notConfigured }
        let result = try await ai.classify(config: config, apiKey: key, message: message, categories: categories)
        try database.setAi(message, summary: result.summary, priority: result.priority, needsReply: result.needsReply, categoryId: result.categoryId)
    }

    public func summarize(_ message: MailMessage) async throws -> String {
        guard let config = try aiConfig(), config.enabled, let key = try secrets.get(SecretKeys.aiApiKey) ?? (config.authMode == "none" ? "" : nil), !key.isEmpty || config.authMode == "none" else { throw OpenMailError.notConfigured }
        return try await ai.summarize(config: config, apiKey: key, message: message)
    }

    public func rewrite(_ text: String, instruction: String) async throws -> String {
        guard let config = try aiConfig(), config.enabled, let key = try secrets.get(SecretKeys.aiApiKey) ?? (config.authMode == "none" ? "" : nil), !key.isEmpty || config.authMode == "none" else { throw OpenMailError.notConfigured }
        return try await ai.rewrite(config: config, apiKey: key, text: text, instruction: instruction)
    }

    public func draftReply(to message: MailMessage, instruction: String = "Write a concise, helpful reply.") async throws -> String {
        guard let config = try aiConfig(), config.enabled, let key = try secrets.get(SecretKeys.aiApiKey) ?? (config.authMode == "none" ? "" : nil), !key.isEmpty || config.authMode == "none" else { throw OpenMailError.notConfigured }
        return try await ai.draftReply(config: config, apiKey: key, message: message, instruction: instruction)
    }

    public func testAi(config: AiConfig, apiKey: String?) async throws -> String {
        let stored = try secrets.get(SecretKeys.aiApiKey)
        let effectiveKey = apiKey?.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty == false ? apiKey : stored
        return try await ai.testConnection(config: config, apiKey: effectiveKey)
    }

    public func aiConfig() throws -> AiConfig? {
        guard let raw = try database.setting("aiConfig"), let data = raw.data(using: .utf8) else { return nil }
        return try? JSONDecoder().decode(AiConfig.self, from: data)
    }

    public func saveAiConfig(_ config: AiConfig, apiKey: String?) throws {
        try database.setSetting("aiConfig", value: String(data: try JSONEncoder().encode(config), encoding: .utf8) ?? "{}")
        if let apiKey, !apiKey.isEmpty { try secrets.set(apiKey, for: SecretKeys.aiApiKey) }
    }

    public func webDavConfig() throws -> WebDavConfig {
        guard let raw = try database.setting("webDavConfig"), let data = raw.data(using: .utf8), let config = try? JSONDecoder().decode(WebDavConfig.self, from: data) else { return WebDavConfig() }
        return config
    }

    public func saveWebDavConfig(_ config: WebDavConfig, password: String?, passphrase: String?) throws {
        try database.setSetting("webDavConfig", value: String(data: try JSONEncoder().encode(config), encoding: .utf8) ?? "{}")
        if let password { try secrets.set(password, for: SecretKeys.webDavPassword) }
        if let passphrase { try secrets.set(passphrase, for: SecretKeys.syncPassphrase) }
    }

    public func syncNow() async throws -> DeviceSyncResult {
        let config = try webDavConfig()
        guard config.enabled else { throw OpenMailError.notConfigured }
        let serverPassword = try secrets.get(SecretKeys.webDavPassword) ?? ""
        let passphrase = try secrets.get(SecretKeys.syncPassphrase) ?? ""
        let transport = try WebDavTransport(config: config, password: serverPassword, allowSelfSigned: config.allowSelfSigned)
        let local = try localSyncRecords()
        let device = SyncDevice(id: config.deviceId, name: "iPhone", appVersion: "3.0")
        let result = try await DeviceSyncEngine.run(transport: transport, device: device, localRecords: local, passphrase: passphrase, lastPushedHash: try database.setting("sync.lastHash"))
        try applySyncRecords(result.mergedRecords)
        if let hash = result.pushedHash { try database.setSetting("sync.lastHash", value: hash) }
        var updated = config; updated.lastSyncAt = Int64(Date().timeIntervalSince1970 * 1000)
        try database.setSetting("webDavConfig", value: String(data: try JSONEncoder().encode(updated), encoding: .utf8) ?? "{}")
        return result
    }

    private func localSyncRecords() throws -> [String: SyncRecord] {
        var records: [String: SyncRecord] = [:]
        for (position, category) in try database.categories().enumerated() {
            let value = JSONValue.object(["id": .string(category.id), "name": .string(category.name), "instructions": .string(category.instructions), "action": .string(category.action), "icon": .string(category.icon), "countMode": .string(category.countMode), "position": .number(Double(position))])
            records["cat:\(category.id)"] = SyncRecord(updatedAt: category.updatedAt, value: value)
        }
        let kv: [(String, JSONValue)] = [
            ("summaryLanguage", .string(try database.setting("summaryLanguage") ?? "auto")),
            ("uncategorizedAction", .string(try database.setting("uncategorizedAction") ?? "none")),
            ("allowUncategorized", .bool((try database.setting("allowUncategorized") ?? "true") == "true")),
            ("uncategorizedCountMode", .string(try database.setting("uncategorizedCountMode") ?? "unread"))
        ]
        for (key, value) in kv { records["kv:\(key)"] = SyncRecord(updatedAt: 1, value: value) }
        for message in try database.messages() {
            guard let messageId = message.messageId, message.aiSummary != nil || message.aiPriority != nil || message.aiNeedsReply || message.categoryId != nil else { continue }
            let value = JSONValue.object(["categoryId": message.categoryId.map(JSONValue.string) ?? .null, "aiSummary": message.aiSummary.map(JSONValue.string) ?? .null, "aiPriority": message.aiPriority.map { .string($0.rawValue) } ?? .null, "aiNeedsReply": .bool(message.aiNeedsReply)])
            records["ovl:\(messageId)"] = SyncRecord(updatedAt: message.dateMs, value: value)
        }
        return records
    }

    private func applySyncRecords(_ records: [String: SyncRecord]) throws {
        for (key, record) in records {
            guard let value = record.value, case .object(let object) = value else { continue }
            if key.hasPrefix("cat:") {
                guard case .string(let id)? = object["id"], case .string(let name)? = object["name"] else { continue }
                let category = MailCategory(id: id, name: name, instructions: object["instructions"]?.stringValue ?? "", action: object["action"]?.stringValue ?? "none", icon: object["icon"]?.stringValue ?? "Tag", countMode: object["countMode"]?.stringValue ?? "unread", position: Int(object["position"]?.numberValue ?? 0), updatedAt: record.updatedAt)
                try database.saveCategory(category)
            } else if key.hasPrefix("kv:") {
                let name = String(key.dropFirst(3))
                let valueString: String
                if case .string(let text) = value { valueString = text } else if case .bool(let flag) = value { valueString = flag ? "true" : "false" } else { valueString = "\(value)" }
                try database.setSetting(name, value: valueString)
            } else if key.hasPrefix("ovl:") {
                let messageId = String(key.dropFirst(4))
                for message in try database.messages() where message.messageId == messageId {
                    let category = object["categoryId"]?.stringValue
                    let priority = object["aiPriority"]?.stringValue.flatMap(AiPriority.init(rawValue:))
                    let summary = object["aiSummary"]?.stringValue
                    let needsReply: Bool = { if case .bool(let value)? = object["aiNeedsReply"] { return value }; return false }()
                    try database.setAi(message, summary: summary, priority: priority, needsReply: needsReply, categoryId: category)
                }
            }
        }
    }

    private func classifyFailure(_ error: Error) -> MailSyncFailure {
        guard let openMail = error as? OpenMailError else { return .unknown }
        switch openMail {
        case .authentication: return .credentials
        case .connection: return .connection
        case .permission: return .permission
        case .sendUnconfirmed: return .unknown
        default: return .server
        }
    }
}

private extension JSONValue {
    var stringValue: String? { if case .string(let value) = self { return value }; return nil }
    var numberValue: Double? { if case .number(let value) = self { return value }; return nil }
}
