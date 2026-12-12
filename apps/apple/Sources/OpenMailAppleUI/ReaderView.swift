import OpenMailApple
import SwiftUI
import WebKit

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
                    VStack(alignment: .leading, spacing: 18) {
                        header(message)
                        Divider()
                        if model.isLoadingBody {
                            ProgressView(t("common.loading"))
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
                                Text(t("inbox.noContent"))
                                    .foregroundStyle(.secondary)
                            }
                        } else {
                            Text(message.snippet ?? "Select the message to load its content.")
                                .foregroundStyle(.secondary)
                        }
                        if let summary {
                            VStack(alignment: .leading, spacing: 6) {
                                Label(t("inbox.threadSummaryTitle"), systemImage: "sparkles")
                                    .font(.system(size: 11, weight: .medium))
                                    .foregroundStyle(Theme.secondary)
                                Text(summary)
                                    .font(.system(size: 12.5))
                                    .textSelection(.enabled)
                            }
                            .card()
                        }
                    }
                    .padding(.horizontal, 24)
                    .padding(.vertical, 20)
                    .frame(maxWidth: 820, alignment: .leading)
                    .frame(maxWidth: .infinity, alignment: .center)
                }
                .toolbar {
                    ToolbarItemGroup(placement: .primaryAction) {
                        Button { model.markSeen(message, seen: !message.seen) } label: {
                            Image(systemName: message.seen ? "envelope" : "envelope.open")
                        }
                        .help(t("inbox.markAsRead"))
                        Button { model.toggleFlag(message) } label: {
                            Image(systemName: message.flagged ? "flag.fill" : "flag")
                        }
                        .help(t("inbox.markImportant"))
                        Button { showingReply = true } label: {
                            Image(systemName: "arrowshape.turn.up.left")
                        }
                        .help(t("inbox.reply"))
                        Button { Task { await runSummary(message) } } label: {
                            if summarizing { ProgressView().controlSize(.small) }
                            else { Image(systemName: "sparkles") }
                        }
                        .help(t("inbox.summarizeThread"))
                        .disabled(!model.hasAIKey || summarizing)
                    }
                }
                .sheet(isPresented: $showingReply) {
                    ComposeView(mode: .reply(message), isPresented: $showingReply)
                        .environment(model)
                }
            } else {
                ContentUnavailableView(t("inbox.noSelection"), systemImage: "envelope",
                                       description: Text(t("inbox.noSelectionHint")))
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
            Text(message.displaySubject)
                .font(.system(size: 17, weight: .semibold))
                .textSelection(.enabled)
            HStack(spacing: 10) {
                Circle()
                    .fill(.regularMaterial)
                    .frame(width: 34, height: 34)
                    .overlay {
                        Text(message.from?.initials ?? "?")
                            .font(.system(size: 12, weight: .semibold))
                            .foregroundStyle(Theme.secondary)
                    }
                    .overlay { Circle().strokeBorder(.separator, lineWidth: 0.5) }
                VStack(alignment: .leading, spacing: 2) {
                    Text(message.from?.displayName ?? "Unknown").font(.system(size: 12, weight: .medium))
                    Text(message.from?.address ?? "").font(.system(size: 11)).foregroundStyle(.secondary)
                }
                Spacer()
                Text(Date(timeIntervalSince1970: message.date / 1000).formatted(date: .abbreviated, time: .shortened))
                    .font(.system(size: 11)).foregroundStyle(.secondary)
            }
            HStack(spacing: 6) {
                if let category = model.categories.first(where: { $0.id == message.categoryId }) {
                    Label(category.name, systemImage: category.symbol)
                        .font(.system(size: 10.5, weight: .medium))
                        .padding(.horizontal, 8).padding(.vertical, 3)
                        .background(Color(hex: category.colorHex).opacity(0.14), in: Capsule())
                        .foregroundStyle(Color(hex: category.colorHex))
                }
                if message.aiPriority == .high {
                    Label(t("inbox.important"), systemImage: "flame.fill")
                        .font(.system(size: 10.5, weight: .medium))
                        .padding(.horizontal, 8).padding(.vertical, 3)
                        .background(.orange.opacity(0.14), in: Capsule())
                        .foregroundStyle(.orange)
                }
                if message.aiNeedsReply {
                    Label(t("inbox.needsReply"), systemImage: "arrowshape.turn.up.left.fill")
                        .font(.system(size: 10.5, weight: .medium))
                        .padding(.horizontal, 8).padding(.vertical, 3)
                        .background(.blue.opacity(0.14), in: Capsule())
                        .foregroundStyle(.blue)
                }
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
