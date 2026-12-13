import OpenMailApple
import SwiftUI

/// Port of the cross-platform Settings layout: the same seven sections in the
/// same order, built with native macOS controls.
public struct SettingsView: View {
    @Environment(AppModel.self) private var model

    enum Pane: String, CaseIterable, Identifiable {
        case ai, accounts, contacts, categories, sync, appearance, about
        var id: String { rawValue }
        var titleKey: String {
            switch self {
            case .ai: "settings.navAi"
            case .accounts: "settings.navAccounts"
            case .contacts: "settings.navContacts"
            case .categories: "settings.navCategories"
            case .sync: "settings.navSync"
            case .appearance: "settings.navAppearance"
            case .about: "settings.navAbout"
            }
        }
        var symbol: String {
            switch self {
            case .ai: "sparkles"
            case .accounts: "envelope"
            case .contacts: "person.2"
            case .categories: "tag"
            case .sync: "arrow.triangle.2.circlepath"
            case .appearance: "paintpalette"
            case .about: "info.circle"
            }
        }
    }

    @State private var selection: Pane = .ai

    public init() {}

    public var body: some View {
        // A Settings *window* (see the `Window` scene), not a sheet: the
        // system supplies the traffic-light controls. The pane list keeps a
        // fixed width the way `System Settings` does — previously it shared
        // the `HStack` half-and-half with the content, which left a half-
        // empty sidebar and squeezed the detail cards — and the grouped
        // `Form` already supplies the HIG-standard card insets, so no extra
        // padding is stacked on top.
        HStack(spacing: 0) {
            List(selection: $selection) {
                Section {
                    ForEach(Pane.allCases) { pane in
                        Label(t(pane.titleKey), systemImage: pane.symbol).tag(pane)
                    }
                }
            }
            .listStyle(.sidebar)
            .scrollContentBackground(.hidden)
            .frame(width: 200)
            .background(.regularMaterial)

            Divider()

            detail
                .frame(maxWidth: .infinity)
        }
        .frame(minWidth: 720, minHeight: 520)
        // Same refresh trick as the main window: `t(...)` reads static state
        // SwiftUI cannot observe, so a language switch bumps this revision.
        .id(model.i18nRevision)
    }

    @ViewBuilder
    private var detail: some View {
        switch selection {
        case .ai: AISettings()
        case .accounts: AccountsSettings()
        case .contacts: ContactsSettings()
        case .categories: CategoriesSettings()
        case .sync: SyncSettings()
        case .appearance: AppearanceSettings()
        case .about: AboutSettings()
        }
    }
}

// MARK: - AI

struct AISettings: View {
    @Environment(AppModel.self) private var model
    @State private var kind: AIProviderConfig.ProtocolKind = .chatCompletions
    @State private var baseURL = ""
    @State private var modelName = ""
    @State private var auth: AIProviderConfig.AuthMode = .bearer
    @State private var apiKey = ""
    @State private var showKey = false
    @State private var testing = false
    @State private var testResult: String?
    @State private var categorize = true
    @State private var summarize = true
    @State private var draftReplies = true
    @State private var digest = true
    @State private var threadSummary = true
    @State private var rewrite = true
    @State private var modelOptions: [String] = []
    @State private var fetchingModels = false
    @State private var showingModelPicker = false
    @State private var modelFetchError: String?

    var body: some View {
        Form {
            Section {
                Text(t("ai.description")).font(.caption).foregroundStyle(.secondary)
            }

            Section {
                Picker(t("ai.protocol"), selection: $kind) {
                    ForEach(AIProviderConfig.ProtocolKind.allCases, id: \.self) { option in
                        Text(option.title).tag(option)
                    }
                }
                .pickerStyle(.menu)
                .onChange(of: kind) { _, value in applyDefault(value) }
                LabeledContent(t("ai.protocolFamily"), value: t(kind.familyKey))
                TextField(t("ai.baseUrl"), text: $baseURL).textFieldStyle(.roundedBorder)
                Picker(t("ai.authMode"), selection: $auth) {
                    ForEach(AIProviderConfig.AuthMode.allCases, id: \.self) { Text($0.title).tag($0) }
                }
                keyRow
                modelRow
                // The connection test belongs to this card, at its bottom:
                // it verifies exactly what the rows above describe.
                HStack(spacing: 12) {
                    Button {
                        Task { await test() }
                    } label: {
                        if testing { ProgressView().controlSize(.small) } else { Text(t("ai.testConnection")) }
                    }
                    .glassPrimaryAction()
                    .disabled(testing || baseURL.isEmpty || modelName.isEmpty)
                    if let testResult {
                        Text(testResult).font(.caption).foregroundStyle(.secondary)
                    }
                    Spacer(minLength: 0)
                }
            } header: {
                Text(t("ai.title"))
            } footer: {
                Text(t("ai.protocolHintEndpoint")).font(.caption).foregroundStyle(.secondary)
            }

            Section(t("ai.features")) {
                Toggle(t("ai.featureCategorize"), isOn: $categorize)
                Toggle(t("ai.featureSummarize"), isOn: $summarize)
                Toggle(t("ai.featureDraftReplies"), isOn: $draftReplies)
                Toggle(t("ai.featureDigest"), isOn: $digest)
                Toggle(t("ai.featureThreadSummary"), isOn: $threadSummary)
                Toggle(t("ai.featureRewrite"), isOn: $rewrite)
            }

            Section {
                usageStats
            } header: {
                Text(t("ai.usage"))
            } footer: {
                Text(t("ai.usageDescription")).font(.caption).foregroundStyle(.secondary)
            }
        }
        .formStyle(.grouped)
        .sheet(isPresented: $showingModelPicker) {
            ModelPickerSheet(models: modelOptions, current: modelName) { picked in
                modelName = picked
            }
        }
        .onAppear {
            kind = model.aiConfig.kind
            baseURL = model.aiConfig.baseURL
            modelName = model.aiConfig.model
            auth = model.aiConfig.auth
        }
    }

    private func applyDefault(_ kind: AIProviderConfig.ProtocolKind) {
        let preset = AIProviderConfig.preset(for: kind)
        baseURL = preset.baseURL
        modelName = preset.model
        auth = preset.auth
    }

    /// The key field belongs to the same card as the rest of the connection
    /// settings; the eye toggles masking and the trash clears the stored key.
    private var keyRow: some View {
        LabeledContent(t("ai.apiKey")) {
            HStack(spacing: 8) {
                if showKey {
                    TextField(t("ai.apiKey"), text: $apiKey)
                        .textFieldStyle(.roundedBorder)
                        .labelsHidden()
                } else {
                    SecureField(t("ai.apiKey"), text: $apiKey)
                        .textFieldStyle(.roundedBorder)
                        .labelsHidden()
                }
                Button { showKey.toggle() } label: {
                    Image(systemName: showKey ? "eye.slash" : "eye")
                }
                .buttonStyle(.borderless)
                .help(showKey ? t("ai.hideKey") : t("ai.showKey"))
                if model.hasAIKey {
                    Button { model.clearAIKey() } label: { Image(systemName: "trash") }
                        .buttonStyle(.borderless)
                        .help(t("ai.clearKey"))
                }
            }
        }
    }

    /// Model is still a free-text field (gateways differ), but the arrow
    /// button asks the endpoint for its model list and opens a dialog to
    /// choose one, rather than crowding the form with a second dropdown.
    private var modelRow: some View {
        VStack(alignment: .leading, spacing: 6) {
            LabeledContent(t("ai.model")) {
                HStack(spacing: 8) {
                    TextField(t("ai.model"), text: $modelName)
                        .textFieldStyle(.roundedBorder)
                        .labelsHidden()
                    Button {
                        Task { await fetchModels() }
                    } label: {
                        if fetchingModels { ProgressView().controlSize(.small) }
                        else { Image(systemName: "arrow.down.circle") }
                    }
                    .buttonStyle(.borderless)
                    .help(t("ai.fetchModels"))
                    .disabled(fetchingModels || baseURL.isEmpty)
                }
            }
            if let modelFetchError {
                Text(modelFetchError)
                    .font(.caption)
                    .foregroundStyle(.secondary)
                    .lineLimit(3)
                    .textSelection(.enabled)
            }
        }
    }

    private func fetchModels() async {
        fetchingModels = true
        defer { fetchingModels = false }
        modelFetchError = nil
        let config = AIProviderConfig(kind: kind, baseURL: baseURL, model: modelName, auth: auth)
        let key = apiKey.isEmpty ? KeychainStore.read(account: KeychainStore.aiAPIKeyAccount) : apiKey
        do {
            let models = try await AICategorizer.listModels(config: config, apiKey: key ?? "")
            modelOptions = models
            if models.isEmpty {
                modelFetchError = t("ai.modelFetchEmpty")
            } else {
                showingModelPicker = true
            }
        } catch {
            modelOptions = []
            modelFetchError = error.localizedDescription
        }
    }

    /// The usage card: three headline numbers and a prompt/completion split
    /// bar. Counts cover every AI call this Mac has made; token totals are
    /// whatever the provider reported.
    private var usageStats: some View {
        let count = model.usage?.count ?? 0
        let prompt = model.usage?.prompt ?? 0
        let completion = model.usage?.completion ?? 0
        let total = prompt + completion
        return VStack(alignment: .leading, spacing: 12) {
            HStack(alignment: .top, spacing: 0) {
                usageMetric(t("ai.usageCallsLabel"), count)
                Divider().frame(height: 34).padding(.horizontal, 14)
                usageMetric(t("ai.usagePrompt"), prompt)
                Divider().frame(height: 34).padding(.horizontal, 14)
                usageMetric(t("ai.usageCompletion"), completion)
            }
            if total > 0 {
                VStack(alignment: .leading, spacing: 6) {
                    GeometryReader { geo in
                        HStack(spacing: 2) {
                            Capsule()
                                .fill(Color.accentColor)
                                .frame(width: max(2, geo.size.width * CGFloat(prompt) / CGFloat(total)))
                            Capsule()
                                .fill(Color.accentColor.opacity(0.25))
                        }
                    }
                    .frame(height: 6)
                    HStack(spacing: 12) {
                        Text(t("ai.usageTotal", ["tokens": total.formatted()]))
                        Text(t("ai.usageSplit", [
                            "prompt": String(Int((Double(prompt) / Double(total) * 100).rounded())),
                            "completion": String(Int((Double(completion) / Double(total) * 100).rounded()))
                        ]))
                    }
                    .font(.caption)
                    .foregroundStyle(.secondary)
                }
            }
        }
    }

    private func usageMetric(_ label: String, _ value: Int) -> some View {
        VStack(alignment: .leading, spacing: 3) {
            Text(label)
                .font(.caption)
                .foregroundStyle(.secondary)
            Text(value.formatted())
                .font(.system(size: 20, weight: .semibold))
                .monospacedDigit()
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func test() async {
        testing = true
        defer { testing = false }
        let config = AIProviderConfig(kind: kind, baseURL: baseURL, model: modelName, auth: auth)
        model.saveAI(config: config, apiKey: apiKey.isEmpty ? nil : apiKey)
        let probe = MailMessage(accountId: UUID(), uid: 0, subject: "Test",
                                from: EmailAddress(address: "test@example.com"),
                                date: Date().timeIntervalSince1970 * 1000,
                                snippet: "This is a connectivity test.")
        testResult = await model.summarize(probe) == nil ? t("ai.testConnection") : t("ai.testOk")
    }
}

// MARK: - Model picker

/// The dialog shown after asking the endpoint for its model list. A sheet,
/// not an inline dropdown: the list can be long and scrolls here.
struct ModelPickerSheet: View {
    let models: [String]
    let current: String
    let onPick: (String) -> Void

    @Environment(\.dismiss) private var dismiss
    @State private var selection: String?

    var body: some View {
        VStack(spacing: 0) {
            HStack {
                Text(t("ai.pickModelTitle"))
                    .font(.system(size: 14, weight: .semibold))
                Spacer()
            }
            .padding(.horizontal, 16).padding(.vertical, 12)
            Divider()
            List(models, id: \.self, selection: $selection) { model in
                Text(model).tag(model)
            }
            .listStyle(.inset)
            Divider()
            HStack(spacing: 10) {
                Spacer()
                Button(t("common.cancel")) { dismiss() }
                    .keyboardShortcut(.cancelAction)
                Button(t("common.use")) {
                    if let selection { onPick(selection) }
                    dismiss()
                }
                .keyboardShortcut(.defaultAction)
                .disabled(selection == nil)
            }
            .padding(.horizontal, 20).padding(.vertical, 14)
        }
        .frame(width: 440, height: 420)
        .onAppear {
            selection = models.contains(current) ? current : models.first
        }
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
                        VStack(alignment: .leading, spacing: 2) {
                            Text(account.title).fontWeight(.medium)
                            Text("\(account.imap.host) · \(account.email)")
                                .font(.caption).foregroundStyle(.secondary)
                        }
                        Spacer()
                        Button(role: .destructive) { model.deleteAccount(account) } label: {
                            Image(systemName: "trash")
                        }
                        .buttonStyle(.borderless)
                    }
                }
                Button { showingAdd = true } label: {
                    Label(t("accounts.add"), systemImage: "plus")
                }
            } header: {
                Text(t("accounts.title"))
            } footer: {
                Text(t("accounts.emptyBody")).font(.caption).foregroundStyle(.secondary)
            }
        }
        .formStyle(.grouped)
        .sheet(isPresented: $showingAdd) {
            AddAccountSheet(isPresented: $showingAdd).environment(model)
        }
    }
}

// MARK: - Contacts

struct ContactsSettings: View {
    @Environment(AppModel.self) private var model
    @State private var enabled = false

    var body: some View {
        Form {
            Section(t("contactsSettings.title")) {
                Toggle(t("contactsSettings.connect"), isOn: $enabled)
                Text(t("contactsSettings.description"))
                    .font(.caption).foregroundStyle(.secondary)
            }
        }
        .formStyle(.grouped)
    }
}

// MARK: - Categories

struct CategoriesSettings: View {
    @Environment(AppModel.self) private var model
    @State private var editing: MailCategory?

    var body: some View {
        Form {
            Section {
                ForEach(model.categories) { category in
                    HStack {
                        Image(systemName: category.symbol).foregroundStyle(Color(hex: category.colorHex))
                        VStack(alignment: .leading, spacing: 1) {
                            Text(category.name).fontWeight(.medium)
                            Text(category.prompt.isEmpty ? t("categories.untitled") : category.prompt)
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
                Button {
                    editing = MailCategory(name: "", sortIndex: model.categories.count)
                } label: { Label(t("categories.add"), systemImage: "plus") }
            } header: {
                Text(t("categories.title"))
            } footer: {
                Text(t("categories.fallbackDescription")).font(.caption).foregroundStyle(.secondary)
            }
        }
        .formStyle(.grouped)
        .sheet(item: $editing) { category in
            CategoryEditor(category: category, isPresented: Binding(
                get: { editing != nil }, set: { if !$0 { editing = nil } }
            )).environment(model)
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
                Text(category.name.isEmpty ? t("categories.untitled") : category.name)
                    .font(.system(size: 14, weight: .semibold))
                Spacer()
            }
            .padding(.horizontal, 16).padding(.vertical, 12)
            Divider()
            Form {
                TextField(t("categories.name"), text: $category.name)
                TextField(t("categories.prompt"), text: $category.prompt, axis: .vertical)
                    .lineLimit(3...6)
                TextField(t("categories.iconPick"), text: $category.symbol)
                TextField(t("categories.iconChange"), text: $category.colorHex)
            }
            .formStyle(.grouped)
            Divider()
            HStack(spacing: 10) {
                Spacer()
                Button(t("common.cancel")) { isPresented = false }
                    .keyboardShortcut(.cancelAction)
                Button(t("common.save")) {
                    model.saveCategory(category)
                    isPresented = false
                }
                .glassPrimaryAction()
                .keyboardShortcut(.defaultAction)
                .disabled(category.name.isEmpty)
            }
            .padding(.horizontal, 20).padding(.vertical, 14)
        }
        .frame(width: 500, height: 440)
    }
}

// MARK: - Sync

struct SyncSettings: View {
    @Environment(AppModel.self) private var model
    @State private var pollMinutes = 5
    @State private var remoteImages = false

    var body: some View {
        Form {
            Section {
                Stepper(value: $pollMinutes, in: 1...1440) {
                    Text(t("sync.pollInterval", ["count": String(pollMinutes)]))
                }
                Toggle(t("sync.loadRemoteImages"), isOn: $remoteImages)
            } header: {
                Text(t("sync.mailTitle"))
            }
            Section {
                if let date = model.lastSyncDate {
                    LabeledContent(t("sync.lastSyncLabel"),
                                   value: date.formatted(date: .abbreviated, time: .standard))
                }
                Button(t("sync.fetchNowButton")) { Task { await model.syncNow() } }
                    .disabled(model.isSyncing || model.accounts.isEmpty)
            } header: {
                Text(t("sync.title"))
            } footer: {
                Text(t("sync.mailDescription")).font(.caption).foregroundStyle(.secondary)
            }
        }
        .formStyle(.grouped)
        .onAppear {
            pollMinutes = model.preferences.pollMinutes
            remoteImages = model.preferences.loadRemoteImages
        }
        .onChange(of: pollMinutes) { _, _ in save() }
        .onChange(of: remoteImages) { _, _ in save() }
    }

    private func save() {
        var next = model.preferences
        next.pollMinutes = pollMinutes
        next.loadRemoteImages = remoteImages
        model.save(preferences: next)
    }
}

// MARK: - Appearance

struct AppearanceSettings: View {
    @Environment(AppModel.self) private var model
    @State private var theme: AppPreferences.Theme = .system

    var body: some View {
        Form {
            Section {
                Text(t("appearance.description",
                       ["mode": t(theme == .dark ? "appearance.modeDark" : "appearance.modeLight")]))
                    .font(.caption).foregroundStyle(.secondary)
            }
            Section(t("appearance.theme")) {
                ForEach(AppPreferences.Theme.allCases, id: \.self) { value in
                    themeRow(value)
                }
            }
            Section(t("appearance.language")) {
                // A native pop-up button (`NSPopUpButton`), with only the two
                // interface languages. There is no "follow system" choice:
                // an unset preference still resolves from the macOS locale at
                // launch and is shown here as whichever language it resolved
                // to, so the popup always reflects what the UI is using.
                Picker(t("appearance.language"), selection: Binding(
                    get: {
                        model.uiLanguage == .system
                            ? (I18n.language == .zhCN ? .zhCN : .en)
                            : model.uiLanguage
                    },
                    set: { model.setLanguage($0) }
                )) {
                    ForEach(UiLanguage.selectable, id: \.self) { option in
                        Text(option.title).tag(option)
                    }
                }
                .pickerStyle(.menu)
            }
        }
        .formStyle(.grouped)
        .onAppear {
            theme = model.preferences.theme
        }
        .onChange(of: theme) { _, value in
            var next = model.preferences
            next.theme = value
            model.save(preferences: next)
        }
    }

    private func themeRow(_ value: AppPreferences.Theme) -> some View {
        let key: String
        let hintKey: String
        switch value {
        case .system: key = "appearance.themeSystem"; hintKey = "appearance.themeSystemHint"
        case .light: key = "appearance.themeLight"; hintKey = "appearance.themeLightHint"
        case .dark: key = "appearance.themeDark"; hintKey = "appearance.themeDarkHint"
        }
        return Button {
            theme = value
        } label: {
            HStack {
                VStack(alignment: .leading, spacing: 1) {
                    Text(t(key)).font(.system(size: 12, weight: .medium))
                    Text(t(hintKey)).font(.system(size: 11)).foregroundStyle(.secondary)
                }
                Spacer()
                if theme == value { Image(systemName: "checkmark").foregroundStyle(.tint) }
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }
}

// MARK: - About

struct AboutSettings: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        Form {
            Section(t("about.title")) {
                LabeledContent(t("about.version"),
                               value: Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "2.0.0")
                LabeledContent(t("about.descriptionPrefix"), value: "Rodger")
                Link(destination: URL(string: "https://github.com/Rodgervvv/OpenMail")!) {
                    Text(t("about.viewOnGitHub"))
                }
            }
            Section {
                Text(t("about.descriptionSuffix"))
                    .font(.caption).foregroundStyle(.secondary)
            }
        }
        .formStyle(.grouped)
    }
}
