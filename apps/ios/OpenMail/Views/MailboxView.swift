import SwiftUI

extension MailView {
    var title: String {
        switch self {
        case .inbox: return "Inbox"
        case .unread: return "Unread"
        case .flagged: return "Flagged"
        case .drafts: return "Drafts"
        case .sent: return "Sent"
        }
    }

    var systemImage: String {
        switch self {
        case .inbox: return "tray"
        case .unread: return "envelope.badge"
        case .flagged: return "flag"
        case .drafts: return "doc.text"
        case .sent: return "paperplane"
        }
    }
}

struct MailboxView: View {
    @EnvironmentObject private var model: AppModel
    @State private var search = ""

    var body: some View {
        VStack(spacing: 0) {
            accountStrip
            viewStrip
            syncStrip
            content
        }
        .background(Color(uiColor: .systemGroupedBackground))
        .navigationTitle(navigationTitle)
        .navigationBarTitleDisplayMode(.inline)
        .searchable(
            text: $search,
            placement: .navigationBarDrawer(displayMode: .automatic),
            prompt: Text(model.text("inbox.search", fallback: "Search mail"))
        )
        .onChange(of: search) { _, value in
            model.updateSearch(value)
        }
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                Button {
                    model.openCompose()
                } label: {
                    Label(model.text("nav.newMessage", fallback: "New Message"), systemImage: "square.and.pencil")
                }
                .disabled(model.accounts.isEmpty)
            }
        }
        .task {
            await model.reloadMessages()
        }
        .navigationDestination(for: MailMessage.self) { message in
            ReaderView(message: message)
        }
    }

    private var navigationTitle: String {
        if let accountId = model.selectedAccountId,
           let account = model.accounts.first(where: { $0.id == accountId }) {
            return "\(account.title) · \(model.selectedView.title)"
        }
        return model.selectedView == .inbox
            ? model.text("nav.allInboxes", fallback: "All Inboxes")
            : model.selectedView.title
    }

    private var accountStrip: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 8) {
                accountChip(
                    title: model.text("nav.allInboxes", fallback: "All Inboxes"),
                    selected: model.selectedAccountId == nil
                ) {
                    model.setAccount(nil)
                }
                ForEach(model.accounts) { account in
                    accountChip(title: account.title, selected: model.selectedAccountId == account.id) {
                        model.setAccount(account.id)
                    }
                }
            }
            .padding(.horizontal, 14)
            .padding(.vertical, 9)
        }
        .background(Color(uiColor: .systemBackground))
    }

    private func accountChip(title: String, selected: Bool, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Text(title)
                .font(.subheadline.weight(selected ? .semibold : .regular))
                .padding(.horizontal, 12)
                .padding(.vertical, 7)
                .foregroundStyle(selected ? Color.white : Color.primary)
                .background(selected ? Color.accentColor : Color(uiColor: .secondarySystemFill), in: Capsule())
        }
        .buttonStyle(.plain)
    }

    private var viewStrip: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 6) {
                ForEach(MailView.allCases) { view in
                    let selected = model.selectedView == view
                    Button {
                        model.setView(view)
                    } label: {
                        Label(view.title, systemImage: view.systemImage)
                            .font(.footnote.weight(selected ? .semibold : .medium))
                            .padding(.horizontal, 10)
                            .padding(.vertical, 7)
                            .foregroundStyle(selected ? Color.accentColor : Color.secondary)
                            .background(selected ? Color.accentColor.opacity(0.12) : Color.clear, in: Capsule())
                    }
                    .buttonStyle(.plain)
                }
            }
            .padding(.horizontal, 10)
            .padding(.bottom, 8)
        }
        .background(Color(uiColor: .systemBackground))
    }

    @ViewBuilder
    private var syncStrip: some View {
        let failedAccounts = model.syncSnapshot.accounts.filter { account in
            account.folders.values.contains(where: { $0.phase == "failed" })
        }
        if !failedAccounts.isEmpty {
            VStack(spacing: 6) {
                ForEach(failedAccounts) { account in
                    HStack(spacing: 10) {
                        Image(systemName: "exclamationmark.triangle.fill")
                            .foregroundStyle(.orange)
                        VStack(alignment: .leading, spacing: 2) {
                            Text(account.label ?? account.email)
                                .font(.footnote.weight(.semibold))
                            Text(failureText(account))
                                .font(.caption)
                                .foregroundStyle(.secondary)
                        }
                        Spacer(minLength: 4)
                        Button(model.text("common.retry", fallback: "Retry")) {
                            Task { await model.retryAccount(account.accountId) }
                        }
                        .buttonStyle(.bordered)
                        .controlSize(.small)
                    }
                    .padding(.horizontal, 14)
                    .padding(.vertical, 8)
                }
            }
            .background(Color.orange.opacity(0.10))
        }
    }

    private func failureText(_ account: MailAccountSyncStatus) -> String {
        let failures = account.folders.values.compactMap(\.failure)
        if failures.contains(.credentials) {
            return model.text("mailSync.failure.credentials", fallback: "Sign-in failed. Cached mail is still available.")
        }
        if failures.contains(.offline) || failures.contains(.connection) {
            return model.text("mailSync.failure.connection", fallback: "Connection failed. Cached mail is still available.")
        }
        return model.text("mailSync.failure.server", fallback: "The server could not complete this folder.")
    }

    @ViewBuilder
    private var content: some View {
        if model.isLoading {
            VStack(spacing: 12) {
                ProgressView()
                Text(model.text("mailSync.first", fallback: "Fetching mail for the first time…"))
                    .foregroundStyle(.secondary)
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        } else if model.selectedView == .drafts, !model.drafts.isEmpty {
            draftList
        } else if model.messages.isEmpty {
            ContentUnavailableView {
                Label(emptyTitle, systemImage: model.selectedView.systemImage)
            } description: {
                Text(emptyDescription)
            } actions: {
                if model.accounts.isEmpty {
                    Button(model.text("accounts.add", fallback: "Add account")) {
                        NotificationCenter.default.post(name: .openMailShowAccounts, object: nil)
                    }
                    .buttonStyle(.borderedProminent)
                } else {
                    Button(model.text("inbox.refresh", fallback: "Refresh")) {
                        Task { await model.refresh() }
                    }
                    .buttonStyle(.bordered)
                }
            }
        } else if model.selectedView == .drafts {
            List(model.drafts) { draft in
                Button {
                    model.composeDraft = draft
                    model.showCompose = true
                } label: {
                    DraftRow(draft: draft, account: model.accounts.first(where: { $0.id == draft.accountId }))
                }
                .buttonStyle(.plain)
            }
            .listStyle(.plain)
            .refreshable { await model.reloadAll() }
        } else {
            List(model.messages) { message in
                NavigationLink(value: message) {
                    MailRow(
                        message: message,
                        account: model.accounts.first(where: { $0.id == message.accountId })
                    )
                }
                .listRowInsets(EdgeInsets(top: 10, leading: 14, bottom: 10, trailing: 14))
            }
            .listStyle(.plain)
            .refreshable {
                await model.refresh()
            }
        }
    }

    private var draftList: some View {
        List(model.drafts) { draft in
            Button {
                model.composeDraft = draft
                model.showCompose = true
            } label: {
                DraftRow(draft: draft, account: model.accounts.first(where: { $0.id == draft.accountId }))
            }
            .buttonStyle(.plain)
        }
        .listStyle(.plain)
        .refreshable { await model.reloadAll() }
    }

    private var emptyTitle: String {
        if model.selectedView == .drafts {
            return model.text("inbox.emptyDrafts", fallback: "No drafts")
        }
        if model.selectedView == .sent {
            return model.text("inbox.emptySent", fallback: "No sent mail")
        }
        return model.text("inbox.emptyTitle", fallback: "No mail here")
    }

    private var emptyDescription: String {
        if model.accounts.isEmpty {
            return model.text("accounts.emptyBody", fallback: "Add a mail account to start syncing.")
        }
        return model.text("inbox.emptyBody", fallback: "Pull to refresh, or change the account and filter.")
    }
}

struct MailRow: View {
    let message: MailMessage
    let account: MailAccount?

    var body: some View {
        HStack(alignment: .top, spacing: 11) {
            Circle()
                .fill(message.seen ? Color.clear : Color.accentColor)
                .frame(width: 8, height: 8)
                .padding(.top, 6)

            VStack(alignment: .leading, spacing: 5) {
                HStack(alignment: .firstTextBaseline, spacing: 8) {
                    Text(message.from?.displayName ?? account?.title ?? "OpenMail")
                        .font(.subheadline.weight(message.seen ? .medium : .bold))
                        .lineLimit(1)
                    Spacer(minLength: 4)
                    Text(formatDate(message.dateMs))
                        .font(.caption)
                        .foregroundStyle(.secondary)
                }

                Text(message.displaySubject)
                    .font(.body.weight(message.seen ? .regular : .semibold))
                    .lineLimit(2)

                if !message.displaySnippet.isEmpty {
                    Text(message.displaySnippet)
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                        .lineLimit(2)
                }

                HStack(spacing: 7) {
                    if let account {
                        Text(account.title)
                            .font(.caption2)
                            .foregroundStyle(.secondary)
                    }
                    if message.flagged {
                        Image(systemName: "flag.fill")
                            .font(.caption2)
                            .foregroundStyle(.orange)
                    }
                    if message.hasAttachments {
                        Image(systemName: "paperclip")
                            .font(.caption2)
                            .foregroundStyle(.secondary)
                    }
                    if let code = message.verificationCode {
                        Text(code)
                            .font(.caption2.monospacedDigit().weight(.semibold))
                            .padding(.horizontal, 6)
                            .padding(.vertical, 2)
                            .background(Color.accentColor.opacity(0.12), in: Capsule())
                    }
                    if message.completedAt != nil {
                        Label("Done", systemImage: "checkmark.circle.fill")
                            .font(.caption2)
                            .foregroundStyle(.green)
                    }
                }
            }
        }
        .contentShape(Rectangle())
        .accessibilityElement(children: .combine)
        .accessibilityLabel("\(message.from?.displayName ?? ""), \(message.displaySubject)")
        .accessibilityValue(message.seen ? "Read" : "Unread")
    }

    private func formatDate(_ milliseconds: Int64) -> String {
        let date = Date(timeIntervalSince1970: Double(milliseconds) / 1000)
        if Calendar.current.isDateInToday(date) {
            return date.formatted(date: .omitted, time: .shortened)
        }
        return date.formatted(.dateTime.month(.abbreviated).day())
    }
}

private struct DraftRow: View {
    let draft: EmailDraft
    let account: MailAccount?

    var body: some View {
        VStack(alignment: .leading, spacing: 5) {
            HStack {
                Text(draft.to.isEmpty ? "No recipient" : draft.to.map(\.address).joined(separator: ", "))
                    .font(.subheadline.weight(.semibold))
                    .lineLimit(1)
                Spacer()
                if draft.status == "unknown" {
                    Label("Unconfirmed", systemImage: "questionmark.circle.fill")
                        .font(.caption)
                        .foregroundStyle(.orange)
                }
            }
            Text(draft.subject.isEmpty ? "(no subject)" : draft.subject)
                .lineLimit(1)
            Text(draft.bodyText)
                .font(.footnote)
                .foregroundStyle(.secondary)
                .lineLimit(2)
            Text(account?.title ?? "Draft")
                .font(.caption2)
                .foregroundStyle(.tertiary)
        }
    }
}

extension Notification.Name {
    static let openMailShowAccounts = Notification.Name("openMailShowAccounts")
}
