import OpenMailApple
import SwiftUI

public struct SettingsView: View {
    @Environment(AppModel.self) private var model
    @State private var tab: Tab = .accounts

    enum Tab: String, CaseIterable, Identifiable {
        case accounts = "Accounts"
        case categories = "Categories"
        case ai = "AI"
        case sync = "Sync"
        var id: String { rawValue }
        var systemImage: String {
            switch self {
            case .accounts: "person.crop.circle"
            case .categories: "tag"
            case .ai: "sparkles"
            case .sync: "arrow.triangle.2.circlepath"
            }
        }
    }

    public init() {}

    public var body: some View {
        TabView(selection: $tab) {
            AccountsSettings().tabItem { Label("Accounts", systemImage: "person.crop.circle") }
                .tag(Tab.accounts)
            CategoriesSettings().tabItem { Label("Categories", systemImage: "tag") }
                .tag(Tab.categories)
            AISettings().tabItem { Label("AI", systemImage: "sparkles") }
                .tag(Tab.ai)
            SyncSettings().tabItem { Label("Sync", systemImage: "arrow.triangle.2.circlepath") }
                .tag(Tab.sync)
        }
        .frame(width: 640, height: 520)
    }
}

// MARK: - Accounts

struct AccountsSettings: View {
    @Environment(AppModel.self) private var model
    @State private var showingAdd = false

    var body: some View {
        Form {
            Section {
                ForEach(model.accounts) { account in
                    HStack {
                        VStack(alignment: .leading) {
                            Text(account.title).fontWeight(.medium)
                            Text("\(account.imap.host) · \(account.email)")
                                .font(.caption).foregroundStyle(.secondary)
                        }
                        Spacer()
                        Button(role: .destructive) {
                            model.deleteAccount(account)
                        } label: {
                            Image(systemName: "trash")
                        }
                        .buttonStyle(.borderless)
                    }
                }
                Button {
                    showingAdd = true
                } label: {
                    Label("Add account", systemImage: "plus")
                }
            } header: {
                Text("Mail accounts")
            } footer: {
                Text("Credentials are stored in your login keychain.")
                    .font(.caption).foregroundStyle(.secondary)
            }
        }
        .formStyle(.grouped)
        .sheet(isPresented: $showingAdd) {
            AddAccountSheet(isPresented: $showingAdd)
                .environment(model)
        }
    }
}

struct AddAccountSheet: View {
    @Environment(AppModel.self) private var model
    @Binding var isPresented: Bool
    @State private var provider: ProviderPreset = ProviderPreset.all[0]
    @State private var email = ""
    @State private var username = ""
    @State private var password = ""
    @State private var displayName = ""
    @State private var imapHost = ""
    @State private var imapPort = "993"
    @State private var imapEncryption: MailEncryption = .ssl
    @State private var smtpHost = ""
    @State private var smtpPort = "465"
    @State private var smtpEncryption: MailEncryption = .ssl
    @State private var testing = false
    @State private var result: String?
    @State private var saving = false

    var body: some View {
        VStack(spacing: 0) {
            HStack {
                Text("Add a mail account").font(.headline)
                Spacer()
                Button("Cancel") { isPresented = false }
            }
            .padding(12)
            Divider()
            Form {
                Section("Provider") {
                    Picker("Provider", selection: $provider) {
                        ForEach(ProviderPreset.all) { preset in
                            Text(preset.displayName).tag(preset)
                        }
                    }
                    .onChange(of: provider) { _, value in apply(preset: value) }
                    if let hint = provider.hint {
                        Text(hint).font(.caption).foregroundStyle(.secondary)
                    }
                }
                Section("Credentials") {
                    TextField("Email address", text: $email)
                        .onChange(of: email) { _, value in
                            if provider.id == "custom", let match = ProviderPreset.match(email: value) {
                                provider = match
                                apply(preset: match)
                            }
                        }
                    TextField("Username (optional — defaults to email)", text: $username)
                    SecureField("App password", text: $password)
                    TextField("Display name (optional)", text: $displayName)
                }
                Section("Servers") {
                    LabeledContent("IMAP") {
                        HStack {
                            TextField("Host", text: $imapHost)
                            TextField("Port", text: $imapPort).frame(width: 60)
                            Picker("", selection: $imapEncryption) {
                                ForEach(MailEncryption.allCases, id: \.self) { Text($0.title).tag($0) }
                            }.labelsHidden().frame(width: 110)
                        }
                    }
                    LabeledContent("SMTP") {
                        HStack {
                            TextField("Host", text: $smtpHost)
                            TextField("Port", text: $smtpPort).frame(width: 60)
                            Picker("", selection: $smtpEncryption) {
                                ForEach(MailEncryption.allCases, id: \.self) { Text($0.title).tag($0) }
                            }.labelsHidden().frame(width: 110)
                        }
                    }
                }
                if let result {
                    Text(result).font(.caption).foregroundStyle(.secondary)
                }
            }
            .formStyle(.grouped)
            Divider()
            HStack {
                Button {
                    Task { await test() }
                } label: {
                    if testing { ProgressView().controlSize(.small) } else { Text("Test connection") }
                }
                .disabled(testing || imapHost.isEmpty || password.isEmpty)
                Spacer()
                Button("Add account") {
                    Task { await save() }
                }
                .buttonStyle(.borderedProminent)
                .disabled(saving || email.isEmpty || imapHost.isEmpty || smtpHost.isEmpty || password.isEmpty)
            }
            .padding(12)
        }
        .frame(width: 560, height: 620)
        .onAppear { apply(preset: provider) }
    }

    private func apply(preset: ProviderPreset) {
        if preset.id != "custom" {
            imapHost = preset.imap.host
            imapPort = String(preset.imap.port)
            imapEncryption = preset.imap.encryption
            smtpHost = preset.smtp.host
            smtpPort = String(preset.smtp.port)
            smtpEncryption = preset.smtp.encryption
        }
    }

    private func draftAccount() -> MailAccount {
        MailAccount(
            displayName: displayName,
            email: email.trimmingCharacters(in: .whitespaces),
            username: username.trimmingCharacters(in: .whitespaces),
            providerId: provider.id,
            imap: ServerEndpoint(host: imapHost, port: Int(imapPort) ?? 993, encryption: imapEncryption),
            smtp: ServerEndpoint(host: smtpHost, port: Int(smtpPort) ?? 465, encryption: smtpEncryption)
        )
    }

    private func test() async {
        testing = true
        defer { testing = false }
        result = await model.testAccount(draftAccount(), password: password)
    }

    private func save() async {
        saving = true
        defer { saving = false }
        do {
            try model.addAccount(draftAccount(), password: password)
            isPresented = false
        } catch {
            result = error.localizedDescription
        }
    }
}

// MARK: - Categories

struct CategoriesSettings: View {
    @Environment(AppModel.self) private var model
    @State private var editing: MailCategory?

    var body: some View {
        VStack(spacing: 0) {
            List {
                ForEach(model.categories) { category in
                    HStack {
                        Image(systemName: category.symbol).foregroundStyle(Color(hex: category.colorHex))
                        VStack(alignment: .leading) {
                            Text(category.name).fontWeight(.medium)
                            Text(category.prompt.isEmpty ? "No description" : category.prompt)
                                .font(.caption).foregroundStyle(.secondary).lineLimit(1)
                        }
                        Spacer()
                        Button { editing = category } label: { Image(systemName: "pencil") }
                            .buttonStyle(.borderless)
                        Button(role: .destructive) { model.deleteCategory(category) } label: {
                            Image(systemName: "trash")
                        }
                        .buttonStyle(.borderless)
                    }
                }
            }
            Divider()
            HStack {
                Text("Describe each category in plain language — the AI uses it to tag incoming mail.")
                    .font(.caption).foregroundStyle(.secondary)
                Spacer()
                Button {
                    editing = MailCategory(name: "", sortIndex: model.categories.count)
                } label: { Label("Add category", systemImage: "plus") }
            }
            .padding(10)
        }
        .sheet(item: $editing) { category in
            CategoryEditor(category: category, isPresented: Binding(
                get: { editing != nil }, set: { if !$0 { editing = nil } }
            ))
            .environment(model)
        }
    }
}

struct CategoryEditor: View {
    @Environment(AppModel.self) private var model
    @State var category: MailCategory
    @Binding var isPresented: Bool

    init(category: MailCategory, isPresented: Binding<Bool>) {
        _category = State(initialValue: category)
        _isPresented = isPresented
    }

    var body: some View {
        VStack(spacing: 0) {
            HStack {
                Text(category.name.isEmpty ? "New category" : category.name).font(.headline)
                Spacer()
                Button("Cancel") { isPresented = false }
            }.padding(12)
            Divider()
            Form {
                TextField("Name", text: $category.name)
                TextField("What belongs here (plain language)", text: $category.prompt, axis: .vertical)
                    .lineLimit(3...6)
                TextField("SF Symbol", text: $category.symbol)
                TextField("Color (hex)", text: $category.colorHex)
                Picker("Action", selection: $category.action) {
                    ForEach(MailCategory.Action.allCases, id: \.self) { Text($0.title).tag($0) }
                }
            }
            .formStyle(.grouped)
            Divider()
            HStack {
                Spacer()
                Button("Save") {
                    model.saveCategory(category)
                    isPresented = false
                }
                .buttonStyle(.borderedProminent)
                .disabled(category.name.isEmpty)
            }.padding(12)
        }
        .frame(width: 480, height: 420)
    }
}

// MARK: - AI

struct AISettings: View {
    @Environment(AppModel.self) private var model
    @State private var kind: AIProviderConfig.ProtocolKind = .openaiCompatible
    @State private var baseURL = ""
    @State private var modelName = ""
    @State private var auth: AIProviderConfig.AuthMode = .bearer
    @State private var apiKey = ""
    @State private var saved = false
    @State private var testing = false
    @State private var testResult: String?

    var body: some View {
        Form {
            Section {
                Picker("Protocol", selection: $kind) {
                    ForEach(AIProviderConfig.ProtocolKind.allCases, id: \.self) { Text($0.title).tag($0) }
                }
                .onChange(of: kind) { _, value in applyDefault(value) }
                TextField("Base URL", text: $baseURL)
                TextField("Model", text: $modelName)
                Picker("Auth", selection: $auth) {
                    ForEach(AIProviderConfig.AuthMode.allCases, id: \.self) { Text($0.title).tag($0) }
                }
                SecureField("API key", text: $apiKey)
            } header: {
                Text("Provider")
            } footer: {
                Text("Any provider works: the app never assumes a specific vendor. The key is stored in your keychain.")
                    .font(.caption).foregroundStyle(.secondary)
            }
            Section {
                HStack {
                    Button {
                        Task { await test() }
                    } label: {
                        if testing { ProgressView().controlSize(.small) } else { Text("Save & test") }
                    }
                    .disabled(testing || baseURL.isEmpty || modelName.isEmpty)
                    if let testResult {
                        Text(testResult).font(.caption).foregroundStyle(.secondary)
                    }
                }
                if let usage = model.usage {
                    LabeledContent("AI usage", value: "\(usage.count) calls · \(usage.prompt + usage.completion) tokens")
                        .font(.caption)
                }
            }
        }
        .formStyle(.grouped)
        .onAppear {
            kind = model.aiConfig.kind
            baseURL = model.aiConfig.baseURL
            modelName = model.aiConfig.model
            auth = model.aiConfig.auth
        }
    }

    private func applyDefault(_ kind: AIProviderConfig.ProtocolKind) {
        let preset: AIProviderConfig
        switch kind {
        case .anthropic: preset = .anthropicDefault
        case .google: preset = .googleDefault
        case .openaiCompatible: preset = .openAIDefault
        }
        baseURL = preset.baseURL
        modelName = preset.model
        auth = preset.auth
    }

    private func test() async {
        testing = true
        defer { testing = false }
        let config = AIProviderConfig(kind: kind, baseURL: baseURL, model: modelName, auth: auth)
        model.saveAI(config: config, apiKey: apiKey.isEmpty ? nil : apiKey)
        let key = KeychainStore.read(account: KeychainStore.aiAPIKeyAccount) ?? apiKey
        let categorizer = AICategorizer(config: config, apiKey: key, store: model.store)
        let probe = MailMessage(accountId: UUID(), uid: 0, subject: "Test", from: EmailAddress(address: "test@example.com"),
                                date: Date().timeIntervalSince1970 * 1000, snippet: "This is a connectivity test.")
        let reply = await categorizer.summarize(probe)
        testResult = reply == nil ? "Request failed — check the URL, model and key." : "OK — \(reply!.prefix(80))"
    }
}

// MARK: - Sync

struct SyncSettings: View {
    @Environment(AppModel.self) private var model
    @State private var pollMinutes = 5
    @State private var remoteImages = false

    var body: some View {
        Form {
            Section("Mail sync") {
                Stepper("Check every \(pollMinutes) minute\(pollMinutes == 1 ? "" : "s")", value: $pollMinutes, in: 1...1440)
                Toggle("Load remote images", isOn: $remoteImages)
            }
            Section {
                if let date = model.lastSyncDate {
                    LabeledContent("Last sync", value: date.formatted(date: .abbreviated, time: .standard))
                }
                Button("Sync now") { Task { await model.syncNow() } }
                    .disabled(model.isSyncing)
            } footer: {
                Text("IMAP polls the server; the app keeps a local cache so the list opens instantly.")
                    .font(.caption).foregroundStyle(.secondary)
            }
        }
        .formStyle(.grouped)
        .onAppear {
            pollMinutes = model.preferences.pollMinutes
            remoteImages = model.preferences.loadRemoteImages
        }
        .onChange(of: pollMinutes) { _, value in save() }
        .onChange(of: remoteImages) { _, value in save() }
    }

    private func save() {
        var next = model.preferences
        next.pollMinutes = pollMinutes
        next.loadRemoteImages = remoteImages
        model.save(preferences: next)
    }
}
