import OpenMailApple
import SwiftUI

public struct ComposeView: View {
    public enum Mode {
        case new
        case reply(MailMessage)
        case replyAll(MailMessage)
        case forward(MailMessage)
    }

    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss

    let mode: Mode
    @Binding var isPresented: Bool

    @State private var to = ""
    @State private var cc = ""
    @State private var subject = ""
    @State private var messageText = ""
    @State private var selectedAccountId: UUID?
    @State private var sending = false
    @State private var errorText: String?
    @State private var draftInstruction = "Keep it brief and friendly."
    @State private var drafting = false

    public init(mode: Mode, isPresented: Binding<Bool>) {
        self.mode = mode
        _isPresented = isPresented
    }

    public var body: some View {
        VStack(spacing: 0) {
            HStack {
                Text(title).font(.system(size: 14, weight: .semibold))
                Spacer()
            }
            .padding(.horizontal, 16).padding(.vertical, 12)
            Divider()

            Form {
                if case .new = mode, model.accounts.count > 1 {
                    Picker("From", selection: Binding(
                        get: { selectedAccountId ?? model.accounts.first?.id },
                        set: { selectedAccountId = $0 }
                    )) {
                        ForEach(model.accounts) { account in
                            Text(account.title).tag(Optional(account.id))
                        }
                    }
                }
                TextField(t("compose.to"), text: $to)
                TextField(t("compose.cc"), text: $cc)
                TextField(t("compose.subject"), text: $subject)
                Section(t("compose.message")) {
                    TextEditor(text: $messageText)
                        .font(.system(size: 13))
                        .frame(minHeight: 220)
                }
                if model.hasAIKey {
                    Section(t("mail.aiMenu")) {
                        HStack {
                            TextField(t("ai.replyInstructions"), text: $draftInstruction)
                            Button {
                                Task { await draft() }
                            } label: {
                                if drafting { ProgressView().controlSize(.small) }
                                else { Label(t("compose.draftReply"), systemImage: "sparkles") }
                            }
                            .disabled(drafting)
                        }
                    }
                }
                if let errorText {
                    Text(errorText).foregroundStyle(.red).font(.system(size: 11))
                }
            }
            .formStyle(.grouped)

            Divider()
            HStack(spacing: 10) {
                Text(t("compose.sendHint"))
                    .font(.system(size: 11))
                    .foregroundStyle(Theme.tertiary)
                Spacer()
                Button(t("common.cancel")) { isPresented = false }
                    .keyboardShortcut(.cancelAction)
                Button {
                    Task { await send() }
                } label: {
                    if sending { ProgressView().controlSize(.small) }
                    else { Label(t("compose.send"), systemImage: "paperplane.fill") }
                }
                .glassPrimaryAction()
                .controlSize(.large)
                .keyboardShortcut(.return, modifiers: .command)
                .disabled(sending || to.isEmpty || messageText.isEmpty)
            }
            .padding(.horizontal, 16).padding(.vertical, 12)
            .background(.bar)
        }
        .frame(width: 660, height: 580)
        .onAppear(perform: prepare)
    }

    private var title: String {
        switch mode {
        case .new: t("compose.titleNew")
        case .reply, .replyAll: t("compose.titleReply")
        case .forward: t("compose.titleForward")
        }
    }

    private func prepare() {
        selectedAccountId = model.accounts.first?.id
        if case let .reply(message) = mode {
            to = message.from?.address ?? ""
            let prefix = message.displaySubject.hasPrefix("Re:") ? "" : "Re: "
            subject = prefix + message.displaySubject
            messageText = quotedReply(to: message)
        }
        if case let .replyAll(message) = mode {
            let others = message.to.map(\.address).filter { $0 != message.from?.address }
            to = ([message.from?.address].compactMap { $0 } + others).joined(separator: ", ")
            if !message.cc.isEmpty {
                cc = message.cc.map(\.address).joined(separator: ", ")
            }
            let prefix = message.displaySubject.hasPrefix("Re:") ? "" : "Re: "
            subject = prefix + message.displaySubject
            messageText = quotedReply(to: message)
        }
        if case let .forward(message) = mode {
            subject = "Fwd: " + message.displaySubject
            messageText = "\n\n---------- Forwarded message ----------\nFrom: \(message.from?.displayName ?? "")\n" +
                (message.textBody ?? message.snippet ?? "")
        }
    }

    private func quotedReply(to message: MailMessage) -> String {
        "\n\n— On \(Date(timeIntervalSince1970: message.date / 1000).formatted()), \(message.from?.displayName ?? "") wrote:\n> " +
            (message.textBody ?? message.snippet ?? "").replacingOccurrences(of: "\n", with: "\n> ")
    }

    private func draft() async {
        guard case let .reply(message) = mode else {
            if case let .replyAll(message) = mode {
                drafting = true
                defer { drafting = false }
                if let reply = await model.draftReply(to: message, instruction: draftInstruction) {
                    messageText = reply
                }
            }
            return
        }
        drafting = true
        defer { drafting = false }
        if let reply = await model.draftReply(to: message, instruction: draftInstruction) {
            messageText = reply
        }
    }

    private func send() async {
        guard let accountId = selectedAccountId ?? model.accounts.first?.id,
              let account = model.accounts.first(where: { $0.id == accountId }) else { return }
        guard let password = KeychainStore.read(account: KeychainStore.passwordAccountKey(for: account.id)) else {
            errorText = "No password stored for this account."
            return
        }
        sending = true
        errorText = nil
        defer { sending = false }
        let outgoing = SMTPSender.Outgoing(
            to: parseAddresses(to),
            cc: parseAddresses(cc),
            subject: subject,
            body: messageText
        )
        do {
            try await SMTPSender().send(outgoing, config: .init(
                host: account.smtp.host, port: account.smtp.port,
                encryption: account.smtp.encryption, username: account.loginUser,
                password: password, from: account.email
            ))
            isPresented = false
        } catch {
            errorText = error.localizedDescription
        }
    }

    private func parseAddresses(_ raw: String) -> [String] {
        raw.split(whereSeparator: { $0 == "," || $0 == ";" })
            .map { $0.trimmingCharacters(in: .whitespaces) }
            .filter { !$0.isEmpty }
    }
}
