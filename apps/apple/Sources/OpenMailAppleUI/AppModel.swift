import Foundation
import Observation
import OpenMailApple
import SwiftUI

/// Single source of truth for the UI. Owns the store, the sync engine and the
/// categorizer, and exposes the published state the views bind to.
@MainActor
@Observable
public final class AppModel {
    // Data
    public var accounts: [MailAccount] = []
    public var categories: [MailCategory] = []
    public var messages: [MailMessage] = []
    public var preferences = AppPreferences()
    public var aiConfig = AIProviderConfig.openAIDefault
    public var hasAIKey = false
    /// Interface language preference, mirrored so views re-render on change.
    public var uiLanguage: UiLanguage = .system
    /// Bumped whenever the resolved language changes. Views that render
    /// `t(...)` strings key their body on this, because SwiftUI cannot
    /// observe a global function's static state on its own.
    public var i18nRevision = 0
    public var usage: MailStore.AiUsage?

    // Selection & filtering
    public var selectedCategoryId: UUID?
    public var selectedMessage: MailMessage?
    public var searchText = ""
    public var showUnreadOnly = false

    // Status
    public var isSyncing = false
    public var statusMessage: String?
    public var lastSyncDate: Date?
    public var errorMessage: String?
    public var isLoadingBody = false
    public var messageBodies: [String: (html: String?, text: String?)] = [:]
    public var digest: [String]?
    public var isDigesting = false
    public var isAnalyzing = false
    /// The summary shown under a message body, shared between the toolbar
    /// action and the reading pane.
    public var threadSummary: String?
    public var isSummarizing = false
    /// Scope drives which slice of messages the list shows (mirrors the web
    /// build's routes).
    public var scope: MailScope = .allInboxes

    public let store: MailStore
    private let controller = SyncEngineBox()

    public init(store: MailStore) {
        self.store = store
    }

    // MARK: - Bootstrap

    public func bootstrap() {
        do {
            try store.ensureSchema()
            accounts = try store.accounts()
            // Language is resolved before anything renders.
            uiLanguage = store.preferences().uiLanguage
            I18n.setLanguage(uiLanguage)
            i18nRevision += 1
            categories = try store.categories()
            preferences = store.preferences()
            hasAIKey = KeychainStore.has(account: KeychainStore.aiAPIKeyAccount)
            if let json = UserDefaults.standard.data(forKey: "aiConfig"),
               let config = try? JSONDecoder().decode(AIProviderConfig.self, from: json) {
                aiConfig = config
            }
            usage = try store.usage()
            reloadMessages()
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    private func syncEngine() -> SyncEngine {
        let store = self.store
        return SyncEngine(store: store, categorizer: { [weak self] messages in
            guard let self else { return }
            let config: AIProviderConfig? = self.hasAIKey ? self.aiConfig : nil
            let key = KeychainStore.read(account: KeychainStore.aiAPIKeyAccount)
            let categorizer = AICategorizer(config: config, apiKey: key, store: store)
            let categories = (try? store.categories()) ?? []
            await categorizer.categorize(messages: messages, categories: categories)
            await MainActor.run { self.reloadMessages(); self.usage = try? store.usage() }
        })
    }

    // MARK: - Loading

    public func reloadMessages() {
        do {
            var list = try store.messages(accountId: scopeAccountId, limit: 800)
            switch scope {
            case .important:
                list = list.filter { $0.aiPriority == .high }
            case .needsReply:
                list = list.filter { $0.aiNeedsReply }
            case .completed:
                list = []
            case .archived, .allArchived:
                list = []
            case .category(let id):
                list = list.filter { $0.categoryId == id }
            default:
                break
            }
            if let selectedCategoryId {
                list = list.filter { $0.categoryId == selectedCategoryId }
            }
            if showUnreadOnly {
                list = list.filter { !$0.seen }
            }
            if !searchText.isEmpty {
                let query = searchText.lowercased()
                list = list.filter {
                    ($0.subject ?? "").lowercased().contains(query)
                        || ($0.from?.address ?? "").lowercased().contains(query)
                        || ($0.from?.name ?? "").lowercased().contains(query)
                        || ($0.snippet ?? "").lowercased().contains(query)
                }
            }
            messages = list
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    private var scopeAccountId: UUID? {
        switch scope {
        case .inbox(let id): id
        default: nil
        }
    }

    /// Unread count for a scope, used by the sidebar badges.
    public func unreadCount(matching scope: MailScope) -> Int {
        let all = (try? store.messages(accountId: accountId(for: scope), limit: 5000)) ?? []
        switch scope {
        case .important: return all.filter { !$0.seen && $0.aiPriority == .high }.count
        case .needsReply: return all.filter { !$0.seen && $0.aiNeedsReply }.count
        default: return all.filter { !$0.seen }.count
        }
    }

    private func accountId(for scope: MailScope) -> UUID? {
        switch scope {
        case .inbox(let id): id
        default: nil
        }
    }

    public func count(for categoryId: UUID) -> Int {
        (try? store.messages(accountId: nil, limit: 5000))?.filter { $0.categoryId == categoryId }.count ?? 0
    }

    public var unreadCount: Int {
        (try? store.messages(accountId: nil, limit: 5000))?.filter { !$0.seen }.count ?? 0
    }

    public func account(for message: MailMessage) -> MailAccount? {
        accounts.first { $0.id == message.accountId }
    }

    /// Title of the current mailbox. Mail keeps the window title in the
    /// toolbar; the list header uses this instead of duplicating it.
    public var scopeTitle: String {
        switch scope {
        case .allInboxes: t("nav.allInboxes")
        case .important: t("inbox.important")
        case .needsReply: t("inbox.needsReply")
        case .inbox(let id): accounts.first { $0.id == id }?.title ?? t("nav.inbox")
        case .category(let id): categories.first { $0.id == id }?.name ?? t("nav.categories")
        case .allCompleted: t("nav.recentlyCompleted")
        case .completed(let id): accounts.first { $0.id == id }?.title ?? t("nav.completed")
        case .archived: t("nav.archived")
        case .allArchived: t("nav.allArchived")
        }
    }

    // MARK: - Sync

    public func syncNow() async {
        guard !isSyncing else { return }
        isSyncing = true
        statusMessage = nil
        defer { isSyncing = false; lastSyncDate = Date() }
        let summary = await syncEngine().syncAll()
        reloadMessages()
        if !summary.errorMessages.isEmpty {
            errorMessage = summary.errorMessages.joined(separator: "\n")
        } else if summary.added > 0 {
            statusMessage = "\(summary.added) new message\(summary.added == 1 ? "" : "s")"
        } else {
            statusMessage = "Up to date"
        }
    }

    public func startPolling() {
        schedulePoll()
    }

    private func schedulePoll() {
        let minutes = max(preferences.pollMinutes, 1)
        Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(Int64(minutes) * 60))
                await self?.syncNow()
            }
        }
    }

    // MARK: - Reader

    public func open(_ message: MailMessage) async {
        selectedMessage = message
        threadSummary = nil
        if preferences.markReadOnOpen, !message.seen {
            markSeen(message, seen: true)
        }
        guard messageBodies[message.id] == nil else { return }
        isLoadingBody = true
        defer { isLoadingBody = false }
        guard let account = account(for: message) else { return }
        do {
            let loaded = try await syncEngine().loadBody(account: account, message: message)
            messageBodies[message.id] = loaded
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    public func body(for message: MailMessage) -> (html: String?, text: String?)? {
        messageBodies[message.id]
    }

    public func markSeen(_ message: MailMessage, seen: Bool) {
        guard let account = account(for: message) else { return }
        Task {
            do { try await syncEngine().setSeen(account: account, message: message, seen: seen) }
            catch { await MainActor.run { self.errorMessage = error.localizedDescription } }
            await MainActor.run { self.reloadMessages() }
        }
    }

    public func toggleFlag(_ message: MailMessage) {
        if let index = messages.firstIndex(where: { $0.id == message.id }) {
            messages[index].flagged.toggle()
        }
        if selectedMessage?.id == message.id {
            selectedMessage?.flagged.toggle()
        }
    }

    // MARK: - Categories

    public func saveCategory(_ category: MailCategory) {
        try? store.save(category: category)
        categories = (try? store.categories()) ?? []
        reloadMessages()
    }

    public func deleteCategory(_ category: MailCategory) {
        try? store.delete(categoryId: category.id)
        categories = (try? store.categories()) ?? []
        if selectedCategoryId == category.id { selectedCategoryId = nil }
        reloadMessages()
    }

    // MARK: - Accounts

    public func addAccount(_ account: MailAccount, password: String) throws {
        try KeychainStore.save(password, account: KeychainStore.passwordAccountKey(for: account.id))
        try store.save(account: account)
        accounts = try store.accounts()
        Task { await self.syncNow() }
    }

    public func deleteAccount(_ account: MailAccount) {
        KeychainStore.delete(account: KeychainStore.passwordAccountKey(for: account.id))
        try? store.delete(accountId: account.id)
        accounts = (try? store.accounts()) ?? []
        reloadMessages()
    }

    /// Result of the add-account connectivity check: a successful sign-in to
    /// both servers, or the error that stopped it.
    public enum AccountTestOutcome: Sendable {
        case ok(messages: Int)
        case failure(String)
    }

    public func testAccount(_ account: MailAccount, password: String) async -> AccountTestOutcome {
        do {
            let client = IMAPClient()
            try await client.connect(.init(
                host: account.imap.host, port: account.imap.port,
                encryption: account.imap.encryption,
                username: account.loginUser, password: password
            ))
            let status: IMAPClient.MailboxStatus
            do {
                status = try await client.selectInbox()
            } catch {
                await client.logout()
                throw error
            }
            await client.logout()

            // The outgoing server is part of the same promise: signing in to
            // it catches a wrong SMTP password or host before the account is
            // saved.
            try await SMTPSender().verify(.init(
                host: account.smtp.host, port: account.smtp.port,
                encryption: account.smtp.encryption,
                username: account.loginUser, password: password,
                from: account.email
            ))
            return .ok(messages: status.exists)
        } catch {
            return .failure(error.localizedDescription)
        }
    }

    // MARK: - AI

    public func setLanguage(_ preference: UiLanguage) {
        I18n.setLanguage(preference)
        // `uiLanguage` and `i18nRevision` are observed, so assigning them
        // after the switch forces every view that reads `t(...)` to
        // re-evaluate its body.
        uiLanguage = preference
        i18nRevision += 1
        var next = preferences
        next.uiLanguage = preference
        save(preferences: next)
    }

    public func clearAIKey() {
        KeychainStore.delete(account: KeychainStore.aiAPIKeyAccount)
        hasAIKey = false
    }

    public func saveAI(config: AIProviderConfig, apiKey: String?) {
        aiConfig = config
        if let data = try? JSONEncoder().encode(config) {
            UserDefaults.standard.set(data, forKey: "aiConfig")
        }
        if let apiKey {
            try? KeychainStore.save(apiKey, account: KeychainStore.aiAPIKeyAccount)
            hasAIKey = !apiKey.isEmpty
        }
        if apiKey?.isEmpty == true {
            KeychainStore.delete(account: KeychainStore.aiAPIKeyAccount)
            hasAIKey = false
        }
    }

    /// The AI key is read once per launch (see KeychainStore's cache) and
    /// reused here, so opening a summary never touches the keychain again.
    private var aiKey: String? {
        hasAIKey ? KeychainStore.read(account: KeychainStore.aiAPIKeyAccount) : nil
    }

    public func summarize(_ message: MailMessage) async -> String? {
        let categorizer = AICategorizer(config: aiConfig, apiKey: aiKey, store: store)
        return await categorizer.summarize(message)
    }

    /// Runs the summarize action from the window toolbar and publishes the
    /// result to the reading pane.
    public func summarizeThread(_ message: MailMessage) async {
        guard !isSummarizing else { return }
        isSummarizing = true
        defer { isSummarizing = false }
        threadSummary = await summarize(message)
    }

    public func draftReply(to message: MailMessage, instruction: String) async -> String? {
        let categorizer = AICategorizer(config: aiConfig, apiKey: aiKey, store: store)
        return await categorizer.draftReply(to: message, instruction: instruction)
    }

    // MARK: - Batch actions (list toolbar)

    /// Icon-only delete for the reading pane toolbar, mirroring Mail's trash
    /// button. Removes the row locally and the selection with it.
    public func deleteMessageRow(_ message: MailMessage) {
        guard let account = account(for: message) else { return }
        Task {
            do { try await syncEngine().perform(action: .delete, account: account, message: message) }
            catch { await MainActor.run { self.errorMessage = error.localizedDescription } }
            await MainActor.run {
                if self.selectedMessage?.id == message.id { self.selectedMessage = nil }
                if let index = self.messages.firstIndex(where: { $0.id == message.id }) {
                    self.messages.remove(at: index)
                }
            }
        }
    }

    public func markAllVisibleCompleted() {
        for message in messages where !message.seen {
            markSeen(message, seen: true)
        }
    }

    public func analyzeCurrentView() async {
        guard hasAIKey, !isAnalyzing else { return }
        isAnalyzing = true
        defer { isAnalyzing = false }
        let categorizer = AICategorizer(config: aiConfig, apiKey: aiKey, store: store)
        await categorizer.categorize(messages: messages, categories: categories)
        reloadMessages()
        usage = try? store.usage()
    }

    public func digestCurrentView() async {
        guard hasAIKey, !isDigesting else { return }
        isDigesting = true
        defer { isDigesting = false }
        let categorizer = AICategorizer(config: aiConfig, apiKey: aiKey, store: store)
        let points = await categorizer.digest(messages: messages)
        digest = points
    }

    // MARK: - Preferences

    public func save(preferences next: AppPreferences) {
        preferences = next
        try? store.save(preferences: next)
    }
}

/// Keeps a single sync engine instance alive across calls.
private final class SyncEngineBox: @unchecked Sendable {}
