import SwiftUI

struct ComposeView: View {
    @EnvironmentObject private var model: AppModel
    @Environment(\.dismiss) private var dismiss

    @State private var draft: EmailDraft
    @State private var toText: String
    @State private var ccText: String
    @State private var isSending = false
    @State private var isGenerating = false
    @State private var didSend = false
    @State private var inlineError: String?

    init(initialDraft: EmailDraft) {
        _draft = State(initialValue: initialDraft)
        _toText = State(initialValue: initialDraft.to.map(\.address).joined(separator: ", "))
        _ccText = State(initialValue: initialDraft.cc.map(\.address).joined(separator: ", "))
    }

    var body: some View {
        Form {
            if draft.status == "unknown" {
                Section {
                    Label(
                        model.text("compose.sendUnconfirmed", fallback: "The server may have accepted this message. Check Sent before trying again."),
                        systemImage: "questionmark.circle.fill"
                    )
                    .foregroundStyle(.orange)
                }
            }

            Section {
                Picker(model.text("compose.from", fallback: "From"), selection: $draft.accountId) {
                    ForEach(model.accounts) { account in
                        Text("\(account.title) <\(account.email)>").tag(account.id)
                    }
                }
                TextField(
                    model.text("compose.to", fallback: "To"),
                    text: $toText,
                    prompt: Text(model.text("compose.addressPlaceholder", fallback: "name@example.com"))
                )
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
                .keyboardType(.emailAddress)

                TextField(model.text("compose.cc", fallback: "Cc"), text: $ccText)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    .keyboardType(.emailAddress)

                TextField(
                    model.text("compose.subject", fallback: "Subject"),
                    text: $draft.subject,
                    prompt: Text(model.text("compose.subjectPlaceholder", fallback: "Subject"))
                )
            }

            Section {
                TextEditor(text: $draft.bodyText)
                    .frame(minHeight: 260)
                    .overlay(alignment: .topLeading) {
                        if draft.bodyText.isEmpty {
                            Text(model.text("compose.messageBodyAria", fallback: "Write your message"))
                                .foregroundStyle(.tertiary)
                                .padding(.top, 8)
                                .padding(.leading, 5)
                                .allowsHitTesting(false)
                        }
                    }
            } header: {
                HStack {
                    Text(model.text("compose.messageBodyAria", fallback: "Message"))
                    Spacer()
                    aiMenu
                }
            }

            if let inlineError {
                Section {
                    Label(inlineError, systemImage: "exclamationmark.triangle.fill")
                        .foregroundStyle(.red)
                }
            }

            Section {
                Text("Drafts are saved on this device. Sending uses the selected account's SMTP server.")
                    .font(.footnote)
                    .foregroundStyle(.secondary)
            }
        }
        .navigationTitle(title)
        .navigationBarTitleDisplayMode(.inline)
        .interactiveDismissDisabled(isSending)
        .toolbar {
            ToolbarItem(placement: .cancellationAction) {
                Button(model.text("common.cancel", fallback: "Cancel")) {
                    persistDraft()
                    dismiss()
                }
                .disabled(isSending)
            }
            ToolbarItem(placement: .topBarTrailing) {
                Button {
                    Task { await send() }
                } label: {
                    if isSending {
                        ProgressView()
                    } else {
                        Text(model.text("compose.send", fallback: "Send"))
                            .fontWeight(.semibold)
                    }
                }
                .disabled(isSending || draft.status != "draft" || model.accounts.isEmpty)
            }
            ToolbarItemGroup(placement: .keyboard) {
                Spacer()
                Button(model.text("common.save", fallback: "Save")) {
                    persistDraft()
                    model.statusMessage = model.text("common.saved", fallback: "Saved")
                }
            }
        }
        .onAppear {
            if draft.accountId.isEmpty, let account = model.accounts.first {
                draft.accountId = account.id
            }
        }
        .onChange(of: toText) { _, _ in persistDraft() }
        .onChange(of: ccText) { _, _ in persistDraft() }
        .onChange(of: draft.subject) { _, _ in persistDraft() }
        .onChange(of: draft.bodyText) { _, _ in persistDraft() }
        .onDisappear {
            if !didSend { persistDraft() }
        }
    }

    private var title: String {
        if draft.inReplyToMessageId != nil {
            return model.text("compose.titleReply", fallback: "Reply")
        }
        return model.text("compose.titleNew", fallback: "New Message")
    }

    private var aiMenu: some View {
        Menu {
            Button {
                generate(instruction: "Write a concise, clear email body based on the current subject and text.")
            } label: {
                Label(model.text("compose.draftWithAi", fallback: "Draft with AI"), systemImage: "sparkles")
            }
            Button {
                generate(instruction: "Proofread the draft and preserve its meaning.")
            } label: {
                Label(model.text("compose.proofread", fallback: "Proofread"), systemImage: "checkmark.seal")
            }
            Button {
                generate(instruction: "Make the draft shorter without losing important details.")
            } label: {
                Label(model.text("compose.makeShorter", fallback: "Make shorter"), systemImage: "arrow.down.right.and.arrow.up.left")
            }
            Button {
                generate(instruction: "Rewrite the draft in a clear, professional tone.")
            } label: {
                Label(model.text("compose.makeFormal", fallback: "Make formal"), systemImage: "text.badge.checkmark")
            }
        } label: {
            if isGenerating {
                ProgressView()
            } else {
                Label(model.text("compose.aiTools", fallback: "AI tools"), systemImage: "sparkles")
                    .labelStyle(.iconOnly)
            }
        }
        .disabled(isGenerating || !model.aiConfig.enabled)
    }

    private func persistDraft() {
        guard !draft.accountId.isEmpty, draft.status == "draft" else { return }
        draft.to = MimeParser.parseAddressList(toText)
        draft.cc = MimeParser.parseAddressList(ccText)
        draft.updatedAt = Int64(Date().timeIntervalSince1970 * 1000)
        draft.revision += 1
        if draft.status == "sent" { return }
        model.saveDraft(draft)
    }

    private func generate(instruction: String) async {
        isGenerating = true
        inlineError = nil
        defer { isGenerating = false }
        let source = draft.bodyText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            ? "Subject: \(draft.subject)\nRecipient: \(toText)"
            : draft.bodyText
        if let result = await model.rewrite(source, instruction: instruction) {
            draft.bodyText = result
            persistDraft()
        } else {
            inlineError = model.errorMessage
        }
    }

    private func generate(instruction: String) {
        Task { await generate(instruction: instruction) }
    }

    private func send() async {
        inlineError = nil
        draft.to = MimeParser.parseAddressList(toText)
        draft.cc = MimeParser.parseAddressList(ccText)
        guard !draft.accountId.isEmpty else {
            inlineError = "Choose a sending account."
            return
        }
        guard !draft.to.isEmpty else {
            inlineError = "Add at least one valid recipient."
            return
        }
        persistDraft()
        isSending = true
        defer { isSending = false }
        let sent = await model.sendDraft(draft)
        if sent {
            didSend = true
            dismiss()
        } else {
            if let stored = model.drafts.first(where: { $0.id == draft.id }), stored.status == "unknown" {
                draft.status = "unknown"
            } else {
                draft.status = "draft"
            }
            if let message = model.errorMessage {
                inlineError = message
            } else {
                inlineError = "The message could not be sent. Your draft is still available."
            }
        }
    }
}
