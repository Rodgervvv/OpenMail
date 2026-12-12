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

        Settings {
            SettingsView()
                .environment(model)
                .appAppearance(model.preferences.theme)
        }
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
        .sheet(isPresented: $showingCompose) {
            ComposeView(mode: .new, isPresented: $showingCompose).environment(model)
        }
        .safeAreaInset(edge: .bottom) {
            if let status = model.statusMessage ?? model.errorMessage {
                StatusBar(text: status, isError: model.errorMessage != nil)
            }
        }
    }

    private var windowTitle: String {
        if model.accounts.count == 1 { return model.accounts[0].title }
        return "OpenMail"
    }
}

/// A slim status strip at the bottom, matching the web build's footer.
struct StatusBar: View {
    let text: String
    let isError: Bool

    var body: some View {
        HStack(spacing: 6) {
            Circle()
                .fill(isError ? Color.red : Color.green.opacity(0.8))
                .frame(width: 6, height: 6)
            Text(text)
                .font(.system(size: 11))
                .foregroundStyle(isError ? .red : Theme.secondary)
                .lineLimit(1)
            Spacer()
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 5)
        .background(.bar)
    }
}

struct MailCommands: Commands {
    let model: AppModel

    var body: some Commands {
        CommandMenu("邮件") {
            Button("收取新邮件") { Task { await model.syncNow() } }
                .keyboardShortcut("r", modifiers: .command)
            Divider()
            Button("标记为已读") {
                if let message = model.selectedMessage { model.markSeen(message, seen: true) }
            }
            .keyboardShortcut("u", modifiers: [.command, .shift])
            Button("标记为未读") {
                if let message = model.selectedMessage { model.markSeen(message, seen: false) }
            }
            Button("切换旗标") {
                if let message = model.selectedMessage { model.toggleFlag(message) }
            }
            .keyboardShortcut("l", modifiers: [.command, .shift])
        }
        CommandMenu("AI") {
            Button("汇总当前视图") { Task { await model.digestCurrentView() } }
                .keyboardShortcut("d", modifiers: [.command, .shift])
            Button("分析当前视图全部") { Task { await model.analyzeCurrentView() } }
        }
    }
}
