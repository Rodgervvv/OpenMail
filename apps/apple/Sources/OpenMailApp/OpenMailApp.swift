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
        .defaultSize(width: 1240, height: 820)
        .commands {
            MailCommands(model: model)
        }

        // Settings is a real window of its own (a plain `Window` scene keeps
        // close, minimize and zoom all active, which a `Settings` scene
        // disables). ⌘, opens it through the command below.
        Window("OpenMail", id: "settings") {
            SettingsView()
                .environment(model)
                .appAppearance(model.preferences.theme)
                .navigationTitle(t("nav.settings"))
        }
        .defaultSize(width: 760, height: 620)
        .windowResizability(.contentMinSize)
    }
}

struct RootView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.openWindow) private var openWindow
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
        .navigationTitle("")
        .id(model.i18nRevision)
        .toolbar {
            // Mail's toolbar: compose on the left, then grouped capsules of
            // actions, with search trailing. `ControlGroup` gives the same
            // native segmented capsule Mail uses (one rounded container with
            // hairline separators), instead of free-floating icons.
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
            ToolbarItem(placement: .primaryAction) {
                ControlGroup {
                    Button {
                        Task { await model.syncNow() }
                    } label: {
                        if model.isSyncing { ProgressView().controlSize(.small) }
                        else { Image(systemName: "arrow.clockwise") }
                    }
                    .help(model.isSyncing ? t("nav.fetchingAll") : t("nav.fetchAll"))
                    .disabled(model.isSyncing || model.accounts.isEmpty)

                    Button {
                        model.showUnreadOnly.toggle()
                        model.reloadMessages()
                    } label: {
                        Image(systemName: model.showUnreadOnly
                              ? "line.3.horizontal.decrease.circle.fill"
                              : "line.3.horizontal.decrease.circle")
                    }
                    .help(t("inbox.showUnreadOnly"))

                    Button {
                        model.markAllVisibleCompleted()
                    } label: { Image(systemName: "checkmark.circle") }
                    .disabled(model.messages.isEmpty)
                    .help(t("inbox.completeAll"))
                }
            }
            if let message = model.selectedMessage {
                ToolbarItem(placement: .primaryAction) {
                    ControlGroup {
                        Button {
                            composeMode = .reply(message)
                            showingComposeSheet = true
                        } label: { Image(systemName: "arrowshape.turn.up.left") }
                            .help(t("inbox.reply"))
                        Button {
                            composeMode = .replyAll(message)
                            showingComposeSheet = true
                        } label: { Image(systemName: "arrowshape.turn.up.left.2") }
                            .help(t("inbox.replyAll"))
                        Button {
                            composeMode = .forward(message)
                            showingComposeSheet = true
                        } label: { Image(systemName: "arrowshape.turn.up.right") }
                            .help(t("inbox.forward"))
                    }
                }
                ToolbarItem(placement: .primaryAction) {
                    ControlGroup {
                        Button { model.toggleFlag(message) } label: {
                            Image(systemName: message.flagged ? "flag.fill" : "flag")
                        }
                        .help(t("inbox.markImportant"))
                        Button { model.deleteMessageRow(message) } label: {
                            Image(systemName: "trash")
                        }
                        .help(t("categories.actionDelete"))
                    }
                }
            }
            ToolbarItem(placement: .primaryAction) {
                Menu {
                    if let message = model.selectedMessage {
                        Button(message.seen ? t("inbox.markAsUnread") : t("inbox.markAsRead")) {
                            model.markSeen(message, seen: !message.seen)
                        }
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
                    Button(t("nav.settings")) { openWindow(id: "settings") }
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
        .sheet(isPresented: $showingComposeSheet) {
            ComposeView(mode: composeMode, isPresented: $showingComposeSheet)
                .environment(model)
        }
    }
}

struct MailCommands: Commands {
    let model: AppModel
    @Environment(\.openWindow) private var openWindow

    var body: some Commands {
        // Menu titles are static strings to AppKit, so read the revision
        // explicitly: it makes SwiftUI observe it and rebuild the menu bar
        // when the interface language changes.
        let _ = model.i18nRevision
        // SwiftUI derives "New OpenMail Window" from the bundle name, which
        // stays half-English in a Chinese menu. Replacing it gives a title
        // from the string tables, and keeps the same action and shortcut.
        CommandGroup(replacing: .newItem) {
            Button(t("nav.newWindow")) { openWindow(id: "main") }
                .keyboardShortcut("n", modifiers: .command)
        }
        CommandGroup(replacing: .appSettings) {
            Button(t("nav.settings")) { openWindow(id: "settings") }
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
