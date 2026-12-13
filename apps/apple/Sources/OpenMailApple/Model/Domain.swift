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

    public var titleKey: String {
        switch self {
        case .ssl: "accounts.encSsl"
        case .starttls: "accounts.encStarttls"
        case .plain: "accounts.encNone"
        }
    }

    /// The port a fresh configuration should start on for this mode. The
    /// add-account form uses these when the user changes the encryption
    /// popup; an existing custom port is left alone.
    public func defaultPort(incoming: Bool) -> Int {
        switch (self, incoming) {
        case (.ssl, true): 993
        case (.starttls, true), (.plain, true): 143
        case (.ssl, false): 465
        case (.starttls, false): 587
        case (.plain, false): 25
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

public enum ProviderGroup: String, Codable, CaseIterable, Sendable {
    case international, china

    public var titleKey: String {
        switch self {
        case .international: "accounts.groupInternational"
        case .china: "accounts.groupChina"
        }
    }
}

public struct ProviderPreset: Identifiable, Hashable, Sendable {
    public var id: String
    /// Localized name key (e.g. `accounts.providerGmail`).
    public var nameKey: String
    /// Picker group; `nil` for the custom entry at the end.
    public var group: ProviderGroup?
    /// Address domains that identify this provider while the user types.
    public var domains: [String]
    public var imap: ServerEndpoint
    public var smtp: ServerEndpoint
    /// Localized setup hint (where the app password comes from).
    public var helpKey: String?
    public var helpURL: String?

    public init(id: String, nameKey: String, group: ProviderGroup?, domains: [String] = [],
                imap: ServerEndpoint, smtp: ServerEndpoint,
                helpKey: String? = nil, helpURL: String? = nil) {
        self.id = id
        self.nameKey = nameKey
        self.group = group
        self.domains = domains
        self.imap = imap
        self.smtp = smtp
        self.helpKey = helpKey
        self.helpURL = helpURL
    }

    /// Implicit-TLS ports throughout: the IMAP/SMTP clients in this build
    /// connect with TLS from the first byte, so every preset uses 993/465.
    public static let all: [ProviderPreset] = [
        .init(id: "gmail", nameKey: "accounts.providerGmail", group: .international,
              domains: ["gmail.com", "googlemail.com"],
              imap: .init(host: "imap.gmail.com", port: 993, encryption: .ssl),
              smtp: .init(host: "smtp.gmail.com", port: 465, encryption: .ssl),
              helpKey: "accounts.helpGmail",
              helpURL: "https://support.google.com/accounts/answer/185833"),
        .init(id: "icloud", nameKey: "accounts.providerIcloud", group: .international,
              domains: ["icloud.com", "me.com", "mac.com"],
              imap: .init(host: "imap.mail.me.com", port: 993, encryption: .ssl),
              smtp: .init(host: "smtp.mail.me.com", port: 465, encryption: .ssl),
              helpKey: "accounts.helpIcloud",
              helpURL: "https://support.apple.com/en-us/102654"),
        .init(id: "yahoo", nameKey: "accounts.providerYahoo", group: .international,
              domains: ["yahoo.com", "ymail.com", "rocketmail.com"],
              imap: .init(host: "imap.mail.yahoo.com", port: 993, encryption: .ssl),
              smtp: .init(host: "smtp.mail.yahoo.com", port: 465, encryption: .ssl),
              helpKey: "accounts.helpYahoo",
              helpURL: "https://help.yahoo.com/kb/generate-third-party-passwords-sln15241.html"),
        .init(id: "fastmail", nameKey: "accounts.providerFastmail", group: .international,
              domains: ["fastmail.com", "fastmail.fm"],
              imap: .init(host: "imap.fastmail.com", port: 993, encryption: .ssl),
              smtp: .init(host: "smtp.fastmail.com", port: 465, encryption: .ssl),
              helpKey: "accounts.helpFastmail",
              helpURL: "https://www.fastmail.help/hc/en-us/articles/1500000278342"),
        .init(id: "zoho", nameKey: "accounts.providerZoho", group: .international,
              domains: ["zoho.com", "zohomail.com", "zoho.eu"],
              imap: .init(host: "imap.zoho.com", port: 993, encryption: .ssl),
              smtp: .init(host: "smtp.zoho.com", port: 465, encryption: .ssl),
              helpKey: "accounts.helpZoho",
              helpURL: "https://www.zoho.com/mail/help/imap-access.html"),
        .init(id: "gmx", nameKey: "accounts.providerGmx", group: .international,
              domains: ["gmx.net", "gmx.de", "gmx.at", "gmx.ch", "gmx.us"],
              imap: .init(host: "imap.gmx.net", port: 993, encryption: .ssl),
              smtp: .init(host: "smtp.gmx.net", port: 465, encryption: .ssl)),
        .init(id: "yandex", nameKey: "accounts.providerYandex", group: .international,
              domains: ["yandex.com", "yandex.ru", "ya.ru"],
              imap: .init(host: "imap.yandex.com", port: 993, encryption: .ssl),
              smtp: .init(host: "smtp.yandex.com", port: 465, encryption: .ssl),
              helpKey: "accounts.helpYandex",
              helpURL: "https://yandex.com/support/mail/mail-clients.html"),

        .init(id: "qq", nameKey: "accounts.providerQq", group: .china,
              domains: ["qq.com", "vip.qq.com", "foxmail.com"],
              imap: .init(host: "imap.qq.com", port: 993, encryption: .ssl),
              smtp: .init(host: "smtp.qq.com", port: 465, encryption: .ssl),
              helpKey: "accounts.helpQq",
              helpURL: "https://service.mail.qq.com/detail/0/75"),
        .init(id: "exmail", nameKey: "accounts.providerExmail", group: .china,
              domains: [],
              imap: .init(host: "imap.exmail.qq.com", port: 993, encryption: .ssl),
              smtp: .init(host: "smtp.exmail.qq.com", port: 465, encryption: .ssl),
              helpKey: "accounts.helpExmail",
              helpURL: "https://service.exmail.qq.com/"),
        .init(id: "netease163", nameKey: "accounts.providerNetease163", group: .china,
              domains: ["163.com"],
              imap: .init(host: "imap.163.com", port: 993, encryption: .ssl),
              smtp: .init(host: "smtp.163.com", port: 465, encryption: .ssl),
              helpKey: "accounts.helpNetease",
              helpURL: "https://help.mail.163.com/faq.do"),
        .init(id: "netease126", nameKey: "accounts.providerNetease126", group: .china,
              domains: ["126.com"],
              imap: .init(host: "imap.126.com", port: 993, encryption: .ssl),
              smtp: .init(host: "smtp.126.com", port: 465, encryption: .ssl),
              helpKey: "accounts.helpNetease",
              helpURL: "https://help.mail.163.com/faq.do"),
        .init(id: "yeah", nameKey: "accounts.providerYeah", group: .china,
              domains: ["yeah.net"],
              imap: .init(host: "imap.yeah.net", port: 993, encryption: .ssl),
              smtp: .init(host: "smtp.yeah.net", port: 465, encryption: .ssl),
              helpKey: "accounts.helpNetease",
              helpURL: "https://help.mail.163.com/faq.do"),
        .init(id: "aliyun", nameKey: "accounts.providerAliyun", group: .china,
              domains: ["aliyun.com"],
              imap: .init(host: "imap.aliyun.com", port: 993, encryption: .ssl),
              smtp: .init(host: "smtp.aliyun.com", port: 465, encryption: .ssl),
              helpKey: "accounts.helpAliyun",
              helpURL: "https://help.aliyun.com/zh/mail/"),
        .init(id: "aliyun-ent", nameKey: "accounts.providerAliyunEnt", group: .china,
              domains: [],
              imap: .init(host: "imap.qiye.aliyun.com", port: 993, encryption: .ssl),
              smtp: .init(host: "smtp.qiye.aliyun.com", port: 465, encryption: .ssl),
              helpKey: "accounts.helpAliyunEnt",
              helpURL: "https://help.aliyun.com/zh/mail/"),
        .init(id: "sina", nameKey: "accounts.providerSina", group: .china,
              domains: ["sina.com", "sina.cn", "vip.sina.com"],
              imap: .init(host: "imap.sina.com", port: 993, encryption: .ssl),
              smtp: .init(host: "smtp.sina.com", port: 465, encryption: .ssl),
              helpKey: "accounts.helpSina",
              helpURL: "https://mail.sina.com.cn/"),
        .init(id: "mail139", nameKey: "accounts.provider139", group: .china,
              domains: ["139.com"],
              imap: .init(host: "imap.139.com", port: 993, encryption: .ssl),
              smtp: .init(host: "smtp.139.com", port: 465, encryption: .ssl),
              helpKey: "accounts.help139",
              helpURL: "https://mail.139.com/"),
        .init(id: "mail189", nameKey: "accounts.provider189", group: .china,
              domains: ["189.cn"],
              imap: .init(host: "imap.189.cn", port: 993, encryption: .ssl),
              smtp: .init(host: "smtp.189.cn", port: 465, encryption: .ssl),
              helpKey: "accounts.help189",
              helpURL: "https://mail.189.cn/"),
        .init(id: "sohu", nameKey: "accounts.providerSohu", group: .china,
              domains: ["sohu.com"],
              imap: .init(host: "imap.sohu.com", port: 993, encryption: .ssl),
              smtp: .init(host: "smtp.sohu.com", port: 465, encryption: .ssl),
              helpKey: "accounts.helpSohu",
              helpURL: "https://mail.sohu.com/"),

        .init(id: "custom", nameKey: "accounts.providerCustom", group: nil,
              imap: .init(host: "", port: 993, encryption: .ssl),
              smtp: .init(host: "", port: 465, encryption: .ssl)),
    ]

    public static let custom = all.first { $0.id == "custom" }!

    public static func presets(in group: ProviderGroup) -> [ProviderPreset] {
        all.filter { $0.group == group }
    }

    /// Matches the address domain against the preset table. Business domains
    /// (Exmail, Alibaba Enterprise) cannot be guessed and only match when the
    /// user picks them by hand.
    public static func match(email: String) -> ProviderPreset? {
        guard let domain = email.split(separator: "@").last?.lowercased().trimmingCharacters(in: .whitespaces),
              !domain.isEmpty else { return nil }
        return all.first { $0.domains.contains(String(domain)) }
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
