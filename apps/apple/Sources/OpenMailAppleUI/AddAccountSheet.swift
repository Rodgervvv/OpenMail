import OpenMailApple
import SwiftUI

/// Account setup, mirroring the Electron dialog: provider preset, credentials,
/// and editable server endpoints with an optional connection test.
struct AddAccountSheet: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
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
                Text(t("accounts.addTitle")).font(.system(size: 14, weight: .semibold))
                Spacer()
            }
            .padding(.horizontal, 16).padding(.vertical, 12)
            Divider()
            Form {
                Section(t("accounts.provider")) {
                    Picker(t("accounts.provider"), selection: $provider) {
                        ForEach(ProviderPreset.all) { preset in
                            Text(preset.displayName).tag(preset)
                        }
                    }
                    .onChange(of: provider) { _, value in apply(preset: value) }
                    if let hint = provider.hint {
                        Text(hint).font(.caption).foregroundStyle(.secondary)
                    }
                }
                Section(t("accounts.addDescription")) {
                    TextField(t("accounts.email"), text: $email)
                        .textFieldStyle(.roundedBorder)
                        .onChange(of: email) { _, value in
                            if provider.id == "custom", let match = ProviderPreset.match(email: value) {
                                provider = match
                                apply(preset: match)
                            }
                        }
                    TextField(t("accounts.emailPlaceholder"), text: $username)
                        .textFieldStyle(.roundedBorder)
                    SecureField(t("accounts.appPassword"), text: $password)
                        .textFieldStyle(.roundedBorder)
                }
                Section(t("accounts.addDescription")) {
                    serverRow(title: t("accounts.incoming"), host: $imapHost, port: $imapPort,
                              encryption: $imapEncryption)
                    serverRow(title: t("accounts.outgoing"), host: $smtpHost, port: $smtpPort,
                              encryption: $smtpEncryption)
                }
                if let result {
                    Section { Text(result).font(.caption).foregroundStyle(.secondary) }
                }
            }
            .formStyle(.grouped)
            Divider()
            HStack {
                Button {
                    Task { await test() }
                } label: {
                    if testing { ProgressView().controlSize(.small) } else { Text(t("accounts.testConnection")) }
                }
                .disabled(testing || imapHost.isEmpty || password.isEmpty)
                Spacer()
                Button(t("common.cancel")) { isPresented = false }
                    .keyboardShortcut(.cancelAction)
                Button(t("accounts.addButton")) { Task { await save() } }
                    .glassPrimaryAction()
                    .keyboardShortcut(.defaultAction)
                    .disabled(saving || email.isEmpty || imapHost.isEmpty || smtpHost.isEmpty || password.isEmpty)
            }
            .padding(.horizontal, 16).padding(.vertical, 12)
        }
        .frame(width: 580, height: 640)
        .onAppear { apply(preset: provider) }
    }

    private func serverRow(title: String, host: Binding<String>, port: Binding<String>,
                           encryption: Binding<MailEncryption>) -> some View {
        LabeledContent(title) {
            HStack(spacing: 6) {
                TextField(t("accounts.host"), text: host).textFieldStyle(.roundedBorder)
                TextField(t("accounts.port"), text: port).textFieldStyle(.roundedBorder).frame(width: 60)
                Picker("", selection: encryption) {
                    ForEach(MailEncryption.allCases, id: \.self) { Text($0.title).tag($0) }
                }
                .labelsHidden().frame(width: 108)
            }
        }
    }

    private func apply(preset: ProviderPreset) {
        guard preset.id != "custom" else { return }
        imapHost = preset.imap.host
        imapPort = String(preset.imap.port)
        imapEncryption = preset.imap.encryption
        smtpHost = preset.smtp.host
        smtpPort = String(preset.smtp.port)
        smtpEncryption = preset.smtp.encryption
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
