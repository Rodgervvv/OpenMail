import SwiftUI
import UIKit

private enum BodyState {
    case loading
    case loaded(MailBody)
    case failed(String)
}

struct ReaderView: View {
    @EnvironmentObject private var model: AppModel
    let message: MailMessage

    @State private var bodyState: BodyState = .loading
    @State private var seen: Bool
    @State private var flagged: Bool
    @State private var completed: Bool
    @State private var summary: String?
    @State private var localSummary: String?
    @State private var copiedCode = false

    init(message: MailMessage) {
        self.message = message
        _seen = State(initialValue: message.seen)
        _flagged = State(initialValue: message.flagged)
        _completed = State(initialValue: message.completedAt != nil)
        _summary = State(initialValue: message.aiSummary)
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 18) {
                header

                if let code = message.verificationCode {
                    verificationCard(code)
                }

                if let text = localSummary ?? summary, !text.isEmpty {
                    summaryCard(text)
                }

                Divider()
                bodyContent
            }
            .padding(.horizontal, 18)
            .padding(.top, 14)
            .padding(.bottom, 28)
        }
        .background(Color(uiColor: .systemBackground))
        .navigationTitle(message.displaySubject)
        .navigationBarTitleDisplayMode(.inline)
        .task(id: message.id) {
            await loadBody()
        }
        .safeAreaInset(edge: .bottom) {
            actionBar
        }
    }

    private var header: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text(message.displaySubject)
                .font(.title2.weight(.bold))
                .textSelection(.enabled)

            HStack(alignment: .top, spacing: 12) {
                Circle()
                    .fill(Color.accentColor.opacity(0.16))
                    .frame(width: 42, height: 42)
                    .overlay {
                        Text(initials)
                            .font(.headline)
                            .foregroundStyle(Color.accentColor)
                    }
                VStack(alignment: .leading, spacing: 3) {
                    Text(message.from?.displayName ?? model.text("reader.unknownSender", fallback: "Unknown sender"))
                        .font(.headline)
                    if let address = message.from?.address, address != message.from?.name {
                        Text(address)
                            .font(.caption)
                            .foregroundStyle(.secondary)
                            .textSelection(.enabled)
                    }
                    Text(formatDate(message.dateMs))
                        .font(.caption)
                        .foregroundStyle(.secondary)
                }
                Spacer()
            }

            if !message.to.isEmpty {
                disclosureLine(
                    label: model.text("compose.to", fallback: "To"),
                    value: message.to.map(\.address).joined(separator: ", ")
                )
            }
            if !message.cc.isEmpty {
                disclosureLine(
                    label: model.text("compose.cc", fallback: "Cc"),
                    value: message.cc.map(\.address).joined(separator: ", ")
                )
            }
        }
    }

    private func disclosureLine(label: String, value: String) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 6) {
            Text(label)
                .font(.caption.weight(.semibold))
                .foregroundStyle(.secondary)
            Text(value)
                .font(.caption)
                .foregroundStyle(.secondary)
                .lineLimit(2)
        }
    }

    private func verificationCard(_ code: String) -> some View {
        HStack(spacing: 12) {
            Image(systemName: "key.fill")
                .font(.title3)
                .foregroundStyle(Color.accentColor)
            VStack(alignment: .leading, spacing: 2) {
                Text(code)
                    .font(.title3.monospacedDigit().weight(.bold))
                    .textSelection(.enabled)
                if let platform = message.verificationPlatform {
                    Text(platform)
                        .font(.caption)
                        .foregroundStyle(.secondary)
                }
            }
            Spacer()
            Button {
                UIPasteboard.general.string = code
                copiedCode = true
                Task {
                    try? await Task.sleep(for: .seconds(1.5))
                    copiedCode = false
                }
            } label: {
                Label(copiedCode ? "Copied" : "Copy", systemImage: copiedCode ? "checkmark" : "doc.on.doc")
            }
            .buttonStyle(.borderedProminent)
            .controlSize(.small)
        }
        .padding(14)
        .background(Color.accentColor.opacity(0.10), in: RoundedRectangle(cornerRadius: 16, style: .continuous))
    }

    private func summaryCard(_ text: String) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Label("AI summary", systemImage: "sparkles")
                .font(.caption.weight(.semibold))
                .foregroundStyle(Color.accentColor)
            Text(text)
                .font(.subheadline)
                .textSelection(.enabled)
        }
        .padding(14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Color(uiColor: .secondarySystemBackground), in: RoundedRectangle(cornerRadius: 16, style: .continuous))
    }

    @ViewBuilder
    private var bodyContent: some View {
        switch bodyState {
        case .loading:
            HStack(spacing: 10) {
                ProgressView()
                Text(model.text("reader.loading", fallback: "Loading message…"))
                    .foregroundStyle(.secondary)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.vertical, 12)
        case .failed(let reason):
            VStack(alignment: .leading, spacing: 10) {
                Label(model.text("reader.loadFailed", fallback: "Message body could not be loaded"), systemImage: "exclamationmark.triangle")
                    .font(.headline)
                    .foregroundStyle(.orange)
                Text(reason)
                    .font(.footnote)
                    .foregroundStyle(.secondary)
                Button(model.text("common.retry", fallback: "Retry")) {
                    Task { await loadBody() }
                }
                .buttonStyle(.bordered)
            }
            .padding(14)
            .background(Color.orange.opacity(0.10), in: RoundedRectangle(cornerRadius: 14))
        case .loaded(let body):
            if let html = body.html, !html.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                SafeHTMLView(html: MimeParser.sanitizeHTML(html, allowRemoteImages: false))
                    .frame(maxWidth: .infinity, alignment: .leading)
                if let text = body.text, !text.isEmpty {
                    DisclosureGroup(model.text("reader.plainText", fallback: "Plain text")) {
                        Text(text)
                            .font(.body)
                            .textSelection(.enabled)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .padding(.top, 8)
                    }
                    .font(.footnote.weight(.semibold))
                }
            } else if let text = body.text, !text.isEmpty {
                Text(text)
                    .font(.body)
                    .lineSpacing(4)
                    .textSelection(.enabled)
                    .frame(maxWidth: .infinity, alignment: .leading)
            } else {
                ContentUnavailableView(
                    model.text("reader.empty", fallback: "Empty message"),
                    systemImage: "doc",
                    description: Text(model.text("reader.emptyDescription", fallback: "This message has no text body."))
                )
            }

            if !body.attachments.isEmpty || message.hasAttachments {
                VStack(alignment: .leading, spacing: 8) {
                    Label(model.text("reader.attachments", fallback: "Attachments"), systemImage: "paperclip")
                        .font(.subheadline.weight(.semibold))
                    ForEach(body.attachments, id: \.self) { attachment in
                        Label(attachment, systemImage: "doc")
                            .font(.footnote)
                            .foregroundStyle(.secondary)
                    }
                    if body.attachments.isEmpty {
                        Text(model.text("reader.attachmentsDetected", fallback: "This message includes one or more attachments."))
                            .font(.footnote)
                            .foregroundStyle(.secondary)
                    }
                }
                .padding(14)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(Color(uiColor: .secondarySystemBackground), in: RoundedRectangle(cornerRadius: 14))
            }
        }
    }

    private var actionBar: some View {
        HStack(spacing: 8) {
            Button {
                Task {
                    await model.markSeen(message, seen: !seen)
                    seen.toggle()
                }
            } label: {
                Label(seen ? "Unread" : "Read", systemImage: seen ? "envelope.badge" : "envelope.open")
            }
            .accessibilityLabel(seen ? "Mark unread" : "Mark read")

            Button {
                Task {
                    await model.markFlagged(message, flagged: !flagged)
                    flagged.toggle()
                }
            } label: {
                Image(systemName: flagged ? "flag.fill" : "flag")
                    .foregroundStyle(flagged ? .orange : .primary)
            }
            .accessibilityLabel(flagged ? "Remove flag" : "Flag message")

            Button {
                Task {
                    await model.complete(message, completed: !completed)
                    completed.toggle()
                }
            } label: {
                Image(systemName: completed ? "checkmark.circle.fill" : "checkmark.circle")
                    .foregroundStyle(completed ? .green : .primary)
            }
            .accessibilityLabel(completed ? "Mark incomplete" : "Mark complete")

            Button {
                Task { await model.archive(message) }
            } label: {
                Image(systemName: "archivebox")
            }
            .accessibilityLabel("Archive")

            Spacer()

            Menu {
                Button {
                    model.openCompose(accountId: message.accountId, replyTo: message)
                } label: {
                    Label(model.text("compose.titleReply", fallback: "Reply"), systemImage: "arrowshape.turn.up.left")
                }
                Button {
                    Task { localSummary = await model.summarize(message) }
                } label: {
                    Label("Summarize", systemImage: "sparkles")
                }
                Button {
                    Task { await model.classify(message) }
                } label: {
                    Label("Classify with AI", systemImage: "tag")
                }
            } label: {
                Image(systemName: "ellipsis.circle")
            }
            .accessibilityLabel("More actions")
        }
        .font(.title3)
        .padding(.horizontal, 18)
        .padding(.vertical, 9)
        .background(.bar)
    }

    private var initials: String {
        let source = message.from?.displayName ?? message.from?.address ?? "?"
        return source.split(separator: " ").prefix(2).compactMap(\.first).map(String.init).joined().uppercased()
    }

    private func formatDate(_ milliseconds: Int64) -> String {
        let date = Date(timeIntervalSince1970: Double(milliseconds) / 1000)
        return date.formatted(date: .abbreviated, time: .shortened)
    }

    private func loadBody() async {
        bodyState = .loading
        if let body = await model.body(for: message) {
            bodyState = .loaded(body)
        } else {
            bodyState = .failed(model.errorMessage ?? model.text("reader.loadFailed", fallback: "Message body could not be loaded"))
        }
    }
}

struct SafeHTMLView: UIViewRepresentable {
    let html: String

    func makeUIView(context: Context) -> UITextView {
        let view = UITextView()
        view.isEditable = false
        view.isSelectable = true
        view.isScrollEnabled = false
        view.backgroundColor = .clear
        view.textContainerInset = .zero
        view.textContainer.lineFragmentPadding = 0
        view.adjustsFontForContentSizeCategory = true
        view.dataDetectorTypes = [.link]
        view.linkTextAttributes = [.foregroundColor: UIColor.systemBlue]
        return view
    }

    func updateUIView(_ view: UITextView, context: Context) {
        let document = "<meta name=\"viewport\" content=\"width=device-width, initial-scale=1\"><style>body{font:-apple-system-body;line-height:1.45;overflow-wrap:anywhere}img{max-width:100%;height:auto}table{max-width:100%;border-collapse:collapse}a{color:#0b6bcb}</style>\(html)"
        guard let data = document.data(using: .utf8) else {
            view.text = html
            return
        }
        do {
            let attributed = try NSAttributedString(
                data: data,
                options: [
                    .documentType: NSAttributedString.DocumentType.html,
                    .characterEncoding: String.Encoding.utf8.rawValue
                ],
                documentAttributes: nil
            )
            view.attributedText = attributed
        } catch {
            view.text = MimeParser.stripHTML(html)
        }
    }
}
