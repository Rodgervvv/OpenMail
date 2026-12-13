import OpenMailApple
import SwiftUI

/// Account setup, modeled on the way Apple Mail, Spark and Thunderbird do it:
/// pick a template (or type an address and let the domain pick one), fill in
/// only the address and app password, and keep the servers in a collapsed
/// "Server settings" disclosure for the cases that need them.
struct AddAccountSheet: View {
    @Environment(AppModel.self) private var model
    @Binding var isPresented: Bool

    @State private var provider: ProviderPreset = ProviderPreset.all[0]
    /// Once the provider is picked by hand, typing the address no longer
    /// overrides the choice.
    @State private var providerChosenManually = false
    @State private var detectedProviderName: String?
    @State private var showAdvanced = false

    @State private var email = ""
    @State private var password = ""
    @State private var displayName = ""
    @State private var username = ""
    @State private var showPassword = false

    @State private var imapHost = ""
    @State private var imapPort = "993"
    @State private var imapEncryption: MailEncryption = .ssl
    @State private var smtpHost = ""
    @State private var smtpPort = "465"
    @State private var smtpEncryption: MailEncryption = .ssl

    @State private var testing = false
    @State private var result: String?
    @State private var resultIsError = false

    var body: some View {
        VStack(spacing: 0) {
            VStack(alignment: .leading, spacing: 3) {
                Text(t("accounts.addTitle")).font(.system(size: 15, weight: .semibold))
                Text(t("accounts.subtitle")).font(.caption).foregroundStyle(.secondary)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.horizontal, 16).padding(.vertical, 12)
            Divider()

            Form {
                Section {
                    Picker(t("accounts.provider"), selection: providerBinding) {
                        ForEach(ProviderGroup.allCases, id: \.self) { group in
                            Section(t(group.titleKey)) {
                                ForEach(ProviderPreset.presets(in: group)) { preset in
                                    Text(t(preset.nameKey)).tag(preset)
                                }
                            }
                        }
                        Section {
                            Text(t(ProviderPreset.custom.nameKey)).tag(ProviderPreset.custom)
                        }
                    }
                    .pickerStyle(.menu)
                    if let helpKey = provider.helpKey {
                        helpBlock(helpKey)
                    }
                    if let detectedProviderName {
                        Label(t("accounts.detected", ["provider": detectedProviderName]),
                              systemImage: "checkmark.seal")
                            .font(.caption)
                            .foregroundStyle(.secondary)
                    }
                } header: {
                    Text(t("accounts.provider"))
                }

                Section {
                    TextField(t("accounts.email"), text: $email)
                        .textFieldStyle(.roundedBorder)
                        .onChange(of: email) { _, value in detectProvider(for: value) }
                    LabeledContent(t("accounts.appPassword")) {
                        HStack(spacing: 8) {
                            if showPassword {
                                TextField(t("accounts.appPassword"), text: $password)
                                    .textFieldStyle(.roundedBorder)
                                    .labelsHidden()
                            } else {
                                SecureField(t("accounts.appPassword"), text: $password)
                                    .textFieldStyle(.roundedBorder)
                                    .labelsHidden()
                            }
                            Button { showPassword.toggle() } label: {
                                Image(systemName: showPassword ? "eye.slash" : "eye")
                            }
                            .buttonStyle(.borderless)
                            .help(showPassword ? t("ai.hideKey") : t("ai.showKey"))
                        }
                    }
                    TextField(t("accounts.displayName"), text: $displayName)
                        .textFieldStyle(.roundedBorder)
                } header: {
                    Text(t("accounts.credentials"))
                } footer: {
                    Text(t("accounts.addDescription"))
                        .font(.caption)
                        .foregroundStyle(.secondary)
                }

                Section {
                    DisclosureGroup(isExpanded: $showAdvanced) {
                        TextField(t("accounts.username"), text: $username)
                            .textFieldStyle(.roundedBorder)
                        serverBlock(t("accounts.incoming"),
                                    host: $imapHost, port: $imapPort,
                                    encryption: $imapEncryption, incoming: true)
                        serverBlock(t("accounts.outgoing"),
                                    host: $smtpHost, port: $smtpPort,
                                    encryption: $smtpEncryption, incoming: false)
                        Text(t("accounts.usernameHint"))
                            .font(.caption)
                            .foregroundStyle(.secondary)
                            .frame(maxWidth: .infinity, alignment: .leading)
                        if imapEncryption == .plain || smtpEncryption == .plain {
                            Text(t("accounts.encNoneHint"))
                                .font(.caption)
                                .foregroundStyle(.secondary)
                                .frame(maxWidth: .infinity, alignment: .leading)
                        }
                    } label: {
                        Text(t("accounts.manualConfig"))
                    }
                } footer: {
                    if provider.id == "custom" {
                        Text(t("accounts.manualConfigHint"))
                            .font(.caption)
                            .foregroundStyle(.secondary)
                    }
                }
            }
            .formStyle(.grouped)

            Divider()
            VStack(alignment: .leading, spacing: 8) {
                if let result {
                    Label(result, systemImage: resultIsError ? "exclamationmark.triangle.fill" : "checkmark.circle.fill")
                        .font(.caption)
                        .foregroundStyle(resultIsError ? Color.orange : Color.green)
                        .fixedSize(horizontal: false, vertical: true)
                }
                HStack(spacing: 10) {
                    Text(t("accounts.testNote"))
                        .font(.caption)
                        .foregroundStyle(.secondary)
                    Spacer(minLength: 12)
                    Button {
                        Task { await test() }
                    } label: {
                        if testing { ProgressView().controlSize(.small) } else { Text(t("accounts.testConnection")) }
                    }
                    .disabled(testing || !canSubmit)
                    Button(t("common.cancel")) { isPresented = false }
                        .keyboardShortcut(.cancelAction)
                    Button(t("accounts.addButton")) { Task { await save() } }
                        .glassPrimaryAction()
                        .keyboardShortcut(.defaultAction)
                        .disabled(!canSubmit)
                }
            }
            .padding(.horizontal, 16).padding(.vertical, 12)
        }
        .frame(width: 640, height: 700)
        .onAppear { apply(preset: provider) }
    }

    // MARK: - Provider selection

    private var providerBinding: Binding<ProviderPreset> {
        Binding(
            get: { provider },
            set: { preset in
                providerChosenManually = true
                detectedProviderName = nil
                select(preset)
            }
        )
    }

    private func select(_ preset: ProviderPreset) {
        provider = preset
        apply(preset: preset)
        showAdvanced = preset.id == "custom"
        if preset.id != "custom" { result = nil }
    }

    /// Typing an address switches to a matching template until the user has
    /// chosen one by hand — the same autodetection Apple Mail and Spark use.
    private func detectProvider(for address: String) {
        guard !providerChosenManually else { return }
        guard let match = ProviderPreset.match(email: address) else { return }
        guard match.id != provider.id else { return }
        provider = match
        apply(preset: match)
        detectedProviderName = t(match.nameKey)
        showAdvanced = false
        result = nil
    }

    private func apply(preset: ProviderPreset) {
        imapHost = preset.imap.host
        imapPort = String(preset.imap.port)
        imapEncryption = preset.imap.encryption
        smtpHost = preset.smtp.host
        smtpPort = String(preset.smtp.port)
        smtpEncryption = preset.smtp.encryption
        if preset.id == "custom" { username = "" }
    }

    // MARK: - Pieces

    private func helpBlock(_ helpKey: String) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(t(helpKey))
                .font(.caption)
                .foregroundStyle(.secondary)
            if let urlString = provider.helpURL, let url = URL(string: urlString) {
                Link(t("accounts.learnMore"), destination: url)
                    .font(.caption)
            }
        }
    }

    private func serverBlock(_ title: String,
                             host: Binding<String>, port: Binding<String>,
                             encryption: Binding<MailEncryption>, incoming: Bool) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(title)
                .font(.caption)
                .fontWeight(.medium)
                .foregroundStyle(.secondary)
            HStack(spacing: 8) {
                TextField("", text: host, prompt: Text(t("accounts.host")))
                    .textFieldStyle(.roundedBorder)
                    .labelsHidden()
                TextField("", text: port, prompt: Text(t("accounts.port")))
                    .textFieldStyle(.roundedBorder)
                    .labelsHidden()
                    .frame(width: 62)
                Picker("", selection: encryption) {
                    ForEach([MailEncryption.ssl, .plain], id: \.self) { value in
                        Text(t(value.titleKey)).tag(value)
                    }
                }
                .labelsHidden()
                .frame(width: 106)
            }
        }
        .padding(.vertical, 2)
        .onChange(of: encryption.wrappedValue) { old, new in
            // Follow the conventional port only while it is still the
            // previous mode's default — a hand-entered port stays put.
            if port.wrappedValue == String(old.defaultPort(incoming: incoming)) {
                port.wrappedValue = String(new.defaultPort(incoming: incoming))
            }
        }
    }

    // MARK: - Actions

    private var canSubmit: Bool {
        email.contains("@") && !password.isEmpty
            && !imapHost.isEmpty && !smtpHost.isEmpty
            && Int(imapPort) != nil && Int(smtpPort) != nil
    }

    private func draftAccount() -> MailAccount {
        MailAccount(
            displayName: displayName.trimmingCharacters(in: .whitespaces),
            email: email.trimmingCharacters(in: .whitespaces),
            username: username.trimmingCharacters(in: .whitespaces),
            providerId: provider.id,
            imap: ServerEndpoint(host: imapHost.trimmingCharacters(in: .whitespaces),
                                 port: Int(imapPort) ?? 993, encryption: imapEncryption),
            smtp: ServerEndpoint(host: smtpHost.trimmingCharacters(in: .whitespaces),
                                 port: Int(smtpPort) ?? 465, encryption: smtpEncryption)
        )
    }

    private func test() async -> Bool {
        testing = true
        defer { testing = false }
        result = t("accounts.testing")
        resultIsError = false
        switch await model.testAccount(draftAccount(), password: password) {
        case .ok(let messages):
            result = t("accounts.testOk", ["count": String(messages)])
            resultIsError = false
            return true
        case .failure(let message):
            result = message
            resultIsError = true
            return false
        }
    }

    private func save() async {
        // The footer promises both servers are checked before saving; run the
        // same test here so a broken configuration never lands in the store.
        guard await test() else { return }
        do {
            try model.addAccount(draftAccount(), password: password)
            isPresented = false
        } catch {
            result = error.localizedDescription
            resultIsError = true
        }
    }
}
