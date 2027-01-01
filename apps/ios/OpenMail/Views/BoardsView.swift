import SwiftUI

struct BoardsView: View {
    @EnvironmentObject private var model: AppModel

    var body: some View {
        ScrollView {
            LazyVStack(spacing: 14) {
                summaryHeader
                if model.boards.filter(\.enabled).isEmpty {
                    ContentUnavailableView(
                        "No boards enabled",
                        systemImage: "square.grid.2x2",
                        description: Text("Enable or create boards in Settings.")
                    )
                    .padding(.top, 50)
                } else {
                    ForEach(model.boards.filter(\.enabled)) { board in
                        NavigationLink {
                            BoardDetailView(board: board)
                        } label: {
                            BoardCard(
                                board: board,
                                view: model.boardViews[board.id],
                                displayTitle: displayTitle(board)
                            )
                        }
                        .buttonStyle(.plain)
                    }
                }
            }
            .padding(16)
        }
        .background(Color(uiColor: .systemGroupedBackground))
        .navigationTitle(model.text("nav.categories", fallback: "Smart boards"))
        .refreshable {
            await model.reloadAll()
        }
        .task {
            await model.reloadBoards()
        }
    }

    private var summaryHeader: some View {
        HStack(spacing: 12) {
            VStack(alignment: .leading, spacing: 4) {
                Text("Smart views")
                    .font(.title3.weight(.bold))
                Text("Rules stay on this device and update as mail arrives.")
                    .font(.footnote)
                    .foregroundStyle(.secondary)
            }
            Spacer()
            Image(systemName: "sparkles")
                .font(.title2)
                .foregroundStyle(Color.accentColor)
        }
        .padding(16)
        .background(Color.accentColor.opacity(0.10), in: RoundedRectangle(cornerRadius: 18, style: .continuous))
    }

    private func displayTitle(_ board: BoardDefinition) -> String {
        switch board.id {
        case "important": return model.text("inbox.important", fallback: "Important")
        case "pending": return model.text("boards.pending", fallback: "Needs reply")
        case "verification": return model.text("inbox.verification", fallback: "Verification codes")
        default: return board.title
        }
    }
}

private struct BoardCard: View {
    let board: BoardDefinition
    let view: BoardView?
    let displayTitle: String

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack(alignment: .center, spacing: 10) {
                Image(systemName: board.icon)
                    .font(.headline)
                    .foregroundStyle(Color.accentColor)
                    .frame(width: 36, height: 36)
                    .background(Color.accentColor.opacity(0.12), in: RoundedRectangle(cornerRadius: 10))
                VStack(alignment: .leading, spacing: 2) {
                    Text(displayTitle)
                        .font(.headline)
                    Text(board.description)
                        .font(.caption)
                        .foregroundStyle(.secondary)
                        .lineLimit(2)
                }
                Spacer()
                VStack(alignment: .trailing, spacing: 1) {
                    Text("\(view?.total ?? 0)")
                        .font(.title3.monospacedDigit().weight(.bold))
                    Text("items")
                        .font(.caption2)
                        .foregroundStyle(.secondary)
                }
            }

            if let items = view?.items.prefix(3), !items.isEmpty {
                Divider()
                VStack(spacing: 8) {
                    ForEach(Array(items)) { item in
                        HStack(spacing: 8) {
                            Circle()
                                .fill(item.message.seen ? Color.clear : Color.accentColor)
                                .frame(width: 6, height: 6)
                            VStack(alignment: .leading, spacing: 1) {
                                Text(item.message.from?.displayName ?? "Unknown sender")
                                    .font(.caption.weight(.semibold))
                                    .lineLimit(1)
                                Text(item.message.displaySubject)
                                    .font(.caption)
                                    .foregroundStyle(.secondary)
                                    .lineLimit(1)
                            }
                            Spacer()
                            if let code = item.message.verificationCode {
                                Text(code)
                                    .font(.caption.monospacedDigit().weight(.semibold))
                            }
                        }
                    }
                }
            }

            HStack {
                if let newCount = view?.newCount, newCount > 0 {
                    Label("\(newCount) new", systemImage: "circle.fill")
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(Color.accentColor)
                }
                Spacer()
                Label("Open", systemImage: "chevron.right")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(.secondary)
            }
        }
        .padding(16)
        .background(Color(uiColor: .secondarySystemGroupedBackground), in: RoundedRectangle(cornerRadius: 18, style: .continuous))
        .overlay {
            RoundedRectangle(cornerRadius: 18, style: .continuous)
                .stroke(Color.primary.opacity(0.06), lineWidth: 1)
        }
    }
}

struct BoardDetailView: View {
    @EnvironmentObject private var model: AppModel
    let board: BoardDefinition

    var body: some View {
        let view = model.boardViews[board.id]
        List {
            if let view, !view.items.isEmpty {
                Section {
                    ForEach(view.items) { item in
                        HStack(alignment: .top, spacing: 10) {
                            NavigationLink(value: item.message) {
                                VStack(alignment: .leading, spacing: 4) {
                                    Text(item.message.from?.displayName ?? "Unknown sender")
                                        .font(.subheadline.weight(.semibold))
                                    Text(item.message.displaySubject)
                                        .font(.subheadline)
                                        .lineLimit(2)
                                    if !item.message.displaySnippet.isEmpty {
                                        Text(item.message.displaySnippet)
                                            .font(.caption)
                                            .foregroundStyle(.secondary)
                                            .lineLimit(2)
                                    }
                                }
                            }
                            Button {
                                Task {
                                    await model.setBoardAction(board, message: item.message, action: "complete")
                                }
                            } label: {
                                Image(systemName: "checkmark.circle")
                                    .font(.title3)
                            }
                            .buttonStyle(.plain)
                            .accessibilityLabel("Complete in \(board.title)")
                        }
                        .padding(.vertical, 3)
                    }
                } header: {
                    Text("\(view.total) active · \(view.newCount) new")
                }
            } else {
                ContentUnavailableView(
                    "Nothing here",
                    systemImage: board.icon,
                    description: Text("New matching mail will appear automatically.")
                )
            }
        }
        .navigationTitle(board.title)
        .navigationBarTitleDisplayMode(.inline)
        .navigationDestination(for: MailMessage.self) { message in
            ReaderView(message: message)
        }
        .refreshable { await model.reloadAll() }
        .task { await model.reloadAll() }
    }
}
