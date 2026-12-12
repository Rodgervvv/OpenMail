import OpenMailApple
import SwiftUI

public struct MailListView: View {
    @Environment(AppModel.self) private var model

    public init() {}

    public var body: some View {
        @Bindable var model = model
        List(selection: Binding(
            get: { model.selectedMessage?.id },
            set: { id in
                if let message = model.messages.first(where: { $0.id == id }) {
                    Task { await model.open(message) }
                }
            }
        )) {
            ForEach(model.messages) { message in
                MessageRow(message: message)
                    .tag(message.id)
                    .contextMenu {
                        Button(message.seen ? "Mark as unread" : "Mark as read") {
                            model.markSeen(message, seen: !message.seen)
                        }
                        Button(message.flagged ? "Remove flag" : "Flag") { model.toggleFlag(message) }
                        if let category = model.categories.first(where: { $0.id == message.categoryId }) {
                            Text("Category: \(category.name)")
                        }
                    }
            }
        }
        .listStyle(.inset)
        .overlay {
            if model.messages.isEmpty {
                ContentUnavailableView(
                    "No messages",
                    systemImage: "tray",
                    description: Text(model.accounts.isEmpty
                        ? "Add an IMAP account to start receiving mail."
                        : "Sync to fetch the latest mail.")
                )
            }
        }
        .searchable(text: Binding(get: { model.searchText }, set: { model.searchText = $0; model.reloadMessages() }),
                    placement: .sidebar, prompt: "Search mail")
        .toolbar {
            ToolbarItem(placement: .status) {
                if model.isSyncing {
                    ProgressView().controlSize(.small)
                }
            }
            ToolbarItem {
                Button {
                    Task { await model.syncNow() }
                } label: {
                    Image(systemName: "arrow.clockwise")
                }
                .disabled(model.isSyncing || model.accounts.isEmpty)
                .help("Check for new mail")
            }
        }
    }
}

struct MessageRow: View {
    let message: MailMessage

    var body: some View {
        HStack(alignment: .top, spacing: 10) {
            Circle()
                .fill(Color(hex: "#5B7FFF").opacity(message.seen ? 0.12 : 0.85))
                .frame(width: 7, height: 7)
                .padding(.top, 6)
            VStack(alignment: .leading, spacing: 3) {
                HStack(alignment: .firstTextBaseline) {
                    Text(message.from?.displayName ?? "Unknown sender")
                        .font(.system(size: 12, weight: message.seen ? .regular : .semibold))
                        .lineLimit(1)
                    Spacer(minLength: 6)
                    Text(Self.dateLabel(message.date))
                        .font(.system(size: 11))
                        .foregroundStyle(.secondary)
                }
                Text(message.displaySubject)
                    .font(.system(size: 12, weight: message.seen ? .regular : .medium))
                    .lineLimit(1)
                if let snippet = message.displaySnippet, !snippet.isEmpty {
                    Text(snippet)
                        .font(.system(size: 11))
                        .foregroundStyle(.secondary)
                        .lineLimit(2)
                }
                if let priority = message.aiPriority, priority == .high {
                    Label("Important", systemImage: "exclamationmark.triangle.fill")
                        .font(.system(size: 10, weight: .medium))
                        .foregroundStyle(.orange)
                }
            }
            if message.flagged {
                Image(systemName: "flag.fill")
                    .font(.system(size: 9))
                    .foregroundStyle(.orange)
            }
        }
        .padding(.vertical, 4)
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
