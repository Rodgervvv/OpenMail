import OpenMailApple
import SwiftUI

/// A sidebar mailbox destination. Mirrors the Electron build's routes
/// (/important, /needs-reply, /inbox/{id}, /completed, /archive/{id}).
public enum MailScope: Hashable {
    case allInboxes
    case important
    case needsReply
    case inbox(UUID)
    case category(UUID)
    case allCompleted
    case completed(UUID)
    case allArchived
    case archived(UUID)

    var title: String {
        switch self {
        case .allInboxes: t("nav.allInboxes")
        case .important: t("inbox.important")
        case .needsReply: t("inbox.needsReply")
        case .inbox: t("nav.inbox")
        case .category: t("nav.categories")
        case .allCompleted: t("nav.completed")
        case .completed: t("nav.completed")
        case .archived: t("nav.archived")
        case .allArchived: t("nav.allArchived")
        }
    }

    var symbol: String {
        switch self {
        case .allInboxes: "tray.full"
        case .important: "flame"
        case .needsReply: "arrowshape.turn.up.left"
        case .inbox: "tray"
        case .category: "tag"
        case .allCompleted, .completed: "checkmark.circle"
        case .archived: "archivebox"
        case .allArchived: "archivebox"
        }
    }
}

public struct SidebarView: View {
    @Environment(AppModel.self) private var model
    @Binding var scope: MailScope

    public init(scope: Binding<MailScope>) {
        _scope = scope
    }

    public var body: some View {
        // Mail's sidebar is a mailbox list and nothing else: compose and fetch
        // live in the window toolbar, so no action strip competes with the rows.
        List(selection: Binding(
            get: { scope },
            set: { if let next = $0 { scope = next } }
        )) {
            Section(t("nav.smartMailboxes")) {
                scopeRow(.important, badge: model.unreadCount(matching: .important))
                scopeRow(.needsReply, badge: model.unreadCount(matching: .needsReply))
            }

            Section(t("nav.mailboxes")) {
                scopeRow(.allInboxes, badge: model.unreadCount(matching: .allInboxes))
                ForEach(model.accounts) { account in
                    scopeRow(.inbox(account.id), title: account.title,
                             badge: model.unreadCount(matching: .inbox(account.id)))
                }
            }

            if !model.categories.isEmpty {
                Section(t("nav.categories")) {
                    ForEach(model.categories) { category in
                        HStack(spacing: 6) {
                            Image(systemName: category.symbol)
                                .font(.system(size: 12))
                                .foregroundStyle(Color(hex: category.colorHex))
                                .frame(width: 18)
                            Text(category.name)
                            Spacer()
                            CountBadge(count: model.unreadCount(matching: .category(category.id)))
                        }
                        .tag(MailScope.category(category.id))
                    }
                }
            }

            Section(t("nav.completed")) {
                scopeRow(.allCompleted, title: t("nav.recentlyCompleted"), badge: 0)
                ForEach(model.accounts) { account in
                    scopeRow(.completed(account.id), title: account.title, badge: 0)
                }
            }

            Section(t("nav.archived")) {
                scopeRow(.allArchived, title: t("nav.allArchived"), badge: 0)
                ForEach(model.accounts) { account in
                    scopeRow(.archived(account.id), title: account.title, badge: 0)
                }
            }
        }
        .listStyle(.sidebar)
        .scrollContentBackground(.hidden)
        .padding(.horizontal, 2)
        .background {
            // The web build gives the sidebar its own surface; a slightly
            // stronger material keeps the three panes distinguishable.
            Rectangle().fill(.thickMaterial)
        }
        .overlay(alignment: .trailing) { Divider() }
    }

    private func scopeRow(_ value: MailScope, title: String? = nil, badge: Int) -> some View {
        HStack(spacing: 6) {
            Image(systemName: value.symbol)
                .font(.system(size: 12))
                .frame(width: 18)
            Text(title ?? value.title)
            Spacer()
            CountBadge(count: badge)
        }
        .tag(value)
        .contentShape(Rectangle())
    }
}

// MARK: - List

public struct MailListView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.openWindow) private var openWindow
    let scope: MailScope

    public init(scope: MailScope) {
        self.scope = scope
    }

    public var body: some View {
        VStack(spacing: 0) {
            listHeader
            Divider()
            messageList
        }
        .background(.background)
    }

    /// Mirrors Mail's list header: title + message count. Actions live in the
    /// window toolbar capsule, not in this column.
    private var listHeader: some View {
        HStack(alignment: .top, spacing: 8) {
            VStack(alignment: .leading, spacing: 1) {
                Text(model.scopeTitle)
                    .font(.system(size: 17, weight: .bold))
                Text(t("inbox.messageCount", count: model.messages.count))
                    .font(.system(size: 11))
                    .foregroundStyle(Theme.secondary)
            }
            Spacer(minLength: 4)
        }
        .padding(.horizontal, 14)
        .padding(.top, 10)
        .padding(.bottom, 8)
        .background(.bar)
    }

    private var messageList: some View {
        List(selection: Binding(
            get: { model.selectedMessage?.id },
            set: { id in
                if let message = model.messages.first(where: { $0.id == id }) {
                    Task { await model.open(message) }
                }
            }
        )) {
            if let digest = model.digest, !digest.isEmpty {
                Section {
                    DigestCard(points: digest)
                }
            }
            ForEach(model.messages) { message in
                MessageRow(message: message)
                    .tag(message.id)
                    .contextMenu {
                        Button(message.seen ? t("inbox.markAsUnread") : t("inbox.markAsRead")) {
                            model.markSeen(message, seen: !message.seen)
                        }
                        Button(message.flagged ? t("inbox.unmarkImportant") : t("inbox.markImportant")) { model.toggleFlag(message) }
                        Divider()
                        if let category = model.categories.first(where: { $0.id == message.categoryId }) {
                            Text(t("inbox.categoryLabelValue", ["name": category.name]))
                        }
                    }
            }
        }
        .listStyle(.inset)
        .scrollContentBackground(.hidden)
        .overlay {
            if model.messages.isEmpty {
                ContentUnavailableView(
                    model.scopeTitle,
                    systemImage: "tray",
                    description: Text(emptyHint)
                )
            }
        }
    }

    private var emptyHint: String {
        if model.accounts.isEmpty { return t("accounts.emptyBody") }
        if model.showUnreadOnly { return t("inbox.emptyUnread") }
        if case .category = scope { return t("inbox.emptyCategory") }
        return t("common.loading")
    }
}

struct DigestCard: View {
    let points: [String]
    @State private var expanded = true

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack {
                Label(t("inbox.digest"), systemImage: "book")
                    .font(.system(size: 11, weight: .medium))
                    .foregroundStyle(Theme.secondary)
                Spacer()
                Button(expanded ? t("inbox.collapse") : t("inbox.expand")) { expanded.toggle() }
                    .buttonStyle(.plain)
                    .font(.system(size: 11))
                    .foregroundStyle(Theme.secondary)
            }
            if expanded {
                ForEach(points, id: \.self) { point in
                    HStack(alignment: .firstTextBaseline, spacing: 6) {
                        Text("•").foregroundStyle(Theme.secondary)
                        Text(point).font(.system(size: 12))
                    }
                }
            }
        }
        .card()
        .listRowInsets(EdgeInsets(top: 6, leading: 10, bottom: 6, trailing: 10))
        .listRowBackground(Color.clear)
    }
}

struct MessageRow: View {
    let message: MailMessage

    var body: some View {
        HStack(alignment: .top, spacing: 9) {
            Circle()
                .fill(message.seen ? Color.clear : Color.accentColor)
                .frame(width: 7, height: 7)
                .padding(.top, 5)
            VStack(alignment: .leading, spacing: 2) {
                HStack(alignment: .firstTextBaseline, spacing: 8) {
                    Text(message.from?.displayName ?? t("inbox.unknownSender"))
                        .font(.system(size: 12, weight: message.seen ? .regular : .semibold))
                        .lineLimit(1)
                    Spacer(minLength: 4)
                    Text(Self.dateLabel(message.date))
                        .font(.system(size: 11))
                        .foregroundStyle(Theme.secondary)
                    if message.flagged {
                        Image(systemName: "flag.fill")
                            .font(.system(size: 9))
                            .foregroundStyle(.orange)
                    }
                }
                Text(message.displaySubject)
                    .font(.system(size: 12, weight: message.seen ? .regular : .medium))
                    .lineLimit(1)
                if let snippet = message.displaySnippet, !snippet.isEmpty {
                    Text(snippet)
                        .font(.system(size: 11))
                        .foregroundStyle(Theme.secondary)
                        .lineLimit(2)
                }
                if message.aiPriority == .high || message.aiNeedsReply {
                    HStack(spacing: 6) {
                        if message.aiPriority == .high {
                            Label(t("inbox.important"), systemImage: "flame.fill")
                                .foregroundStyle(.orange)
                        }
                        if message.aiNeedsReply {
                            Label(t("inbox.needsReply"), systemImage: "arrowshape.turn.up.left.fill")
                                .foregroundStyle(.blue)
                        }
                    }
                    .font(.system(size: 10, weight: .medium))
                    .labelStyle(.titleAndIcon)
                }
            }
        }
        .padding(.vertical, 3)
    }

    static func dateLabel(_ epochMS: TimeInterval) -> String {
        let date = Date(timeIntervalSince1970: epochMS / 1000)
        let calendar = Calendar.current
        if calendar.isDateInToday(date) {
            // Mail shows only the time for today, then a locale-aware date.
            return date.formatted(date: .omitted, time: .shortened)
        } else if calendar.isDate(date, equalTo: Date(), toGranularity: .year) {
            return date.formatted(.dateTime.month(.abbreviated).day())
        } else {
            return date.formatted(.dateTime.year(.twoDigits).month(.abbreviated).day())
        }
    }
}

extension Color {
    init(hex: String) {
        let cleaned = hex.trimmingCharacters(in: CharacterSet(charactersIn: "#"))
        var value: UInt64 = 0
        Scanner(string: cleaned).scanHexInt64(&value)
        let r = Double((value >> 16) & 0xFF) / 255
        let g = Double((value >> 8) & 0xFF) / 255
        let b = Double(value & 0xFF) / 255
        self.init(red: r, green: g, blue: b)
    }
}
