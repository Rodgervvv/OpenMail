import OpenMailApple
import OpenMailApple
import OpenMailAppleUI
import SwiftUI

@main
struct OpenMailAppMain: App {
    @State private var model: AppModel

    init() {
        let database = (try? Database(url: MailStore.defaultURL()))
            ?? (try! Database(url: MailStore.defaultURL()))
        let store = MailStore(database: database)
        if CommandLine.arguments.contains("--seed-demo") {
            Self.seedDemo(store: store)
        }
        _model = State(initialValue: AppModel(store: store))
    }

    /// Development helper: points the app at Tools/mock-imap.mjs.
    static func seedDemo(store: MailStore) {
        let account = MailAccount(
            displayName: "Mock Mailbox",
            email: "rodger@example.com",
            username: "rodger",
            providerId: "custom",
            imap: ServerEndpoint(host: "127.0.0.1", port: 1993, encryption: .plain),
            smtp: ServerEndpoint(host: "127.0.0.1", port: 1025, encryption: .plain)
        )
        try? KeychainStore.save("test", account: KeychainStore.passwordAccountKey(for: account.id))
        try? store.save(account: account)
        try? store.save(category: MailCategory(name: "Work", prompt: "Anything from a colleague or a work tool.",
                                               colorHex: "#3B82F6", symbol: "briefcase", sortIndex: 0))
        try? store.save(category: MailCategory(name: "Updates", prompt: "Notifications and automated messages.",
                                               colorHex: "#8B5CF6", symbol: "bell", sortIndex: 1))
    }

    var body: some Scene {
        WindowGroup("OpenMail") {
            RootView()
                .environment(model)
                .appAppearance(model.preferences.theme)
                .task {
                    model.bootstrap()
                    model.startPolling()
                    if model.accounts.isEmpty == false { await model.syncNow() }
                }
        }
        .windowStyle(.titleBar)
        .windowToolbarStyle(.unified(showsTitle: false))
        .defaultSize(width: 1240, height: 820)
        .commands {
            MailCommands(model: model)
        }

        // Settings opens as a sheet from the main window so it shares the
        // same model instance; ⌘, is wired through the command below.

    }
}

struct RootView: View {
    @Environment(AppModel.self) private var model
    @State private var showingSettings = false
    @State private var showingCompose = false

    var body: some View {
        @Bindable var model = model
        NavigationSplitView {
            SidebarView(scope: $model.scope, showingSettings: $showingSettings, showingCompose: $showingCompose)
                .navigationSplitViewColumnWidth(
                    min: 180, ideal: Theme.sidebarWidth, max: 260
                )
        } content: {
            MailListView(scope: model.scope)
                .navigationSplitViewColumnWidth(
                    min: Theme.listMinWidth, ideal: Theme.listIdealWidth, max: Theme.listMaxWidth
                )
        } detail: {
            ReaderView()
        }
        .navigationTitle(windowTitle)
        .toolbarBackgroundVisibility(.automatic, for: .windowToolbar)
        .onChange(of: model.scope) { _, _ in model.reloadMessages() }
        .sheet(isPresented: $showingSettings) {
            SettingsView().environment(model)
        }
        .onReceive(NotificationCenter.default.publisher(for: .openSettings)) { _ in
            showingSettings = true
        }
        .sheet(isPresented: $showingCompose) {
            ComposeView(mode: .new, isPresented: $showingCompose).environment(model)
        }

    }

    private var windowTitle: String {
        if model.accounts.count == 1 { return model.accounts[0].title }
        return "OpenMail"
    }
}

extension Notification.Name {
    static let openSettings = Notification.Name("openmail.openSettings")
}

struct MailCommands: Commands {
    let model: AppModel

    var body: some Commands {
        CommandGroup(replacing: .appSettings) {
            Button(t("nav.settings")) { NotificationCenter.default.post(name: .openSettings, object: nil) }
                .keyboardShortcut(",", modifiers: .command)
        }
        CommandMenu(t("mail.menu")) {
            Button(t("nav.fetchAll")) { Task { await model.syncNow() } }
                .keyboardShortcut("r", modifiers: .command)
            Divider()
            Button(t("inbox.markAsRead")) {
                if let message = model.selectedMessage { model.markSeen(message, seen: true) }
            }
            .keyboardShortcut("u", modifiers: [.command, .shift])
            Button(t("inbox.markAsUnread")) {
                if let message = model.selectedMessage { model.markSeen(message, seen: false) }
            }
            Button(t("inbox.markImportant")) {
                if let message = model.selectedMessage { model.toggleFlag(message) }
            }
            .keyboardShortcut("l", modifiers: [.command, .shift])
        }
        CommandMenu(t("mail.aiMenu")) {
            Button(t("inbox.digest")) { Task { await model.digestCurrentView() } }
                .keyboardShortcut("d", modifiers: [.command, .shift])
            Button(t("inbox.analyzeAll")) { Task { await model.analyzeCurrentView() } }
        }
    }
}
