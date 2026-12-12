import OpenMailApple
import SwiftUI
import WebKit

public struct SidebarView: View {
    @Environment(AppModel.self) private var model
    @Binding var showingSettings: Bool
    @Binding var showingCompose: Bool

    public init(showingSettings: Binding<Bool>, showingCompose: Binding<Bool>) {
        _showingSettings = showingSettings
        _showingCompose = showingCompose
    }

    public var body: some View {
        @Bindable var model = model
        List {
            Section("Mailboxes") {
                Label("All Mail", systemImage: "tray.full")
                    .badge(model.unreadCount)
                    .contentShape(Rectangle())
                    .onTapGesture { model.selectedCategoryId = nil; model.reloadMessages() }
                    .fontWeight(model.selectedCategoryId == nil ? .semibold : .regular)
                Toggle(isOn: Binding(get: { model.showUnreadOnly }, set: { model.showUnreadOnly = $0; model.reloadMessages() })) {
                    Label("Unread only", systemImage: "circle.fill")
                        .font(.system(size: 12))
                }
                .toggleStyle(.checkbox)
            }

            if !model.categories.isEmpty {
                Section("Categories") {
                    ForEach(model.categories) { category in
                        HStack(spacing: 8) {
                            Image(systemName: category.symbol)
                                .font(.system(size: 11))
                                .foregroundStyle(Color(hex: category.colorHex))
                                .frame(width: 16)
                            Text(category.name)
                            Spacer()
                            if model.selectedCategoryId == category.id {
                                Image(systemName: "checkmark")
                                    .font(.system(size: 9))
                                    .foregroundStyle(.secondary)
                            }
                        }
                        .contentShape(Rectangle())
                        .onTapGesture {
                            model.selectedCategoryId = category.id
                            model.reloadMessages()
                        }
                    }
                }
            }

            if !model.accounts.isEmpty {
                Section("Accounts") {
                    ForEach(model.accounts) { account in
                        Label(account.title, systemImage: "person.crop.circle")
                            .font(.system(size: 12))
                    }
                }
            }
        }
        .listStyle(.sidebar)
        .safeAreaInset(edge: .bottom) {
            HStack(spacing: 6) {
                Button {
                    showingCompose = true
                } label: {
                    Label("New message", systemImage: "square.and.pencil")
                        .labelStyle(.titleAndIcon)
                }
                .buttonStyle(.borderedProminent)
                .disabled(model.accounts.isEmpty)
                Spacer()
                Button {
                    showingSettings = true
                } label: {
                    Image(systemName: "gearshape")
                }
                .help("Settings")
            }
            .padding(10)
        }
    }
}

// MARK: - Reader

public struct ReaderView: View {
    @Environment(AppModel.self) private var model
    @State private var summary: String?
    @State private var summarizing = false
    @State private var showingReply = false

    public init() {}

    public var body: some View {
        Group {
            if let message = model.selectedMessage {
                ScrollView {
                    VStack(alignment: .leading, spacing: 16) {
                        header(message)
                        Divider()
                        if model.isLoadingBody {
                            ProgressView("Loading message…")
                        } else if let body = model.body(for: message) {
                            if let html = body.html {
                                EmailBodyView(html: html, text: nil,
                                              loadRemoteImages: model.preferences.loadRemoteImages)
                                    .frame(minHeight: 360)
                            } else if let text = body.text {
                                Text(text)
                                    .font(.system(size: 13))
                                    .textSelection(.enabled)
                                    .frame(maxWidth: .infinity, alignment: .leading)
                            } else {
                                Text("This message has no readable content.")
                                    .foregroundStyle(.secondary)
                            }
                        } else {
                            Text(message.snippet ?? "Select the message to load its content.")
                                .foregroundStyle(.secondary)
                        }
                        if let summary {
                            GroupBox("Summary") {
                                Text(summary).font(.system(size: 12)).textSelection(.enabled)
                            }
                        }
                    }
                    .padding(20)
                }
                .toolbar {
                    ToolbarItemGroup(placement: .primaryAction) {
                        Button {
                            model.markSeen(message, seen: !message.seen)
                        } label: { Image(systemName: message.seen ? "envelope.badge" : "envelope.open") }
                            .help("Toggle read state")
                        Button { model.toggleFlag(message) } label: {
                            Image(systemName: message.flagged ? "flag.fill" : "flag")
                        }
                        .help("Flag")
                        Button { showingReply = true } label: { Image(systemName: "arrowshape.turn.up.left") }
                            .help("Reply")
                        Button { Task { await runSummary(message) } } label: {
                            if summarizing { ProgressView().controlSize(.small) }
                            else { Image(systemName: "sparkles") }
                        }
                        .help("Summarize with AI")
                        .disabled(!model.hasAIKey || summarizing)
                    }
                }
                .sheet(isPresented: $showingReply) {
                    ComposeView(mode: .reply(message), isPresented: $showingReply)
                        .environment(model)
                }
            } else {
                ContentUnavailableView("No message selected", systemImage: "envelope",
                                       description: Text("Choose a message from the list."))
            }
        }
    }

    private func runSummary(_ message: MailMessage) async {
        summarizing = true
        defer { summarizing = false }
        summary = await model.summarize(message)
        if summary == nil { summary = "Could not summarize — check the AI settings." }
    }

    @ViewBuilder
    private func header(_ message: MailMessage) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(message.displaySubject).font(.title3).fontWeight(.semibold).textSelection(.enabled)
            HStack(spacing: 10) {
                Circle()
                    .fill(Color(hex: "#5B7FFF").opacity(0.18))
                    .frame(width: 32, height: 32)
                    .overlay(Text(message.from?.initials ?? "?").font(.system(size: 12, weight: .semibold)))
                VStack(alignment: .leading, spacing: 2) {
                    Text(message.from?.displayName ?? "Unknown").font(.system(size: 12, weight: .medium))
                    Text(message.from?.address ?? "").font(.system(size: 11)).foregroundStyle(.secondary)
                }
                Spacer()
                Text(Date(timeIntervalSince1970: message.date / 1000).formatted(date: .abbreviated, time: .shortened))
                    .font(.system(size: 11)).foregroundStyle(.secondary)
            }
            if let category = model.categories.first(where: { $0.id == message.categoryId }) {
                Label(category.name, systemImage: category.symbol)
                    .font(.system(size: 10, weight: .medium))
                    .padding(.horizontal, 7).padding(.vertical, 2)
                    .background(Color(hex: category.colorHex).opacity(0.15), in: Capsule())
                    .foregroundStyle(Color(hex: category.colorHex))
            }
        }
    }
}

// MARK: - HTML body

public struct EmailBodyView: NSViewRepresentable {
    let html: String?
    let text: String?
    let loadRemoteImages: Bool

    public init(html: String?, text: String?, loadRemoteImages: Bool) {
        self.html = html
        self.text = text
        self.loadRemoteImages = loadRemoteImages
    }

    public func makeNSView(context: Context) -> WKWebView {
        let configuration = WKWebViewConfiguration()
        configuration.defaultWebpagePreferences.allowsContentJavaScript = false
        let view = WKWebView(frame: .zero, configuration: configuration)
        view.setValue(false, forKey: "drawsBackground")
        return view
    }

    public func updateNSView(_ view: WKWebView, context: Context) {
        if let html {
            let sanitized = HTMLSanitizer.sanitize(html, allowRemoteImages: loadRemoteImages)
            view.loadHTMLString(sanitized, baseURL: nil)
        } else if let text {
            let escaped = text
                .replacingOccurrences(of: "&", with: "&amp;")
                .replacingOccurrences(of: "<", with: "&lt;")
                .replacingOccurrences(of: ">", with: "&gt;")
                .replacingOccurrences(of: "\n", with: "<br>")
            view.loadHTMLString(HTMLSanitizer.wrap(escaped), baseURL: nil)
        }
    }

    public func sizeThatFits(_ proposal: ProposedViewSize, nsView: WKWebView, context: Context) -> CGSize? { nil }
}

public enum HTMLSanitizer {
    /// Strips scripting, in-line JS and (unless allowed) remote assets so an
    /// untrusted message can never run code or track the reader.
    public static func sanitize(_ html: String, allowRemoteImages: Bool) -> String {
        var body = html
        body = body.replacingOccurrences(of: "<script[^>]*>[\\s\\S]*?</script>", with: "",
                                          options: [.regularExpression, .caseInsensitive])
        body = body.replacingOccurrences(of: "<iframe[^>]*>[\\s\\S]*?</iframe>", with: "",
                                          options: [.regularExpression, .caseInsensitive])
        body = body.replacingOccurrences(of: " on[a-z]+=\"[^\"]*\"", with: "",
                                          options: [.regularExpression, .caseInsensitive])
        if !allowRemoteImages {
            body = body.replacingOccurrences(of: "<img[^>]*>", with: "<span class='blocked-image'>[image blocked]</span>",
                                              options: [.regularExpression, .caseInsensitive])
        }
        return wrap(body)
    }

    public static func wrap(_ body: String) -> String {
        """
        <!DOCTYPE html><html><head><meta charset="utf-8">
        <style>
          :root { color-scheme: light dark; }
          body { font: -apple-system-body; font-size: 13px; margin: 0; padding: 0;
                 font-family: -apple-system, "SF Pro Text", sans-serif;
                 line-height: 1.5; word-wrap: break-word; }
          img { max-width: 100%; height: auto; }
          a { color: #2f6fed; }
          .blocked-image { color: #888; font-size: 11px; }
        </style></head><body>\(body)</body></html>
        """
    }
}
