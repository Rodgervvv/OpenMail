import SwiftUI

struct RootView: View {
    @EnvironmentObject private var model: AppModel

    var body: some View {
        TabView {
            NavigationStack {
                MailboxView()
            }
            .tabItem {
                Label(model.text("nav.mailboxes", fallback: "Mail"), systemImage: "tray.full")
            }

            NavigationStack {
                BoardsView()
            }
            .tabItem {
                Label(model.text("nav.categories", fallback: "Boards"), systemImage: "square.grid.2x2")
            }

            NavigationStack {
                SettingsView()
            }
            .tabItem {
                Label(model.text("nav.settings", fallback: "Settings"), systemImage: "gearshape")
            }
        }
        .tint(.accentColor)
        .sheet(isPresented: $model.showCompose) {
            if let draft = model.composeDraft {
                NavigationStack {
                    ComposeView(initialDraft: draft)
                }
                .environmentObject(model)
            }
        }
        .alert(
            model.text("common.error", fallback: "Something went wrong"),
            isPresented: Binding(
                get: { model.errorMessage != nil },
                set: { if !$0 { model.errorMessage = nil } }
            )
        ) {
            Button(model.text("common.close", fallback: "Close"), role: .cancel) {
                model.errorMessage = nil
            }
        } message: {
            Text(model.errorMessage ?? "")
        }
        .safeAreaInset(edge: .top, spacing: 0) {
            if let status = model.statusMessage {
                HStack(spacing: 10) {
                    Image(systemName: "checkmark.circle.fill")
                        .foregroundStyle(.green)
                    Text(status)
                        .font(.footnote)
                        .lineLimit(2)
                    Spacer(minLength: 0)
                    Button {
                        model.statusMessage = nil
                    } label: {
                        Image(systemName: "xmark")
                            .font(.caption.weight(.semibold))
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel(model.text("common.close", fallback: "Close"))
                }
                .padding(.horizontal, 14)
                .padding(.vertical, 9)
                .background(.thinMaterial)
                .transition(.move(edge: .top).combined(with: .opacity))
            }
        }
        .animation(.snappy, value: model.statusMessage)
    }
}
