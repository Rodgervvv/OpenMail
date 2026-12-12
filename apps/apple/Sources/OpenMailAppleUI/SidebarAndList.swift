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
    case completed
    case archived
    case allArchived

    var title: String {
        switch self {
        case .allInboxes: "所有收件箱"
        case .important: "重要"
        case .needsReply: "待回复"
        case .inbox: "收件箱"
        case .category: "分类"
        case .completed: "已完成"
        case .archived: "已归档"
        case .allArchived: "所有归档"
        }
    }

    var symbol: String {
        switch self {
        case .allInboxes: "tray.full"
        case .important: "flame"
        case .needsReply: "arrowshape.turn.up.left"
        case .inbox: "tray"
        case .category: "tag"
        case .completed: "checkmark.circle"
        case .archived: "archivebox"
        case .allArchived: "archivebox"
        }
    }
}

public struct SidebarView: View {
    @Environment(AppModel.self) private var model
    @Binding var scope: MailScope
    @Binding var showingSettings: Bool
    @Binding var showingCompose: Bool

    public init(scope: Binding<MailScope>, showingSettings: Binding<Bool>, showingCompose: Binding<Bool>) {
        _scope = scope
        _showingSettings = showingSettings
        _showingCompose = showingCompose
    }

    public var body: some View {
        VStack(spacing: 0) {
            // Top actions: compose + fetch, matching the web build's header.
            VStack(spacing: 6) {
                HStack(spacing: 8) {
                    Button {
                        showingCompose = true
                    } label: {
                        Label("写新邮件", systemImage: "square.and.pencil")
                            .frame(maxWidth: .infinity, alignment: .leading)
                    }
                    .glassSecondaryAction()
                    .controlSize(.large)
                    .disabled(model.accounts.isEmpty)

                    Button {
                        Task { await model.syncNow() }
                    } label: {
                        ZStack {
                            if model.isSyncing {
                                ProgressView().controlSize(.small)
                            } else {
                                Image(systemName: "arrow.clockwise")
                            }
                        }
                        .frame(width: 32, height: 32)
                        .contentShape(Circle())
                    }
                    .glassSecondaryAction()
                    .buttonBorderShape(.circle)
                    .help(model.isSyncing ? "正在收取…" : "收取新邮件")
                    .disabled(model.isSyncing || model.accounts.isEmpty)
                }
            }
            .padding(.horizontal, 10)
            .padding(.top, 6)

            List(selection: Binding(
                get: { scope },
                set: { if let next = $0 { scope = next } }
            )) {
                Section {
                    scopeRow(.important, badge: model.unreadCount(matching: .important))
                    scopeRow(.needsReply, badge: model.unreadCount(matching: .needsReply))
                }

                Section("邮箱") {
                    scopeRow(.allInboxes, badge: model.unreadCount(matching: .allInboxes))
                    ForEach(model.accounts) { account in
                        scopeRow(.inbox(account.id), title: account.title,
                                 badge: model.unreadCount(matching: .inbox(account.id)))
                    }
                }

                if !model.categories.isEmpty {
                    Section("分类") {
                        ForEach(model.categories) { category in
                            HStack(spacing: 6) {
                                Image(systemName: category.symbol)
                                    .font(.system(size: 11))
                                    .foregroundStyle(Color(hex: category.colorHex))
                                    .frame(width: 16)
                                Text(category.name)
                                Spacer()
                                CountBadge(count: model.unreadCount(matching: .category(category.id)))
                            }
                            .tag(MailScope.category(category.id))
                        }
                    }
                }

                Section("已完成") {
                    scopeRow(.completed, title: "最近完成", badge: 0)
                    ForEach(model.accounts) { account in
                        scopeRow(.completed, title: account.title, badge: 0)
                    }
                }

                Section("已归档") {
                    scopeRow(.allArchived, title: "所有归档", badge: 0)
                    ForEach(model.accounts) { account in
                        scopeRow(.archived, title: account.title, badge: 0)
                    }
                }
            }
            .listStyle(.sidebar)
            .scrollContentBackground(.hidden)
            .padding(.horizontal, 2)
        }
        .background {
            // The web build gives the sidebar its own surface; a slightly
            // stronger material keeps the three panes distinguishable.
            Rectangle().fill(.thickMaterial)
        }
        .overlay(alignment: .trailing) { Divider() }
        .safeAreaInset(edge: .bottom) {
            HStack {
                Spacer()
                Button {
                    showingSettings = true
                } label: {
                    Image(systemName: "gearshape")
                }
                .buttonStyle(.accessoryBar)
                .help("设置")
            }
            .padding(.horizontal, 10)
            .padding(.vertical, 6)
        }
    }

    private func scopeRow(_ value: MailScope, title: String? = nil, badge: Int) -> some View {
        HStack(spacing: 6) {
            Image(systemName: value.symbol).frame(width: 16)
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

    private var listHeader: some View {
        HStack(spacing: 4) {
            Text(headerTitle)
                .font(.system(size: 13, weight: .semibold))
                .lineLimit(1)
            Spacer()
            // Matching the web build's list toolbar: filter, complete-all,
            // digest, analyze, refresh — in that order.
            Toggle(isOn: Binding(get: { model.showUnreadOnly },
                                 set: { model.showUnreadOnly = $0; model.reloadMessages() })) {
                Image(systemName: "line.3.horizontal.decrease.circle")
            }
            .toggleStyle(.button)
            .buttonStyle(.accessoryBar)
            .help(model.showUnreadOnly ? "只显示未读" : "只显示未读（已开启）")

            Button {
                model.markAllVisibleCompleted()
            } label: { Image(systemName: "checkmark.circle") }
                .buttonStyle(.accessoryBar)
                .disabled(model.messages.isEmpty)
                .help("全部标为完成")

            Button {
                Task { await model.digestCurrentView() }
            } label: {
                if model.isDigesting { ProgressView().controlSize(.small) }
                else { Image(systemName: "book" ) }
            }
            .buttonStyle(.accessoryBar)
            .disabled(model.messages.isEmpty || model.isDigesting || !model.hasAIKey)
            .help("汇总当前视图")

            Button {
                Task { await model.analyzeCurrentView() }
            } label: {
                if model.isAnalyzing { ProgressView().controlSize(.small) }
                else { Image(systemName: "wand.and.stars") }
            }
            .buttonStyle(.accessoryBar)
            .disabled(model.messages.isEmpty || model.isAnalyzing || !model.hasAIKey)
            .help("分析当前视图全部")

            Button {
                Task { await model.syncNow() }
            } label: {
                if model.isSyncing { ProgressView().controlSize(.small) }
                else { Image(systemName: "arrow.clockwise") }
            }
            .buttonStyle(.accessoryBar)
            .disabled(model.isSyncing)
            .help("立即同步")
        }
        .padding(.horizontal, 10)
        .frame(height: 42)
        .background(.bar)
    }

    private var headerTitle: String {
        switch scope {
        case .allInboxes: "所有收件箱"
        case .important: "重要"
        case .needsReply: "待回复"
        case .inbox(let id): model.accounts.first { $0.id == id }?.title ?? "收件箱"
        case .category(let id): model.categories.first { $0.id == id }?.name ?? "分类"
        case .completed: "最近完成"
        case .archived: "已归档"
        case .allArchived: "所有归档"
        }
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
                        Button(message.seen ? "标记为未读" : "标记为已读") {
                            model.markSeen(message, seen: !message.seen)
                        }
                        Button(message.flagged ? "取消旗标" : "标记旗标") { model.toggleFlag(message) }
                        Divider()
                        if let category = model.categories.first(where: { $0.id == message.categoryId }) {
                            Text("分类：\(category.name)")
                        }
                    }
            }
        }
        .listStyle(.inset)
        .scrollContentBackground(.hidden)
        .overlay {
            if model.messages.isEmpty {
                ContentUnavailableView(
                    headerTitle,
                    systemImage: "tray",
                    description: Text(emptyHint)
                )
            }
        }
    }

    private var emptyHint: String {
        if model.accounts.isEmpty { return "添加 IMAP 账户后即可收取邮件。" }
        if model.showUnreadOnly { return "没有未读邮件。" }
        if case .category = scope { return "该分类下暂无邮件。" }
        return "同步以获取最新邮件。"
    }
}

struct DigestCard: View {
    let points: [String]
    @State private var expanded = true

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack {
                Label("视图汇总", systemImage: "book")
                    .font(.system(size: 11, weight: .medium))
                    .foregroundStyle(Theme.secondary)
                Spacer()
                Button(expanded ? "收起" : "展开") { expanded.toggle() }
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
                    Text(message.from?.displayName ?? "未知发件人")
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
                            Label("重要", systemImage: "flame.fill")
                                .foregroundStyle(.orange)
                        }
                        if message.aiNeedsReply {
                            Label("待回复", systemImage: "arrowshape.turn.up.left.fill")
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
        let formatter = DateFormatter()
        if Calendar.current.isDateInToday(date) {
            formatter.dateFormat = "HH:mm"
        } else if Calendar.current.isDate(date, equalTo: Date(), toGranularity: .year) {
            formatter.dateFormat = "dd MMM"
        } else {
            formatter.dateFormat = "dd MMM yy"
        }
        return formatter.string(from: date)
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
