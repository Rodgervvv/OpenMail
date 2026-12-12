import Foundation

// MARK: - Address

public struct EmailAddress: Codable, Hashable, Sendable, Identifiable {
    public var name: String?
    public var address: String

    public var id: String { "\(name ?? "")<\(address.lowercased())>" }

    public init(name: String? = nil, address: String) {
        self.name = name
        self.address = address
    }

    public var displayName: String {
        if let name, !name.isEmpty { return name }
        return address
    }

    public var initials: String {
        let source = (name?.isEmpty == false ? name! : address)
        let parts = source.split(whereSeparator: { $0 == " " || $0 == "." || $0 == "-" }).prefix(2)
        let letters = parts.compactMap { $0.first.map(String.init) }
        return letters.isEmpty ? "?" : letters.joined().uppercased()
    }
}

// MARK: - Category

public struct MailCategory: Codable, Hashable, Sendable, Identifiable {
    public enum Action: String, Codable, CaseIterable, Sendable {
        case none, markRead, archive, delete

        public var title: String {
            switch self {
            case .none: "Nothing"
            case .markRead: "Mark as read"
            case .archive: "Archive"
            case .delete: "Delete"
            }
        }
    }

    public var id: UUID
    public var name: String
    /// Plain-language rule the AI uses to decide whether a message belongs here.
    public var prompt: String
    public var colorHex: String
    public var symbol: String
    public var action: Action
    public var sortIndex: Int

    public init(
        id: UUID = UUID(),
        name: String,
        prompt: String = "",
        colorHex: String = "#5B7FFF",
        symbol: String = "tag",
        action: Action = .none,
        sortIndex: Int = 0
    ) {
        self.id = id
        self.name = name
        self.prompt = prompt
        self.colorHex = colorHex
        self.symbol = symbol
        self.action = action
        self.sortIndex = sortIndex
    }
}

// MARK: - Message

public enum AiPriority: String, Codable, Sendable, CaseIterable {
    case high, normal, low
}

public struct MailMessage: Identifiable, Hashable, Sendable {
    public var id: String { "\(accountId):\(uidValidity):\(uid)" }

    public var accountId: UUID
    public var uid: UInt32
    public var uidValidity: UInt32
    public var messageId: String?
    public var subject: String?
    public var from: EmailAddress?
    public var to: [EmailAddress]
    public var cc: [EmailAddress]
    /// Epoch milliseconds — IMAP internal date or the Date header.
    public var date: TimeInterval
    public var seen: Bool
    public var flagged: Bool
    public var snippet: String?
    public var categoryId: UUID?
    public var aiSummary: String?
    public var aiPriority: AiPriority?
    /// Set when the AI judge thinks the message expects a reply.
    public var aiNeedsReply: Bool
    /// Full body, loaded lazily on open rather than for the whole list.
    public var htmlBody: String?
    public var textBody: String?
    public var hasAttachments: Bool

    public init(
        accountId: UUID,
        uid: UInt32,
        uidValidity: UInt32 = 0,
        messageId: String? = nil,
        subject: String? = nil,
        from: EmailAddress? = nil,
        to: [EmailAddress] = [],
        cc: [EmailAddress] = [],
        date: TimeInterval = 0,
        seen: Bool = false,
        flagged: Bool = false,
        snippet: String? = nil,
        categoryId: UUID? = nil,
        aiSummary: String? = nil,
        aiPriority: AiPriority? = nil,
        aiNeedsReply: Bool = false,
        htmlBody: String? = nil,
        textBody: String? = nil,
        hasAttachments: Bool = false
    ) {
        self.accountId = accountId
        self.uid = uid
        self.uidValidity = uidValidity
        self.messageId = messageId
        self.subject = subject
        self.from = from
        self.to = to
        self.cc = cc
        self.date = date
        self.seen = seen
        self.flagged = flagged
        self.snippet = snippet
        self.categoryId = categoryId
        self.aiSummary = aiSummary
        self.aiPriority = aiPriority
        self.aiNeedsReply = aiNeedsReply
        self.htmlBody = htmlBody
        self.textBody = textBody
        self.hasAttachments = hasAttachments
    }

    public var displaySubject: String {
        let trimmed = subject?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        return trimmed.isEmpty ? "(no subject)" : trimmed
    }

    public var displaySnippet: String? {
        if let aiSummary, !aiSummary.isEmpty { return aiSummary }
        return snippet
    }
}

// MARK: - Account

public enum MailEncryption: String, Codable, Sendable, CaseIterable {
    case ssl, starttls, plain

    public var title: String {
        switch self {
        case .ssl: "SSL/TLS"
        case .starttls: "STARTTLS"
        case .plain: "None"
        }
    }
}

public struct ServerEndpoint: Codable, Hashable, Sendable {
    public var host: String
    public var port: Int
    public var encryption: MailEncryption

    public init(host: String = "", port: Int = 993, encryption: MailEncryption = .ssl) {
        self.host = host
        self.port = port
        self.encryption = encryption
    }
}

public struct MailAccount: Codable, Hashable, Sendable, Identifiable {
    public var id: UUID
    public var displayName: String
    public var email: String
    public var username: String
    public var providerId: String
    public var imap: ServerEndpoint
    public var smtp: ServerEndpoint
    public var createdAt: TimeInterval

    public init(
        id: UUID = UUID(),
        displayName: String = "",
        email: String,
        username: String = "",
        providerId: String = "custom",
        imap: ServerEndpoint = ServerEndpoint(),
        smtp: ServerEndpoint = ServerEndpoint(port: 587, encryption: .starttls),
        createdAt: TimeInterval = Date().timeIntervalSince1970 * 1000
    ) {
        self.id = id
        self.displayName = displayName
        self.email = email
        self.username = username
        self.providerId = providerId
        self.imap = imap
        self.smtp = smtp
        self.createdAt = createdAt
    }

    /// fallback used by IMAP/SMTP login when username is blank.
    public var loginUser: String { username.isEmpty ? email : username }
    public var title: String { displayName.isEmpty ? email : displayName }
}

// MARK: - Provider presets

public struct ProviderPreset: Identifiable, Hashable, Sendable {
    public var id: String
    public var displayName: String
    public var imap: ServerEndpoint
    public var smtp: ServerEndpoint
    /// Short hint shown under the host fields (e.g. how to get an app password).
    public var hint: String?

    public static let all: [ProviderPreset] = [
        .init(id: "gmail", displayName: "Gmail",
              imap: .init(host: "imap.gmail.com", port: 993, encryption: .ssl),
              smtp: .init(host: "smtp.gmail.com", port: 465, encryption: .ssl),
              hint: "Enable 2-Step Verification, then create an App Password in your Google Account."),
        .init(id: "icloud", displayName: "iCloud Mail",
              imap: .init(host: "imap.mail.me.com", port: 993, encryption: .ssl),
              smtp: .init(host: "smtp.mail.me.com", port: 587, encryption: .starttls),
              hint: "Generate an app-specific password at appleid.apple.com."),
        .init(id: "outlook", displayName: "Outlook",
              imap: .init(host: "outlook.office365.com", port: 993, encryption: .ssl),
              smtp: .init(host: "smtp-mail.outlook.com", port: 587, encryption: .starttls),
              hint: "IMAP must be enabled in the Outlook settings."),
        .init(id: "yahoo", displayName: "Yahoo Mail",
              imap: .init(host: "imap.mail.yahoo.com", port: 993, encryption: .ssl),
              smtp: .init(host: "smtp.mail.yahoo.com", port: 465, encryption: .ssl),
              hint: nil),
        .init(id: "fastmail", displayName: "Fastmail",
              imap: .init(host: "imap.fastmail.com", port: 993, encryption: .ssl),
              smtp: .init(host: "smtp.fastmail.com", port: 465, encryption: .ssl),
              hint: nil),
        .init(id: "zoho", displayName: "Zoho Mail",
              imap: .init(host: "imap.zoho.com", port: 993, encryption: .ssl),
              smtp: .init(host: "smtp.zoho.com", port: 465, encryption: .ssl),
              hint: nil),
        .init(id: "qq", displayName: "QQ 邮箱",
              imap: .init(host: "imap.qq.com", port: 993, encryption: .ssl),
              smtp: .init(host: "smtp.qq.com", port: 465, encryption: .ssl),
              hint: "在邮箱设置中开启 IMAP/SMTP 服务并获取授权码。"),
        .init(id: "exmail", displayName: "腾讯企业邮",
              imap: .init(host: "imap.exmail.qq.com", port: 993, encryption: .ssl),
              smtp: .init(host: "smtp.exmail.qq.com", port: 465, encryption: .ssl),
              hint: "在管理后台开启 IMAP/SMTP 服务。"),
        .init(id: "163", displayName: "网易 163",
              imap: .init(host: "imap.163.com", port: 993, encryption: .ssl),
              smtp: .init(host: "smtp.163.com", port: 465, encryption: .ssl),
              hint: "在邮箱设置中开启 IMAP/SMTP 服务并获取授权码。"),
        .init(id: "126", displayName: "网易 126",
              imap: .init(host: "imap.126.com", port: 993, encryption: .ssl),
              smtp: .init(host: "smtp.126.com", port: 465, encryption: .ssl),
              hint: "在邮箱设置中开启 IMAP/SMTP 服务并获取授权码。"),
        .init(id: "gmx", displayName: "GMX",
              imap: .init(host: "imap.gmx.net", port: 993, encryption: .ssl),
              smtp: .init(host: "smtp.gmx.net", port: 465, encryption: .ssl),
              hint: nil),
        .init(id: "yandex", displayName: "Yandex Mail",
              imap: .init(host: "imap.yandex.com", port: 993, encryption: .ssl),
              smtp: .init(host: "smtp.yandex.com", port: 465, encryption: .ssl),
              hint: nil),
        .init(id: "custom", displayName: "Other IMAP",
              imap: .init(host: "", port: 993, encryption: .ssl),
              smtp: .init(host: "", port: 465, encryption: .ssl),
              hint: "Enter your provider's IMAP and SMTP servers.")
    ]

    public static func match(email: String) -> ProviderPreset? {
        guard let domain = email.split(separator: "@").last?.lowercased() else { return nil }
        let map: [String: String] = [
            "gmail.com": "gmail", "googlemail.com": "gmail",
            "icloud.com": "icloud", "me.com": "icloud", "mac.com": "icloud",
            "outlook.com": "outlook", "hotmail.com": "outlook", "live.com": "outlook",
            "yahoo.com": "yahoo", "fastmail.com": "fastmail", "zoho.com": "zoho",
            "qq.com": "qq", "exmail.qq.com": "exmail",
            "163.com": "163", "126.com": "126", "gmx.net": "gmx", "yandex.com": "yandex"
        ]
        guard let id = map[domain] else { return nil }
        return all.first { $0.id == id }
    }
}

// MARK: - Preferences

public struct AppPreferences: Codable, Sendable {
    public enum Theme: String, Codable, CaseIterable, Sendable {
        case system, light, dark
        public var title: String { rawValue.capitalized }
    }

    public var pollMinutes: Int
    public var loadRemoteImages: Bool
    public var theme: Theme
    public var accentHex: String?
    public var markReadOnOpen: Bool
    /// Summaries are written in the message's own language by default.
    public var summarizeInMessageLanguage: Bool
    /// Interface language: follow the system, or force one pack.
    public var uiLanguage: UiLanguage

    public init(
        pollMinutes: Int = 5,
        loadRemoteImages: Bool = false,
        theme: Theme = .system,
        accentHex: String? = nil,
        markReadOnOpen: Bool = true,
        summarizeInMessageLanguage: Bool = true,
        uiLanguage: UiLanguage = .system
    ) {
        self.pollMinutes = pollMinutes
        self.loadRemoteImages = loadRemoteImages
        self.theme = theme
        self.accentHex = accentHex
        self.markReadOnOpen = markReadOnOpen
        self.summarizeInMessageLanguage = summarizeInMessageLanguage
        self.uiLanguage = uiLanguage
    }
}
