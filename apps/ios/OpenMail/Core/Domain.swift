import Foundation

public enum MailEncryption: String, Codable, CaseIterable, Sendable {
    case ssl
    case starttls
    case plain
    case none

    public init(from decoder: Decoder) throws {
        let value = try decoder.singleValueContainer().decode(String.self).lowercased()
        switch value {
        case "ssl", "tls": self = .ssl
        case "starttls": self = .starttls
        case "none", "plain", "": self = .none
        default: self = .none
        }
    }

    public var title: String {
        switch self {
        case .ssl: return "SSL/TLS"
        case .starttls: return "STARTTLS"
        case .plain, .none: return "None"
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

public struct ProviderGroup: Codable, Hashable, Sendable, Identifiable {
    public let id: String
    public let labelKey: String
}

public struct MailProvider: Codable, Hashable, Sendable, Identifiable {
    public let id: String
    public let labelKey: String
    public let group: String?
    public let domains: [String]
    public let imap: ServerEndpoint?
    public let smtp: ServerEndpoint?
    public let helpKey: String?
    public let helpUrl: String?
    public let authHintKey: String?
}

public struct MailAccount: Codable, Hashable, Sendable, Identifiable {
    public var id: String
    public var displayName: String
    public var email: String
    public var username: String
    public var providerId: String
    public var imap: ServerEndpoint
    public var smtp: ServerEndpoint
    public var createdAt: Int64

    public init(
        id: String = UUID().uuidString.lowercased(),
        displayName: String = "",
        email: String,
        username: String = "",
        providerId: String = "custom",
        imap: ServerEndpoint,
        smtp: ServerEndpoint,
        createdAt: Int64 = Int64(Date().timeIntervalSince1970 * 1000)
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

    public var title: String { displayName.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? email : displayName }
    public var loginUser: String { username.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? email : username }
}

public struct AccountDraft: Sendable {
    public var displayName: String
    public var email: String
    public var username: String
    public var providerId: String
    public var imap: ServerEndpoint
    public var smtp: ServerEndpoint
    public var password: String

    public init(
        displayName: String = "",
        email: String = "",
        username: String = "",
        providerId: String = "custom",
        imap: ServerEndpoint = ServerEndpoint(),
        smtp: ServerEndpoint = ServerEndpoint(port: 465, encryption: .ssl),
        password: String = ""
    ) {
        self.displayName = displayName
        self.email = email
        self.username = username
        self.providerId = providerId
        self.imap = imap
        self.smtp = smtp
        self.password = password
    }

    public var account: MailAccount {
        MailAccount(
            displayName: displayName,
            email: email.trimmingCharacters(in: .whitespacesAndNewlines).lowercased(),
            username: username,
            providerId: providerId,
            imap: imap,
            smtp: smtp
        )
    }
}

public struct EmailAddress: Codable, Hashable, Sendable, Identifiable {
    public var name: String?
    public var address: String
    public var id: String { "\(name ?? "")<\(address.lowercased())>" }

    public init(name: String? = nil, address: String) {
        self.name = name
        self.address = address
    }

    public var displayName: String {
        guard let name, !name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return address }
        return name
    }
}

public enum MessageFolder: String, Codable, CaseIterable, Sendable {
    case inbox, sent, drafts
}

public enum MailView: String, Codable, CaseIterable, Sendable, Identifiable {
    case inbox, unread, flagged, drafts, sent
    public var id: String { rawValue }
}

public enum AiPriority: String, Codable, Sendable {
    case high, normal, low
}

public struct MailMessage: Codable, Hashable, Sendable, Identifiable {
    public var accountId: String
    public var folder: MessageFolder
    public var uidValidity: Int64
    public var uid: Int64
    public var messageId: String?
    public var subject: String?
    public var from: EmailAddress?
    public var to: [EmailAddress]
    public var cc: [EmailAddress]
    public var dateMs: Int64
    public var seen: Bool
    public var flagged: Bool
    public var snippet: String?
    public var bodyText: String?
    public var bodyHtml: String?
    public var hasAttachments: Bool
    public var categoryId: String?
    public var aiSummary: String?
    public var aiPriority: AiPriority?
    public var aiNeedsReply: Bool
    public var completedAt: Int64?
    public var archivedAt: Int64?
    public var verificationCode: String?
    public var verificationPlatform: String?
    public var verificationExpiresAt: Int64?

    public var id: String { "\(accountId):\(folder.rawValue):\(uidValidity):\(uid)" }

    public init(
        accountId: String,
        folder: MessageFolder = .inbox,
        uidValidity: Int64 = 0,
        uid: Int64,
        messageId: String? = nil,
        subject: String? = nil,
        from: EmailAddress? = nil,
        to: [EmailAddress] = [],
        cc: [EmailAddress] = [],
        dateMs: Int64 = Int64(Date().timeIntervalSince1970 * 1000),
        seen: Bool = false,
        flagged: Bool = false,
        snippet: String? = nil,
        bodyText: String? = nil,
        bodyHtml: String? = nil,
        hasAttachments: Bool = false,
        categoryId: String? = nil,
        aiSummary: String? = nil,
        aiPriority: AiPriority? = nil,
        aiNeedsReply: Bool = false,
        completedAt: Int64? = nil,
        archivedAt: Int64? = nil,
        verificationCode: String? = nil,
        verificationPlatform: String? = nil,
        verificationExpiresAt: Int64? = nil
    ) {
        self.accountId = accountId
        self.folder = folder
        self.uidValidity = uidValidity
        self.uid = uid
        self.messageId = messageId
        self.subject = subject
        self.from = from
        self.to = to
        self.cc = cc
        self.dateMs = dateMs
        self.seen = seen
        self.flagged = flagged
        self.snippet = snippet
        self.bodyText = bodyText
        self.bodyHtml = bodyHtml
        self.hasAttachments = hasAttachments
        self.categoryId = categoryId
        self.aiSummary = aiSummary
        self.aiPriority = aiPriority
        self.aiNeedsReply = aiNeedsReply
        self.completedAt = completedAt
        self.archivedAt = archivedAt
        self.verificationCode = verificationCode
        self.verificationPlatform = verificationPlatform
        self.verificationExpiresAt = verificationExpiresAt
    }

    public var displaySubject: String {
        let value = subject?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        return value.isEmpty ? "(no subject)" : value
    }

    public var displaySnippet: String { aiSummary?.isEmpty == false ? aiSummary! : (snippet ?? "") }
    public var isVerification: Bool { verificationCode != nil || verificationPlatform != nil }
}

public struct MailCategory: Codable, Hashable, Sendable, Identifiable {
    public var id: String
    public var name: String
    public var instructions: String
    public var action: String
    public var icon: String
    public var countMode: String
    public var position: Int
    public var updatedAt: Int64

    public init(id: String = UUID().uuidString.lowercased(), name: String, instructions: String = "", action: String = "none", icon: String = "Tag", countMode: String = "unread", position: Int = 0, updatedAt: Int64 = Int64(Date().timeIntervalSince1970 * 1000)) {
        self.id = id
        self.name = name
        self.instructions = instructions
        self.action = action
        self.icon = icon
        self.countMode = countMode
        self.position = position
        self.updatedAt = updatedAt
    }
}

public struct BoardClause: Codable, Hashable, Sendable {
    public var field: String
    public var terms: [String]
    public init(field: String, terms: [String]) { self.field = field; self.terms = terms }
}

public struct BoardRule: Codable, Hashable, Sendable {
    public var scope: String
    public var include: [BoardClause]
    public var exclude: [BoardClause]
    public var grouping: String
    public var sort: String

    public init(scope: String = "matching", include: [BoardClause] = [], exclude: [BoardClause] = [], grouping: String = "none", sort: String = "newest") {
        self.scope = scope
        self.include = include
        self.exclude = exclude
        self.grouping = grouping
        self.sort = sort
    }
}

public struct BoardDefinition: Codable, Hashable, Sendable, Identifiable {
    public var id: String
    public var title: String
    public var icon: String
    public var description: String
    public var rule: BoardRule?
    public var enabled: Bool
    public var position: Int
    public var builtIn: Bool
    public var revision: Int

    public init(id: String, title: String, icon: String = "Tag", description: String = "", rule: BoardRule? = nil, enabled: Bool = true, position: Int = 0, builtIn: Bool = false, revision: Int = 1) {
        self.id = id
        self.title = title
        self.icon = icon
        self.description = description
        self.rule = rule
        self.enabled = enabled
        self.position = position
        self.builtIn = builtIn
        self.revision = revision
    }
}

public struct BoardItem: Hashable, Sendable, Identifiable {
    public let boardId: String
    public let message: MailMessage
    public var id: String { "\(boardId):\(message.id)" }
}

public struct BoardView: Sendable {
    public let definition: BoardDefinition
    public let items: [BoardItem]
    public let total: Int
    public let newCount: Int
}

public struct EmailDraft: Codable, Hashable, Sendable, Identifiable {
    public var id: String
    public var accountId: String
    public var to: [EmailAddress]
    public var cc: [EmailAddress]
    public var subject: String
    public var bodyText: String
    public var bodyHtml: String?
    public var inReplyToMessageId: String?
    public var revision: Int64
    public var updatedAt: Int64
    public var status: String
    public var submitId: String?

    public init(id: String = UUID().uuidString.lowercased(), accountId: String, to: [EmailAddress] = [], cc: [EmailAddress] = [], subject: String = "", bodyText: String = "", bodyHtml: String? = nil, inReplyToMessageId: String? = nil, revision: Int64 = 1, updatedAt: Int64 = Int64(Date().timeIntervalSince1970 * 1000), status: String = "draft", submitId: String? = nil) {
        self.id = id
        self.accountId = accountId
        self.to = to
        self.cc = cc
        self.subject = subject
        self.bodyText = bodyText
        self.bodyHtml = bodyHtml
        self.inReplyToMessageId = inReplyToMessageId
        self.revision = revision
        self.updatedAt = updatedAt
        self.status = status
        self.submitId = submitId
    }
}

public enum SendOutcome: String, Codable, Sendable {
    case sent, rejected, unknown
}

public enum MailSyncFailure: String, Codable, Sendable {
    case permission, offline, timeout, connection, credentials, server, unknown
}

public struct MailFolderSyncStatus: Codable, Hashable, Sendable {
    public var phase: String
    public var round: Int
    public var received: Int
    public var manual: Bool
    public var retrying: Bool
    public var lastSuccessfulAt: Int64?
    public var finishedAt: Int64?
    public var failure: MailSyncFailure?

    public init(phase: String = "idle", round: Int = 0, received: Int = 0, manual: Bool = false, retrying: Bool = false, lastSuccessfulAt: Int64? = nil, finishedAt: Int64? = nil, failure: MailSyncFailure? = nil) {
        self.phase = phase
        self.round = round
        self.received = received
        self.manual = manual
        self.retrying = retrying
        self.lastSuccessfulAt = lastSuccessfulAt
        self.finishedAt = finishedAt
        self.failure = failure
    }
}

public struct MailAccountSyncStatus: Codable, Hashable, Sendable, Identifiable {
    public var accountId: String
    public var email: String
    public var label: String?
    public var folders: [String: MailFolderSyncStatus]
    public var id: String { accountId }

    public init(accountId: String, email: String, label: String? = nil, folders: [String: MailFolderSyncStatus] = [:]) {
        self.accountId = accountId
        self.email = email
        self.label = label
        self.folders = folders
    }
}

public struct MailSyncSnapshot: Codable, Hashable, Sendable {
    public var revision: Int
    public var accounts: [MailAccountSyncStatus]
    public init(revision: Int = 0, accounts: [MailAccountSyncStatus] = []) {
        self.revision = revision
        self.accounts = accounts
    }
}

public struct MailFetchRequest: Codable, Hashable, Sendable {
    public var accountIds: [String]?
    public var retry: Bool
    public init(accountIds: [String]? = nil, retry: Bool = false) {
        self.accountIds = accountIds
        self.retry = retry
    }
}

public struct FetchSummary: Codable, Hashable, Sendable {
    public var added: Int
    public var failed: Int
    public init(added: Int = 0, failed: Int = 0) { self.added = added; self.failed = failed }
}

public enum AiApiProtocol: String, Codable, CaseIterable, Sendable {
    case openaiCompatible = "openai-compatible"
    case anthropic
    case google
    public var title: String {
        switch self {
        case .openaiCompatible: return "OpenAI-compatible"
        case .anthropic: return "Anthropic"
        case .google: return "Google Gemini"
        }
    }
}

public struct AiConfig: Codable, Hashable, Sendable {
    public var enabled: Bool
    public var apiProtocol: AiApiProtocol
    public var baseUrl: String
    public var model: String
    public var authMode: String
    public var extraHeaders: String

    public init(enabled: Bool = false, apiProtocol: AiApiProtocol = .openaiCompatible, baseUrl: String = "https://api.openai.com/v1", model: String = "", authMode: String = "bearer", extraHeaders: String = "") {
        self.enabled = enabled
        self.apiProtocol = apiProtocol
        self.baseUrl = baseUrl
        self.model = model
        self.authMode = authMode
        self.extraHeaders = extraHeaders
    }
}

public struct WebDavConfig: Codable, Hashable, Sendable {
    public var enabled: Bool
    public var url: String
    public var username: String
    public var directory: String
    public var allowSelfSigned: Bool
    public var deviceId: String
    public var lastSyncAt: Int64?

    public init(enabled: Bool = false, url: String = "", username: String = "", directory: String = "OpenMail", allowSelfSigned: Bool = false, deviceId: String = UUID().uuidString.lowercased(), lastSyncAt: Int64? = nil) {
        self.enabled = enabled
        self.url = url
        self.username = username
        self.directory = directory
        self.allowSelfSigned = allowSelfSigned
        self.deviceId = deviceId
        self.lastSyncAt = lastSyncAt
    }
}

public struct MailBody: Codable, Hashable, Sendable {
    public var text: String?
    public var html: String?
    public var attachments: [String]
    public init(text: String? = nil, html: String? = nil, attachments: [String] = []) {
        self.text = text
        self.html = html
        self.attachments = attachments
    }
}

public struct ParsedMessage: Sendable {
    public var messageId: String?
    public var subject: String?
    public var from: EmailAddress?
    public var to: [EmailAddress]
    public var cc: [EmailAddress]
    public var dateMs: Int64
    public var text: String?
    public var html: String?
    public var hasAttachments: Bool
}

public enum OpenMailError: Error, LocalizedError, Equatable, Sendable {
    case invalidInput(String)
    case notConfigured
    case connection(String)
    case authentication(String)
    case protocolError(String)
    case storage(String)
    case keychain(String)
    case syncPassphrase
    case syncFormat
    case permission(String)
    case sendUnconfirmed

    public var errorDescription: String? {
        switch self {
        case .invalidInput(let message): return message
        case .notConfigured: return "Not configured"
        case .connection(let message): return "Connection error: \(message)"
        case .authentication(let message): return "Sign-in failed: \(message)"
        case .protocolError(let message): return "Mail server protocol error: \(message)"
        case .storage(let message): return "Local storage error: \(message)"
        case .keychain(let message): return "Secure storage error: \(message)"
        case .syncPassphrase: return "Wrong sync passphrase"
        case .syncFormat: return "Unsupported or corrupt sync snapshot"
        case .permission(let message): return message
        case .sendUnconfirmed: return "The server may have accepted this message; check Sent before retrying"
        }
    }
}
