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
        _model = State(initialValue: AppModel(store: store))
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
    @State private var composeMode: ComposeView.Mode = .new
    @State private var showingComposeSheet = false

    var body: some View {
        @Bindable var model = model
        NavigationSplitView {
            SidebarView(scope: $model.scope)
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
        .id(model.i18nRevision)
        .toolbar {
            // Mail's toolbar in one strip: compose at the left, then fetch,
            // list actions and (once a message is open) the reading actions.
            ToolbarItem(placement: .navigation) {
                Button {
                    composeMode = .new
                    showingComposeSheet = true
                } label: {
                    Image(systemName: "square.and.pencil")
                }
                .help(t("nav.newMessage"))
                .disabled(model.accounts.isEmpty)
            }
            ToolbarItemGroup(placement: .primaryAction) {
                Button {
                    Task { await model.syncNow() }
                } label: {
                    if model.isSyncing { ProgressView().controlSize(.small) }
                    else { Image(systemName: "arrow.clockwise") }
                }
                .help(model.isSyncing ? t("nav.fetchingAll") : t("nav.fetchAll"))
                .disabled(model.isSyncing || model.accounts.isEmpty)

                Toggle(isOn: Binding(get: { model.showUnreadOnly },
                                     set: { model.showUnreadOnly = $0; model.reloadMessages() })) {
                    Image(systemName: "line.3.horizontal.decrease.circle")
                }
                .toggleStyle(.button)
                .help(t("inbox.showUnreadOnly"))

                Button {
                    model.markAllVisibleCompleted()
                } label: { Image(systemName: "checkmark.circle") }
                .disabled(model.messages.isEmpty)
                .help(t("inbox.completeAll"))

                if let message = model.selectedMessage {
                    Button {
                        composeMode = .reply(message)
                        showingComposeSheet = true
                    } label: { Image(systemName: "arrowshape.turn.up.left") }
                        .help(t("inbox.reply"))
                    Button {
                        composeMode = .forward(message)
                        showingComposeSheet = true
                    } label: { Image(systemName: "arrowshape.turn.up.right") }
                        .help(t("inbox.forward"))
                    Button { model.toggleFlag(message) } label: {
                        Image(systemName: message.flagged ? "flag.fill" : "flag")
                    }
                    .help(t("inbox.markImportant"))
                    Button { model.deleteMessageRow(message) } label: {
                        Image(systemName: "trash")
                    }
                    .help(t("categories.actionDelete"))
                }

                Menu {
                    if let message = model.selectedMessage {
                        Button(message.seen ? t("inbox.markAsUnread") : t("inbox.markAsRead")) {
                            model.markSeen(message, seen: !message.seen)
                        }
                        Button {
                            composeMode = .replyAll(message)
                            showingComposeSheet = true
                        } label: { Text(t("inbox.replyAll")) }
                        Button {
                            Task { await model.summarizeThread(message) }
                        } label: { Label(t("inbox.summarizeThread"), systemImage: "sparkles") }
                        .disabled(!model.hasAIKey || model.isSummarizing)
                        Divider()
                    }
                    Button {
                        Task { await model.digestCurrentView() }
                    } label: { Label(t("inbox.digest"), systemImage: "book") }
                        .disabled(model.messages.isEmpty || !model.hasAIKey)
                    Button {
                        Task { await model.analyzeCurrentView() }
                    } label: { Label(t("inbox.analyzeAll"), systemImage: "wand.and.stars") }
                        .disabled(model.messages.isEmpty || !model.hasAIKey)
                    Divider()
                    Button(t("nav.settings")) { NotificationCenter.default.post(name: .openSettings, object: nil) }
                } label: {
                    Image(systemName: "ellipsis")
                }
                .menuIndicator(.hidden)
                .help(t("inbox.moreActions"))
            }
        }
        .searchable(text: Binding(
            get: { model.searchText },
            set: { model.searchText = $0; model.reloadMessages() }
        ), placement: .toolbar, prompt: t("common.searchHint"))
        .onChange(of: model.scope) { _, _ in model.reloadMessages() }
        .sheet(isPresented: $showingSettings) {
            SettingsView().environment(model)
        }
        .onReceive(NotificationCenter.default.publisher(for: .openSettings)) { _ in
            showingSettings = true
        }
        .sheet(isPresented: $showingComposeSheet) {
            ComposeView(mode: composeMode, isPresented: $showingComposeSheet)
                .environment(model)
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
