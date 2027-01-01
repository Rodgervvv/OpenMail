import SwiftUI

struct SettingsView: View {
    @EnvironmentObject private var model: AppModel
    @State private var showAddAccount = false

    var body: some View {
        Form {
            Section {
                if model.accounts.isEmpty {
                    Button {
                        showAddAccount = true
                    } label: {
                        Label(model.text("accounts.add", fallback: "Add mail account"), systemImage: "plus.circle.fill")
                    }
                } else {
                    ForEach(model.accounts) { account in
                        NavigationLink {
                            AccountDetailView(account: account)
                        } label: {
                            AccountSettingsRow(account: account)
                        }
                    }
                    Button {
                        showAddAccount = true
                    } label: {
                        Label(model.text("accounts.add", fallback: "Add mail account"), systemImage: "plus")
                    }
                }
            } header: {
                Text(model.text("accounts.title", fallback: "Mail accounts"))
            } footer: {
                Text("Passwords are stored in the system Keychain and are never written to the mail database.")
            }

            Section("Intelligence") {
                NavigationLink {
                    AiSettingsView()
                } label: {
                    SettingsLinkRow(
                        title: "AI assistant",
                        subtitle: model.aiConfig.enabled
                            ? "\(model.aiConfig.apiProtocol.title) · \(model.aiConfig.model)"
                            : "Off",
                        systemImage: "sparkles",
                        tint: .purple
                    )
                }
                NavigationLink {
                    SmartBoardSettingsView()
                } label: {
                    SettingsLinkRow(
                        title: "Smart boards and categories",
                        subtitle: "\(model.boards.filter(\.enabled).count) enabled · \(model.categories.count) categories",
                        systemImage: "square.grid.2x2",
                        tint: .blue
                    )
                }
            }

            Section("Devices") {
                NavigationLink {
                    WebDavSettingsView()
                } label: {
                    SettingsLinkRow(
                        title: "Cross-device sync",
                        subtitle: model.webDavConfig.enabled ? "WebDAV enabled" : "Not configured",
                        systemImage: "arrow.triangle.2.circlepath",
                        tint: .green
                    )
                }
            }

            Section(model.text("settings.navAppearance", fallback: "Appearance")) {
                Picker("Language", selection: Binding(
                    get: { model.language },
                    set: { model.setLanguage($0) }
                )) {
                    ForEach(AppLanguage.allCases, id: \.self) { language in
                        Text(language.title).tag(language)
                    }
                }
                Picker("Theme", selection: Binding(
                    get: { model.theme },
                    set: { model.setTheme($0) }
                )) {
                    Label("System", systemImage: "circle.lefthalf.filled").tag("system")
                    Label("Light", systemImage: "sun.max").tag("light")
                    Label("Dark", systemImage: "moon").tag("dark")
                }
            }

            Section("Privacy and storage") {
                Toggle("Notify me when new mail arrives", isOn: Binding(
                    get: { model.notificationsEnabled },
                    set: { value in Task { await model.setNotificationsEnabled(value) } }
                ))
                Label("Mail cache stays in this app's protected container.", systemImage: "lock.shield")
                    .font(.footnote)
                Label("Remote HTML content is blocked by default. Scripts and event handlers are removed.", systemImage: "eye.slash")
                    .font(.footnote)
            }

            Section("About") {
                LabeledContent("App", value: "OpenMail Mobile")
                LabeledContent("Version", value: appVersion)
                LabeledContent("Shared contracts", value: "OMSYNC1")
                Text("Native SwiftUI client using IMAP, SMTP, local SQLite, Keychain, and the same provider and smart-board contracts as OpenMail desktop.")
                    .font(.footnote)
                    .foregroundStyle(.secondary)
            }
        }
        .navigationTitle(model.text("nav.settings", fallback: "Settings"))
        .sheet(isPresented: $showAddAccount) {
            NavigationStack {
                AddAccountView()
            }
            .environmentObject(model)
        }
        .onReceive(NotificationCenter.default.publisher(for: .openMailShowAccounts)) { _ in
            showAddAccount = true
        }
    }

    private var appVersion: String {
        let short = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "1.0"
        let build = Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String ?? "1"
        return "\(short) (\(build))"
    }
}

private struct AccountSettingsRow: View {
    let account: MailAccount

    var body: some View {
        HStack(spacing: 12) {
            Circle()
                .fill(Color.accentColor.opacity(0.14))
                .frame(width: 38, height: 38)
                .overlay {
                    Text(String(account.title.prefix(1)).uppercased())
                        .font(.headline)
                        .foregroundStyle(Color.accentColor)
                }
            VStack(alignment: .leading, spacing: 2) {
                Text(account.title)
                    .font(.body.weight(.medium))
                Text(account.email)
                    .font(.caption)
                    .foregroundStyle(.secondary)
                    .lineLimit(1)
            }
        }
    }
}

private struct SettingsLinkRow: View {
    let title: String
    let subtitle: String
    let systemImage: String
    let tint: Color

    var body: some View {
        HStack(spacing: 12) {
            Image(systemName: systemImage)
                .font(.body.weight(.semibold))
                .foregroundStyle(tint)
                .frame(width: 32, height: 32)
                .background(tint.opacity(0.12), in: RoundedRectangle(cornerRadius: 9))
            VStack(alignment: .leading, spacing: 2) {
                Text(title)
                Text(subtitle)
                    .font(.caption)
                    .foregroundStyle(.secondary)
                    .lineLimit(1)
            }
        }
    }
}

struct AccountDetailView: View {
    @EnvironmentObject private var model: AppModel
    @Environment(\.dismiss) private var dismiss
    let account: MailAccount
    @State private var confirmDelete = false

    var body: some View {
        Form {
            Section("Account") {
                LabeledContent("Name", value: account.title)
                LabeledContent("Email", value: account.email)
                LabeledContent("Username", value: account.loginUser)
                LabeledContent("Provider", value: account.providerId)
            }
            Section("Incoming mail · IMAP") {
                LabeledContent("Server", value: account.imap.host)
                LabeledContent("Port", value: "\(account.imap.port)")
                LabeledContent("Security", value: account.imap.encryption.title)
            }
            Section("Outgoing mail · SMTP") {
                LabeledContent("Server", value: account.smtp.host)
                LabeledContent("Port", value: "\(account.smtp.port)")
                LabeledContent("Security", value: account.smtp.encryption.title)
            }
            Section {
                Button("Remove account", role: .destructive) {
                    confirmDelete = true
                }
            } footer: {
                Text("Removing an account deletes its password from Keychain and its cached messages from this device. Mail on the server is not changed.")
            }
        }
        .navigationTitle(account.title)
        .navigationBarTitleDisplayMode(.inline)
        .confirmationDialog(
            "Remove \(account.email)?",
            isPresented: $confirmDelete,
            titleVisibility: .visible
        ) {
            Button("Remove account", role: .destructive) {
                Task {
                    await model.removeAccount(account)
                    dismiss()
                }
            }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text("Cached messages and the saved password will be deleted from this device.")
        }
    }
}

struct AiSettingsView: View {
    @EnvironmentObject private var model: AppModel
    @State private var config = AiConfig()
    @State private var apiKey = ""
    @State private var testResult: String?
    @State private var testing = false
    @State private var saving = false

    var body: some View {
        Form {
            Section {
                Toggle("Enable AI features", isOn: $config.enabled)
                Picker("Protocol", selection: $config.apiProtocol) {
                    ForEach(AiApiProtocol.allCases, id: \.self) { item in
                        Text(item.title).tag(item)
                    }
                }
                TextField("Base URL", text: $config.baseUrl)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    .keyboardType(.URL)
                TextField("Model", text: $config.model)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
            } header: {
                Text("Connection")
            } footer: {
                Text("The endpoint must be compatible with the selected protocol. Requests leave only when you test, classify, summarize, or use AI writing tools.")
            }

            Section("Authentication") {
                Picker("Mode", selection: $config.authMode) {
                    Text("Bearer").tag("bearer")
                    Text("x-api-key").tag("x-api-key")
                    Text("No authentication").tag("none")
                }
                SecureField("API key", text: $apiKey)
                    .textContentType(.password)
                Text("Leave this blank to keep the API key already stored in Keychain.")
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }

            Section("Extra headers") {
                TextEditor(text: $config.extraHeaders)
                    .font(.system(.footnote, design: .monospaced))
                    .frame(minHeight: 90)
                Text("One Name: Value header per line. Use ${apiKey} to reference the stored key without exposing it.")
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }

            if let testResult {
                Section("Connection test") {
                    Label(testResult, systemImage: "checkmark.circle.fill")
                        .foregroundStyle(.green)
                }
            }

            Section {
                Button {
                    Task {
                        testing = true
                        defer { testing = false }
                        if await model.testAi(config: config, apiKey: apiKey) {
                            testResult = model.statusMessage ?? "Connection succeeded"
                        }
                    }
                } label: {
                    if testing {
                        Label("Testing…", systemImage: "hourglass")
                    } else {
                        Label("Test connection", systemImage: "network")
                    }
                }
                .disabled(testing || saving || config.model.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)

                Button {
                    Task {
                        saving = true
                        defer { saving = false }
                        await model.saveAiConfig(config, apiKey: apiKey)
                        apiKey = ""
                    }
                } label: {
                    Label(saving ? "Saving…" : "Save AI settings", systemImage: "checkmark")
                }
                .disabled(saving)
            }
        }
        .navigationTitle("AI assistant")
        .navigationBarTitleDisplayMode(.inline)
        .onAppear {
            config = model.aiConfig
        }
    }
}

struct WebDavSettingsView: View {
    @EnvironmentObject private var model: AppModel
    @State private var config = WebDavConfig()
    @State private var serverPassword = ""
    @State private var passphrase = ""
    @State private var saving = false
    @State private var syncing = false

    var body: some View {
        Form {
            Section {
                Toggle("Enable cross-device sync", isOn: $config.enabled)
                TextField("WebDAV URL", text: $config.url)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    .keyboardType(.URL)
                TextField("Username", text: $config.username)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                SecureField("Password or app password", text: $serverPassword)
                    .textContentType(.password)
                TextField("Remote directory", text: $config.directory)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                Toggle("Allow self-signed certificate", isOn: $config.allowSelfSigned)
            } header: {
                Text("WebDAV server")
            } footer: {
                Text("Snapshots contain categories, preferences, smart-board overlays, and AI metadata. Message bodies and mail credentials are excluded.")
            }

            Section("Encryption") {
                SecureField("Sync passphrase", text: $passphrase)
                    .textContentType(.newPassword)
                Text("The same passphrase is required on every device. It is stored in Keychain and never uploaded. OMSYNC1 uses scrypt and AES-256-GCM.")
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }

            Section("Device") {
                LabeledContent("Device ID", value: String(config.deviceId.prefix(8)) + "…")
                LabeledContent("Last sync") {
                    Text(config.lastSyncAt.map(formatDate) ?? model.text("common.never", fallback: "Never"))
                }
            }

            Section {
                Button {
                    Task {
                        saving = true
                        defer { saving = false }
                        await model.saveWebDav(config, password: serverPassword, passphrase: passphrase)
                        serverPassword = ""
                        passphrase = ""
                    }
                } label: {
                    Label(saving ? "Saving…" : "Save sync settings", systemImage: "checkmark")
                }
                .disabled(saving || syncing)

                Button {
                    Task {
                        syncing = true
                        defer { syncing = false }
                        await model.syncNow()
                        config = model.webDavConfig
                    }
                } label: {
                    Label(syncing ? "Syncing…" : "Sync now", systemImage: "arrow.triangle.2.circlepath")
                }
                .disabled(syncing || !config.enabled || config.url.isEmpty)
            }
        }
        .navigationTitle("Cross-device sync")
        .navigationBarTitleDisplayMode(.inline)
        .onAppear {
            config = model.webDavConfig
        }
    }

    private func formatDate(_ milliseconds: Int64) -> String {
        Date(timeIntervalSince1970: Double(milliseconds) / 1000).formatted(date: .abbreviated, time: .shortened)
    }
}

struct SmartBoardSettingsView: View {
    @EnvironmentObject private var model: AppModel
    @State private var boardDescription = ""
    @State private var categoryName = ""
    @State private var categoryInstructions = ""
    @State private var categoryAction = "none"

    var body: some View {
        Form {
            Section {
                ForEach(model.boards) { board in
                    Toggle(isOn: Binding(
                        get: { board.enabled },
                        set: { value in Task { await model.toggleBoard(board, enabled: value) } }
                    )) {
                        VStack(alignment: .leading, spacing: 2) {
                            Text(displayTitle(board))
                            Text(board.description)
                                .font(.caption)
                                .foregroundStyle(.secondary)
                        }
                    }
                }
            } header: {
                Text("Smart boards")
            } footer: {
                Text("Board actions are independent. Completing a message in one board does not complete it in another.")
            }

            Section("Create a board") {
                TextField("Describe what this board should collect", text: $boardDescription, axis: .vertical)
                    .lineLimit(2...4)
                Button {
                    let description = boardDescription
                    boardDescription = ""
                    Task { await model.addCustomBoard(description: description) }
                } label: {
                    Label("Create from description", systemImage: "plus")
                }
                .disabled(boardDescription.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                Text("Examples: invoices, flight changes, orders with a deadline, or a sender or keyword.")
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }

            Section("Categories") {
                if model.categories.isEmpty {
                    Text("No custom categories yet.")
                        .foregroundStyle(.secondary)
                } else {
                    ForEach(model.categories) { category in
                        LabeledContent(category.name, value: category.action == "none" ? "AI only" : category.action)
                    }
                }
                TextField("Category name", text: $categoryName)
                TextField("Instructions for AI classification", text: $categoryInstructions, axis: .vertical)
                    .lineLimit(2...4)
                Picker("Action", selection: $categoryAction) {
                    Text("No automatic action").tag("none")
                    Text("Mark complete").tag("complete")
                    Text("Suppress from boards").tag("suppress")
                }
                Button {
                    let category = MailCategory(
                        name: categoryName.trimmingCharacters(in: .whitespacesAndNewlines),
                        instructions: categoryInstructions,
                        action: categoryAction,
                        position: model.categories.count
                    )
                    categoryName = ""
                    categoryInstructions = ""
                    categoryAction = "none"
                    Task { await model.saveCategory(category) }
                } label: {
                    Label("Add category", systemImage: "tag")
                }
                .disabled(categoryName.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
            }
        }
        .navigationTitle("Smart boards")
        .navigationBarTitleDisplayMode(.inline)
    }

    private func displayTitle(_ board: BoardDefinition) -> String {
        switch board.id {
        case "important": return model.text("inbox.important", fallback: "Important")
        case "pending": return model.text("boards.pending", fallback: "Needs reply")
        case "verification": return model.text("inbox.verification", fallback: "Verification codes")
        default: return board.title
        }
    }
}
