import SwiftUI

struct AddAccountView: View {
    @EnvironmentObject private var model: AppModel
    @Environment(\.dismiss) private var dismiss

    @State private var providerId = "custom"
    @State private var email = ""
    @State private var displayName = ""
    @State private var username = ""
    @State private var password = ""
    @State private var imap = ServerEndpoint()
    @State private var smtp = ServerEndpoint(port: 465, encryption: .ssl)
    @State private var showAdvanced = false
    @State private var inlineError: String?
    @State private var hasEditedProvider = false

    private var provider: MailProvider? {
        model.providers?.preset(providerId)
    }

    private var providerGroups: [ProviderGroup] {
        model.providers?.groups ?? []
    }

    var body: some View {
        Form {
            Section("Provider") {
                Picker("Mail provider", selection: $providerId) {
                    ForEach(providerGroups) { group in
                        Section(groupTitle(group)) {
                            ForEach(model.providers?.presets.filter { $0.group == group.id } ?? []) { item in
                                Text(providerTitle(item)).tag(item.id)
                            }
                        }
                    }
                    Text(model.text("accounts.providerCustom", fallback: "Custom IMAP / SMTP")).tag("custom")
                }
                .onChange(of: providerId) { _, value in
                    hasEditedProvider = true
                    applyProvider(value)
                }

                if let provider, let helpKey = provider.helpKey {
                    Text(model.text(helpKey, fallback: "Use an app password from your provider's account security settings."))
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                }
                if let provider, let link = provider.helpUrl, let url = URL(string: link) {
                    Link("Open provider password settings", destination: url)
                        .font(.footnote)
                }
            }

            Section("Account") {
                TextField(model.text("accounts.email", fallback: "Email address"), text: $email)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    .keyboardType(.emailAddress)
                    .textContentType(.emailAddress)
                    .onChange(of: email) { _, value in
                        if !hasEditedProvider, let detected = model.providers?.detect(email: value) {
                            providerId = detected.id
                            applyProvider(detected.id)
                        }
                    }
                TextField("Display name", text: $displayName)
                    .textContentType(.name)
                TextField(
                    model.text("accounts.username", fallback: "Username"),
                    text: $username,
                    prompt: Text(email.isEmpty ? "Usually your email address" : email)
                )
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
                .textContentType(.username)
                SecureField(
                    model.text("accounts.appPassword", fallback: "App password"),
                    text: $password
                )
                .textContentType(.password)
            }

            Section("Servers") {
                DisclosureGroup("Advanced server settings", isExpanded: $showAdvanced) {
                    ServerFields(
                        title: model.text("accounts.incoming", fallback: "Incoming · IMAP"),
                        endpoint: $imap,
                        defaultPort: 993
                    )
                    ServerFields(
                        title: model.text("accounts.outgoing", fallback: "Outgoing · SMTP"),
                        endpoint: $smtp,
                        defaultPort: 465
                    )
                }

                if !showAdvanced {
                    LabeledContent("Incoming", value: "\(imap.host):\(imap.port) · \(imap.encryption.title)")
                    LabeledContent("Outgoing", value: "\(smtp.host):\(smtp.port) · \(smtp.encryption.title)")
                }
            }

            if let inlineError {
                Section {
                    Label(inlineError, systemImage: "exclamationmark.triangle.fill")
                        .foregroundStyle(.red)
                }
            }

            Section {
                Button {
                    Task { await addAccount() }
                } label: {
                    HStack {
                        Spacer()
                        if model.isBusy {
                            ProgressView()
                                .padding(.trailing, 4)
                            Text(model.text("accounts.testing", fallback: "Checking incoming and outgoing servers…"))
                        } else {
                            Label(model.text("accounts.addButton", fallback: "Add account"), systemImage: "plus.circle.fill")
                        }
                        Spacer()
                    }
                }
                .disabled(model.isBusy)
            } footer: {
                Text("OpenMail verifies IMAP first, then SMTP, and only saves the account after both checks pass. The password is stored in Keychain.")
            }
        }
        .navigationTitle(model.text("accounts.addTitle", fallback: "Add mail account"))
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .cancellationAction) {
                Button(model.text("common.cancel", fallback: "Cancel")) { dismiss() }
                    .disabled(model.isBusy)
            }
        }
        .onAppear {
            if let detected = model.providers?.detect(email: email) {
                providerId = detected.id
                applyProvider(detected.id)
            }
        }
    }

    private func groupTitle(_ group: ProviderGroup) -> String {
        model.text(group.labelKey, fallback: group.id.capitalized)
    }

    private func providerTitle(_ provider: MailProvider) -> String {
        model.text(provider.labelKey, fallback: provider.id.capitalized)
    }

    private func applyProvider(_ id: String) {
        guard let preset = model.providers?.preset(id) else { return }
        if let incoming = preset.imap { imap = incoming }
        if let outgoing = preset.smtp { smtp = outgoing }
        if id == "custom" {
            imap = ServerEndpoint()
            smtp = ServerEndpoint(port: 465, encryption: .ssl)
        }
    }

    private func addAccount() async {
        inlineError = nil
        let trimmedEmail = email.trimmingCharacters(in: .whitespacesAndNewlines)
        guard trimmedEmail.contains("@") else {
            inlineError = "Enter a valid email address."
            return
        }
        guard !password.isEmpty else {
            inlineError = "Enter the account password or app password."
            return
        }
        guard !imap.host.isEmpty, !smtp.host.isEmpty else {
            inlineError = "Incoming and outgoing server hostnames are required."
            return
        }
        let draft = AccountDraft(
            displayName: displayName,
            email: trimmedEmail,
            username: username,
            providerId: providerId,
            imap: imap,
            smtp: smtp,
            password: password
        )
        if await model.addAccount(draft) {
            password = ""
            await model.refresh()
            dismiss()
        } else {
            inlineError = model.errorMessage ?? "The account could not be added."
        }
    }
}

private struct ServerFields: View {
    let title: String
    @Binding var endpoint: ServerEndpoint
    let defaultPort: Int

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text(title)
                .font(.subheadline.weight(.semibold))
            TextField("Server hostname", text: $endpoint.host)
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
                .keyboardType(.URL)
            HStack {
                TextField("Port", value: $endpoint.port, format: .number)
                    .keyboardType(.numberPad)
                Picker("Encryption", selection: $endpoint.encryption) {
                    Text("SSL/TLS").tag(MailEncryption.ssl)
                    Text("STARTTLS").tag(MailEncryption.starttls)
                }
                .onChange(of: endpoint.encryption) { _, value in
                    if value == .ssl { endpoint.port = defaultPort }
                    if value == .starttls && (endpoint.port == 993 || endpoint.port == 465) {
                        endpoint.port = 143
                    }
                }
            }
        }
        .padding(.vertical, 4)
    }
}
