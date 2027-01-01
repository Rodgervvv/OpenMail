import Foundation
import SwiftUI

@MainActor
final class AppModel: ObservableObject {
    let database: MailDatabase?
    let repository: MailRepository?
    let providers: ProviderCatalog?
    let catalog: MessageCatalog?

    @Published var accounts: [MailAccount] = []
    @Published var messages: [MailMessage] = []
    @Published var drafts: [EmailDraft] = []
    @Published var categories: [MailCategory] = []
    @Published var boards: [BoardDefinition] = BoardEngine.defaults()
    @Published var boardViews: [String: BoardView] = [:]
    @Published var selectedView: MailView = .inbox
    @Published var selectedAccountId: String?
    @Published var searchText = ""
    @Published var syncSnapshot = MailSyncSnapshot()
    @Published var aiConfig = AiConfig()
    @Published var webDavConfig = WebDavConfig()
    @Published var language: AppLanguage
    @Published var theme = "system"
    @Published var notificationsEnabled = false
    @Published var isLoading = true
    @Published var isRefreshing = false
    @Published var isBusy = false
    @Published var errorMessage: String?
    @Published var statusMessage: String?
    @Published var showCompose = false
    @Published var composeDraft: EmailDraft?

    init(databasePath: String? = nil, secrets: SecretStore = KeychainStore(), transport: MailTransport = SystemMailTransport()) {
        let path = databasePath ?? Self.defaultDatabasePath()
        let database = try? MailDatabase(path: path)
        self.database = database
        self.repository = database.map { MailRepository(database: $0, secrets: secrets, transport: transport) }
        self.providers = try? ProviderCatalog()
        self.catalog = try? MessageCatalog()
        let systemLanguage = Locale.preferredLanguages.first?.lowercased().hasPrefix("zh") == true ? AppLanguage.chinese : .english
        let storedLanguage = database.flatMap { try? $0.setting("uiLanguage") }.flatMap(AppLanguage.init(rawValue:)) ?? systemLanguage
        self.language = storedLanguage
        if database == nil { self.errorMessage = "Unable to open the local mail database." }
    }

    private static func defaultDatabasePath() -> String {
        let base = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first ?? URL(fileURLWithPath: NSTemporaryDirectory())
        let directory = base.appendingPathComponent("OpenMail", isDirectory: true)
        try? FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        return directory.appendingPathComponent("cache.sqlite").path
    }

    func text(_ key: String, fallback: String) -> String {
        catalog?.text(key, language: language, fallback: fallback) ?? fallback
    }

    func bootstrap() async {
        guard let repository else { isLoading = false; return }
        do {
            accounts = try await repository.accounts()
            if let stored = try database?.setting("aiConfig"), let data = stored.data(using: .utf8), let config = try? JSONDecoder().decode(AiConfig.self, from: data) { aiConfig = config }
            webDavConfig = try await repository.webDavConfig()
            theme = (try database?.setting("theme")) ?? "system"
            notificationsEnabled = (try database?.setting("notificationsEnabled")) == "true"
            await reloadAll()
        } catch {
            errorMessage = error.localizedDescription
        }
        isLoading = false
    }

    func reloadAll() async {
        await reloadMessages()
        drafts = (try? await repository?.drafts()) ?? []
        categories = (try? await repository?.categories()) ?? []
        syncSnapshot = await repository?.syncSnapshot ?? MailSyncSnapshot()
        let customData = (try? database?.setting("customBoards"))?.data(using: .utf8)
        let custom = customData.flatMap { try? JSONDecoder().decode([BoardDefinition].self, from: $0) } ?? []
        boards = BoardEngine.mergeDefinitions(custom)
        await reloadBoards()
    }

    func reloadMessages() async {
        guard let repository else { return }
        messages = (try? await repository.messages(accountId: selectedAccountId, view: selectedView, search: searchText.trimmingCharacters(in: .whitespacesAndNewlines))) ?? []
    }

    func reloadBoards() async {
        guard let repository else { return }
        var next: [String: BoardView] = [:]
        for board in boards {
            if let view = try? await repository.boardView(board, messages: messages) { next[board.id] = view }
        }
        boardViews = next
    }

    func setView(_ view: MailView) {
        selectedView = view
        Task { await reloadMessages(); await reloadBoards() }
    }

    func setAccount(_ id: String?) {
        selectedAccountId = id
        Task { await reloadMessages(); await reloadBoards() }
    }

    func updateSearch(_ value: String) {
        searchText = value
        Task { await reloadMessages(); await reloadBoards() }
    }

    func refresh() async {
        guard let repository else { return }
        isRefreshing = true
        defer { isRefreshing = false }
        let request = MailFetchRequest(accountIds: selectedAccountId.map { [$0] }, retry: false)
        _ = await repository.refresh(request)
        await reloadAll()
        let failed = syncSnapshot.accounts.flatMap(\.folders.values).filter { $0.phase == "failed" }.count
        statusMessage = failed == 0 ? text("mailSync.checked", fallback: "Mailboxes checked") : "\(failed) folder(s) could not be checked. Cached mail is still available."
    }

    func retryAccount(_ accountId: String) async {
        guard let repository else { return }
        isRefreshing = true
        defer { isRefreshing = false }
        _ = await repository.refresh(MailFetchRequest(accountIds: [accountId], retry: true))
        await reloadAll()
        let account = syncSnapshot.accounts.first(where: { $0.accountId == accountId })
        let failed = account?.folders.values.contains(where: { $0.phase == "failed" }) ?? false
        statusMessage = failed
            ? text("mailSync.retryFailed", fallback: "The account still needs attention. Cached mail remains available.")
            : text("mailSync.upToDate", fallback: "Up to date")
    }

    func addAccount(_ draft: AccountDraft) async -> Bool {
        guard let repository else { return false }
        isBusy = true
        errorMessage = nil
        defer { isBusy = false }
        do {
            _ = try await repository.addAccount(draft)
            accounts = try await repository.accounts()
            await reloadAll()
            return true
        } catch {
            errorMessage = error.localizedDescription
            return false
        }
    }

    func removeAccount(_ account: MailAccount) async {
        guard let repository else { return }
        do { try await repository.removeAccount(account.id); accounts = try await repository.accounts(); await reloadAll() }
        catch { errorMessage = error.localizedDescription }
    }

    func body(for message: MailMessage) async -> MailBody? {
        guard let repository else { return nil }
        do { return try await repository.body(for: message) }
        catch { errorMessage = error.localizedDescription; return nil }
    }

    func markSeen(_ message: MailMessage, seen: Bool) async {
        do { try await repository?.markSeen(message, seen: seen); await reloadAll() }
        catch { errorMessage = error.localizedDescription }
    }

    func markFlagged(_ message: MailMessage, flagged: Bool) async {
        do { try await repository?.markFlagged(message, flagged: flagged); await reloadAll() }
        catch { errorMessage = error.localizedDescription }
    }

    func complete(_ message: MailMessage, completed: Bool = true) async {
        do { try await repository?.setCompleted(message, completed: completed); await reloadAll() }
        catch { errorMessage = error.localizedDescription }
    }

    func archive(_ message: MailMessage, archived: Bool = true) async {
        do { try await repository?.archive(message, archived: archived); await reloadAll() }
        catch { errorMessage = error.localizedDescription }
    }

    func setBoardAction(_ board: BoardDefinition, message: MailMessage, action: String) async {
        do {
            try await repository?.setBoardAction(board.id, message: message, action: action)
            await reloadBoards()
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    func classify(_ message: MailMessage) async {
        guard let repository else { return }
        do { try await repository.classify(message, categories: categories); await reloadAll() }
        catch { errorMessage = error.localizedDescription }
    }

    func summarize(_ message: MailMessage) async -> String? {
        guard let repository else { return nil }
        isBusy = true
        defer { isBusy = false }
        do { return try await repository.summarize(message) }
        catch { errorMessage = error.localizedDescription; return nil }
    }

    func draftReply(to message: MailMessage, instruction: String = "Write a concise, helpful reply.") async -> String? {
        guard let repository else { return nil }
        isBusy = true
        defer { isBusy = false }
        do { return try await repository.draftReply(to: message, instruction: instruction) }
        catch { errorMessage = error.localizedDescription; return nil }
    }

    func rewrite(_ text: String, instruction: String) async -> String? {
        guard let repository else { return nil }
        isBusy = true
        defer { isBusy = false }
        do { return try await repository.rewrite(text, instruction: instruction) }
        catch { errorMessage = error.localizedDescription; return nil }
    }

    func newDraft(accountId: String? = nil, replyTo: MailMessage? = nil) -> EmailDraft {
        let account = accounts.first(where: { $0.id == (accountId ?? replyTo?.accountId) }) ?? accounts.first
        let subject: String
        let quotedBody: String
        if let replyTo {
            let originalSubject = replyTo.subject ?? ""
            subject = originalSubject.hasPrefix("Re:") ? originalSubject : "Re: \(originalSubject)"
            let date = Date(timeIntervalSince1970: Double(replyTo.dateMs) / 1000).formatted()
            let originalBody = replyTo.bodyText ?? ""
            quotedBody = "\n\nOn \(date):\n\(originalBody)"
        } else {
            subject = ""
            quotedBody = ""
        }
        return EmailDraft(
            accountId: account?.id ?? "",
            to: [],
            subject: subject,
            bodyText: quotedBody,
            inReplyToMessageId: replyTo?.messageId
        )
    }

    func openCompose(accountId: String? = nil, replyTo: MailMessage? = nil) {
        composeDraft = newDraft(accountId: accountId, replyTo: replyTo)
        showCompose = true
    }

    func saveDraft(_ draft: EmailDraft) {
        do {
            try database?.saveDraft(draft)
            drafts = (try? database?.drafts()) ?? []
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    func sendDraft(_ draft: EmailDraft) async -> Bool {
        guard let repository else { return false }
        isBusy = true
        errorMessage = nil
        defer { isBusy = false }
        do {
            let outcome = try await repository.sendDraft(draft)
            if outcome == .sent { showCompose = false; composeDraft = nil; await reloadAll(); return true }
            return false
        } catch {
            errorMessage = error.localizedDescription
            await reloadAll()
            return false
        }
    }

    func testAi(config: AiConfig, apiKey: String) async -> Bool {
        isBusy = true; errorMessage = nil; defer { isBusy = false }
        do {
            guard let repository else { throw OpenMailError.notConfigured }
            statusMessage = try await repository.testAi(config: config, apiKey: apiKey.isEmpty ? nil : apiKey)
            return true
        }
        catch { errorMessage = error.localizedDescription; return false }
    }

    func saveAiConfig(_ config: AiConfig, apiKey: String) async {
        do {
            try await repository?.saveAiConfig(config, apiKey: apiKey.isEmpty ? nil : apiKey)
            aiConfig = config
            statusMessage = text("common.saved", fallback: "Saved")
        } catch { errorMessage = error.localizedDescription }
    }

    func saveWebDav(_ config: WebDavConfig, password: String, passphrase: String) async {
        do {
            try await repository?.saveWebDavConfig(config, password: password, passphrase: passphrase)
            webDavConfig = config
            statusMessage = text("common.saved", fallback: "Saved")
        }
        catch { errorMessage = error.localizedDescription }
    }

    func syncNow() async {
        guard let repository else { return }
        isBusy = true; errorMessage = nil; defer { isBusy = false }
        do {
            let result = try await repository.syncNow()
            statusMessage = "Synced with \(result.deviceCount) device(s)"
            webDavConfig = try await repository.webDavConfig()
            await reloadAll()
        } catch { errorMessage = error.localizedDescription }
    }

    func addCustomBoard(description: String) async {
        let title = description.split(separator: " ").prefix(4).joined(separator: " ")
        guard !title.isEmpty else { return }
        let definition = BoardDefinition(id: "custom-\(UUID().uuidString.lowercased())", title: String(title), icon: "Tag", description: description, rule: BoardEngine.localRule(for: description), enabled: true, position: boards.count, builtIn: false, revision: 1)
        boards.append(definition)
        persistBoards()
        await reloadBoards()
    }

    func toggleBoard(_ board: BoardDefinition, enabled: Bool) async {
        guard let index = boards.firstIndex(where: { $0.id == board.id }) else { return }
        boards[index].enabled = enabled
        boards[index].revision += 1
        persistBoards()
        await reloadBoards()
    }

    func saveCategory(_ category: MailCategory) async {
        do {
            try await repository?.saveCategory(category)
            categories = try await repository?.categories() ?? []
            statusMessage = text("common.saved", fallback: "Saved")
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    private func persistBoards() {
        let data = (try? JSONEncoder().encode(boards)) ?? Data("[]".utf8)
        try? database?.setSetting("customBoards", value: String(data: data, encoding: .utf8) ?? "[]")
    }

    func setLanguage(_ value: AppLanguage) {
        language = value
        try? database?.setSetting("uiLanguage", value: value.rawValue)
    }

    func setTheme(_ value: String) {
        theme = value
        try? database?.setSetting("theme", value: value)
    }

    func setNotificationsEnabled(_ value: Bool) async {
        if value {
            let granted = await MailNotifications.requestAuthorization()
            notificationsEnabled = granted
            try? database?.setSetting("notificationsEnabled", value: granted ? "true" : "false")
            if !granted {
                errorMessage = "Notifications are disabled in system settings."
            }
        } else {
            notificationsEnabled = false
            try? database?.setSetting("notificationsEnabled", value: "false")
        }
    }
}
