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

    /// Development helper: adds an account pointing at Tools/mock-imap.mjs.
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
        let category = MailCategory(name: "Work", prompt: "Anything from a colleague or a work tool.", colorHex: "#3B82F6", symbol: "briefcase", sortIndex: 0)
        let updates = MailCategory(name: "Updates", prompt: "Notifications and automated messages.", colorHex: "#8B5CF6", symbol: "bell", sortIndex: 1)
        try? store.save(category: category)
        try? store.save(category: updates)
    }

    var body: some Scene {
        WindowGroup("OpenMail") {
            RootView()
                .environment(model)
                .task {
                    model.bootstrap()
                    model.startPolling()
                    if model.accounts.isEmpty == false { await model.syncNow() }
                }
        }
        .windowStyle(.titleBar)
        .windowToolbarStyle(.unified(showsTitle: false))
        .defaultSize(width: 1180, height: 780)
        .commands {
            MailCommands(model: model)
        }

        Settings {
            SettingsView()
                .environment(model)
        }
    }
}

struct RootView: View {
    @Environment(AppModel.self) private var model
    @State private var showingSettings = false
    @State private var showingCompose = false

    var body: some View {
        NavigationSplitView {
            SidebarView(showingSettings: $showingSettings, showingCompose: $showingCompose)
                .navigationSplitViewColumnWidth(min: 200, ideal: 230, max: 300)
        } content: {
            MailListView()
                .navigationSplitViewColumnWidth(min: 260, ideal: 340, max: 460)
        } detail: {
            ReaderView()
        }
        .navigationTitle(model.accounts.count == 1 ? model.accounts[0].title : "OpenMail")
        .sheet(isPresented: $showingSettings) {
            SettingsView().environment(model)
        }
        .sheet(isPresented: $showingCompose) {
            ComposeView(mode: .new, isPresented: $showingCompose).environment(model)
        }
        .safeAreaInset(edge: .bottom) {
            if let message = model.statusMessage ?? model.errorMessage {
                Text(message)
                    .font(.system(size: 11))
                    .foregroundStyle(model.errorMessage != nil ? .red : .secondary)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.horizontal, 12).padding(.vertical, 4)
                    .background(.bar)
            }
        }
    }
}

/// The real macOS menu bar, including the Mail and AI menus the Electron build
/// had in the window instead.
struct MailCommands: Commands {
    let model: AppModel

    var body: some Commands {
        CommandGroup(replacing: .newItem) {
            Button("New Message") { }
                .keyboardShortcut("n", modifiers: .command)
                .disabled(true)
        }
        CommandMenu("Mail") {
            Button("Check for New Mail") { Task { await model.syncNow() } }
                .keyboardShortcut("r", modifiers: .command)
            Divider()
            Button("Mark as Read") {
                if let message = model.selectedMessage { model.markSeen(message, seen: true) }
            }
            .keyboardShortcut("u", modifiers: [.command, .shift])
            Button("Mark as Unread") {
                if let message = model.selectedMessage { model.markSeen(message, seen: false) }
            }
            Button("Toggle Flag") {
                if let message = model.selectedMessage { model.toggleFlag(message) }
            }
            .keyboardShortcut("l", modifiers: [.command, .shift])
        }
        CommandMenu("AI") {
            Button("Summarize Selected Message") {
                guard let message = model.selectedMessage else { return }
                Task {
                    if let summary = await model.summarize(message) {
                        model.statusMessage = summary
                    } else {
                        model.errorMessage = "Configure an AI provider in Settings first."
                    }
                }
            }
        }
        CommandGroup(after: .toolbar) {
            Button("Show Unread Only") {
                model.showUnreadOnly.toggle()
                model.reloadMessages()
            }
        }
    }
}
