package com.rodgervvv.openmail.domain

import com.rodgervvv.openmail.generated.MobileContracts
import org.json.JSONObject
import java.util.UUID
import org.json.JSONArray

enum class MailEncryption(val wire: String) {
    SSL("ssl"),
    STARTTLS("starttls"),
    NONE("none");

    companion object {
        fun parse(value: String?): MailEncryption = when (value?.lowercase()) {
            "ssl", "tls" -> SSL
            "starttls" -> STARTTLS
            else -> NONE
        }
    }
    val title: String get() = when (this) {
        SSL -> "SSL/TLS"
        STARTTLS -> "STARTTLS"
        NONE -> "None"
    }
}

data class ServerEndpoint(
    val host: String = "",
    val port: Int = 993,
    val encryption: MailEncryption = MailEncryption.SSL,
)

data class ProviderGroup(val id: String, val labelKey: String)

data class MailProvider(
    val id: String,
    val labelKey: String,
    val group: String?,
    val domains: List<String>,
    val imap: ServerEndpoint?,
    val smtp: ServerEndpoint?,
    val helpKey: String?,
    val helpUrl: String?,
    val authHintKey: String?,
)

data class MailAccount(
    val id: String = UUID.randomUUID().toString().lowercase(),
    val displayName: String = "",
    val email: String,
    val username: String = "",
    val providerId: String = "custom",
    val imap: ServerEndpoint,
    val smtp: ServerEndpoint,
    val createdAt: Long = System.currentTimeMillis(),
) {
    val title: String get() = displayName.trim().ifEmpty { email }
    val loginUser: String get() = username.trim().ifEmpty { email }
}

data class AccountDraft(
    val displayName: String = "",
    val email: String = "",
    val username: String = "",
    val providerId: String = "custom",
    val imap: ServerEndpoint = ServerEndpoint(),
    val smtp: ServerEndpoint = ServerEndpoint(port = 465),
    val password: String = "",
) {
    val account: MailAccount
        get() = MailAccount(
            displayName = displayName.trim(),
            email = email.trim().lowercase(),
            username = username.trim(),
            providerId = providerId,
            imap = imap,
            smtp = smtp,
        )
}

data class EmailAddress(val name: String? = null, val address: String) {
    val displayName: String get() = name?.trim()?.ifEmpty { address } ?: address
    val formatted: String get() = if (name.isNullOrBlank()) address else "$name <$address>"
}

enum class MessageFolder(val wire: String, val candidates: List<String>) {
    INBOX("inbox", listOf("INBOX")),
    SENT("sent", listOf("Sent", "Sent Messages", "已发送", "Sent Items")),
    DRAFTS("drafts", listOf("Drafts", "草稿箱", "Draft")),
    ARCHIVE("archive", listOf("Archive", "All Mail", "Archives", "归档"));

    companion object {
        fun parse(value: String?): MessageFolder? = entries.firstOrNull { it.wire == value }
    }
}

enum class MailView(val wire: String) {
    INBOX("inbox"), UNREAD("unread"), FLAGGED("flagged"), DRAFTS("drafts"), SENT("sent"), COMPLETED("completed"), ARCHIVED("archived");

    val label: String
        get() = when (this) {
            INBOX -> "Inbox"
            UNREAD -> "Unread"
            FLAGGED -> "Flagged"
            DRAFTS -> "Drafts"
            SENT -> "Sent"
            COMPLETED -> "Completed"
            ARCHIVED -> "Archived"
        }
}

enum class AiPriority {
    HIGH, NORMAL, LOW;
    companion object {
        fun parse(value: String?): AiPriority? = value?.lowercase()?.let { wire ->
            entries.firstOrNull { it.name.lowercase() == wire }
        }
    }
    val wire: String get() = name.lowercase()
    val title: String get() = name.lowercase().replaceFirstChar(Char::uppercase)
}

data class MailMessage(
    val accountId: String,
    val folder: MessageFolder = MessageFolder.INBOX,
    val uidValidity: Long = 0,
    val uid: Long,
    val messageId: String? = null,
    val subject: String? = null,
    val from: EmailAddress? = null,
    val to: List<EmailAddress> = emptyList(),
    val cc: List<EmailAddress> = emptyList(),
    val dateMs: Long = System.currentTimeMillis(),
    val seen: Boolean = false,
    val flagged: Boolean = false,
    val snippet: String? = null,
    val bodyText: String? = null,
    val bodyHtml: String? = null,
    val hasAttachments: Boolean = false,
    val categoryId: String? = null,
    val aiSummary: String? = null,
    val aiPriority: AiPriority? = null,
    val aiNeedsReply: Boolean = false,
    val completedAt: Long? = null,
    val archivedAt: Long? = null,
    val verificationCode: String? = null,
    val verificationPlatform: String? = null,
    val verificationExpiresAt: Long? = null,
) {
    val id: String get() = "$accountId:${folder.wire}:$uidValidity:$uid"
    val displaySubject: String get() = subject?.trim()?.ifEmpty { "(no subject)" } ?: "(no subject)"
    val displaySnippet: String get() = aiSummary?.ifEmpty { snippet.orEmpty() } ?: snippet.orEmpty()
    val isVerification: Boolean get() = verificationCode != null || verificationPlatform != null
}

data class MailCategory(
    val id: String = UUID.randomUUID().toString().lowercase(),
    val name: String,
    val instructions: String = "",
    val action: String = "none",
    val icon: String = "Tag",
    val countMode: String = "unread",
    val position: Int = 0,
    val updatedAt: Long = System.currentTimeMillis(),
    val actionParameter: String? = null,
)

data class BoardClause(val field: String, val terms: List<String>)

data class BoardRule(
    val scope: String = "matching",
    val include: List<BoardClause> = emptyList(),
    val exclude: List<BoardClause> = emptyList(),
    val grouping: String = "none",
    val sort: String = "newest",
)

data class BoardDefinition(
    val id: String,
    val title: String,
    val icon: String = "Tag",
    val description: String = "",
    val rule: BoardRule? = null,
    val enabled: Boolean = true,
    val position: Int = 0,
    val builtIn: Boolean = false,
    val revision: Int = 1,
) {
    fun toJson(): JSONObject = JSONObject().apply {
        put("id", id)
        put("title", title)
        put("icon", icon)
        put("description", description)
        put("enabled", enabled)
        put("position", position)
        put("builtIn", builtIn)
        put("revision", revision)
        rule?.let { rule ->
            put("rule", JSONObject().apply {
                put("scope", rule.scope)
                put("include", JSONArray().apply {
                    rule.include.forEach { clause -> put(clauseJson(clause)) }
                })
                put("exclude", JSONArray().apply {
                    rule.exclude.forEach { clause -> put(clauseJson(clause)) }
                })
                put("grouping", rule.grouping)
                put("sort", rule.sort)
            })
        }
    }

    companion object {
        private fun clauseJson(clause: BoardClause) = JSONObject().apply {
            put("field", clause.field)
            put("terms", JSONArray(clause.terms))
        }

        fun fromJson(value: JSONObject): BoardDefinition {
            val ruleJson = value.optJSONObject("rule")?.takeUnless { value.isNull("rule") }
            return BoardDefinition(
                id = value.getString("id"),
                title = value.getString("title"),
                icon = value.optString("icon", "Tag"),
                description = value.optString("description", ""),
                rule = ruleJson?.let { rule ->
                    fun clauses(name: String): List<BoardClause> {
                        val array = rule.optJSONArray(name) ?: return emptyList()
                        return (0 until array.length()).map { index ->
                            val item = array.getJSONObject(index)
                            BoardClause(item.getString("field"), item.getJSONArray("terms").let { terms ->
                                (0 until terms.length()).map(terms::getString)
                            })
                        }
                    }
                    BoardRule(
                        scope = rule.optString("scope", "matching"),
                        include = clauses("include"),
                        exclude = clauses("exclude"),
                        grouping = rule.optString("grouping", "none"),
                        sort = rule.optString("sort", "newest"),
                    )
                },
                enabled = value.optBoolean("enabled", true),
                position = value.optInt("position", 0),
                builtIn = value.optBoolean("builtIn", false),
                revision = value.optInt("revision", 1),
            )
        }
    }
}

data class BoardItem(val boardId: String, val message: MailMessage) {
    val id: String get() = "$boardId:${message.id}"
}

data class BoardView(
    val definition: BoardDefinition,
    val items: List<BoardItem>,
    val total: Int,
    val newCount: Int,
)

data class EmailDraft(
    val id: String = UUID.randomUUID().toString().lowercase(),
    val accountId: String,
    val to: List<EmailAddress> = emptyList(),
    val cc: List<EmailAddress> = emptyList(),
    val subject: String = "",
    val bodyText: String = "",
    val bodyHtml: String? = null,
    val inReplyToMessageId: String? = null,
    val revision: Long = 1,
    val updatedAt: Long = System.currentTimeMillis(),
    val status: String = "draft",
    val submitId: String? = null,
    val toInput: String? = null,
    val ccInput: String? = null,
)

enum class SendOutcome { SENT, REJECTED, UNKNOWN }

enum class MailSyncFailure { PERMISSION, OFFLINE, TIMEOUT, CONNECTION, CREDENTIALS, SERVER, UNKNOWN }

data class MailFolderSyncStatus(
    val phase: String = "idle",
    val round: Int = 0,
    val received: Int = 0,
    val manual: Boolean = false,
    val retrying: Boolean = false,
    val lastSuccessfulAt: Long? = null,
    val finishedAt: Long? = null,
    val failure: MailSyncFailure? = null,
)

data class MailAccountSyncStatus(
    val accountId: String,
    val email: String,
    val label: String? = null,
    val folders: Map<String, MailFolderSyncStatus> = emptyMap(),
)

data class MailSyncSnapshot(
    val revision: Int = 0,
    val accounts: List<MailAccountSyncStatus> = emptyList(),
)

data class MailFetchRequest(
    val accountIds: List<String>? = null,
    val retry: Boolean = false,
    val manual: Boolean = true,
    val olderFolder: MessageFolder? = null,
)
data class FetchSummary(val added: Int = 0, val failed: Int = 0)

data class FolderCache(val uidValidity: Long, val uids: Set<Long>)
data class RemoteFlags(val seen: Boolean, val flagged: Boolean)
data class FetchedFolder(
    val uidValidity: Long?,
    val messages: List<MailMessage> = emptyList(),
    val flags: Map<Long, RemoteFlags> = emptyMap(),
) {
    val available: Boolean get() = uidValidity != null
}

enum class AiApiProtocol(val wire: String, val title: String) {
    OPENAI_COMPATIBLE("openai-compatible", "OpenAI-compatible"),
    ANTHROPIC("anthropic", "Anthropic"),
    GOOGLE("google", "Google Gemini");

    companion object {
        fun parse(value: String?): AiApiProtocol = entries.firstOrNull { it.wire == value } ?: OPENAI_COMPATIBLE
    }
}

data class AiConfig(
    val enabled: Boolean = false,
    val apiProtocol: AiApiProtocol = AiApiProtocol.OPENAI_COMPATIBLE,
    val baseUrl: String = "https://api.openai.com/v1",
    val model: String = "",
    val authMode: String = "bearer",
    val extraHeaders: String = "",
    val listenOnly: Boolean = false,
)

data class WebDavConfig(
    val enabled: Boolean = false,
    val url: String = "",
    val username: String = "",
    val directory: String = "OpenMail",
    val allowSelfSigned: Boolean = false,
    val deviceId: String = UUID.randomUUID().toString().lowercase(),
    val lastSyncAt: Long? = null,
)

data class MailBody(val text: String? = null, val html: String? = null, val attachments: List<String> = emptyList())

data class ParsedMessage(
    val messageId: String? = null,
    val subject: String? = null,
    val from: EmailAddress? = null,
    val to: List<EmailAddress> = emptyList(),
    val cc: List<EmailAddress> = emptyList(),
    val dateMs: Long = 0,
    val text: String? = null,
    val html: String? = null,
    val hasAttachments: Boolean = false,
)

class OpenMailException(
    val kind: Kind,
    message: String,
    cause: Throwable? = null,
) : Exception(message, cause) {
    enum class Kind {
        INVALID_INPUT, NOT_CONFIGURED, CONNECTION, AUTHENTICATION,
        PROTOCOL, STORAGE, KEYCHAIN, SYNC_PASSPHRASE, SYNC_FORMAT,
        PERMISSION, SEND_UNCONFIRMED, STALE_MESSAGE,
    }
}

data class ProviderCatalog(val groups: List<ProviderGroup>, val presets: List<MailProvider>) {
    fun preset(id: String): MailProvider? = presets.firstOrNull { it.id == id }
    fun detect(email: String): MailProvider? {
        val domain = email.substringAfterLast('@', "").lowercase()
        if (domain.isEmpty()) return null
        return presets.firstOrNull { domain in it.domains }
    }
}

class MessageCatalog(private val english: Map<String, String>, private val chinese: Map<String, String>) {
    fun text(key: String, chineseLanguage: Boolean, fallback: String): String =
        (if (chineseLanguage) chinese[key] else english[key]) ?: fallback
}

enum class AppLanguage(val wire: String) {
    ENGLISH("en"), CHINESE("zh-CN");

    companion object {
        fun parse(value: String?): AppLanguage? = entries.firstOrNull { it.wire == value }
    }
}

enum class ThemeChoice(val wire: String) {
    SYSTEM("system"), LIGHT("light"), DARK("dark");

    companion object {
        fun parse(value: String?): ThemeChoice = entries.firstOrNull { it.wire == value } ?: SYSTEM
    }
}

class Contracts private constructor(
    val providers: ProviderCatalog,
    val messages: MessageCatalog,
    val syncVectors: JSONObject,
) {
    companion object {
        val shared: Contracts by lazy { load() }

        private fun decode(value: String) = java.util.Base64.getDecoder().decode(value)

        private fun load(): Contracts {
            val providerJson = JSONObject(decode(MobileContracts.providersJSONBase64).toString(Charsets.UTF_8))
            val groups = providerJson.getJSONArray("groups")
            val presets = providerJson.getJSONArray("presets")
            val groupList = (0 until groups.length()).map { index ->
                val item = groups.getJSONObject(index)
                ProviderGroup(item.getString("id"), item.getString("labelKey"))
            }
            val presetList = (0 until presets.length()).map { index ->
                val item = presets.getJSONObject(index)
                MailProvider(
                    id = item.getString("id"),
                    labelKey = item.getString("labelKey"),
                    group = item.optString("group").takeIf { item.has("group") && !item.isNull("group") && it.isNotEmpty() },
                    domains = item.getJSONArray("domains").let { values ->
                        (0 until values.length()).map(values::getString)
                    },
                    imap = item.optJSONObject("imap")?.let(::serverEndpoint),
                    smtp = item.optJSONObject("smtp")?.let(::serverEndpoint),
                    helpKey = item.opt("helpKey")?.takeUnless { it == JSONObject.NULL }?.toString(),
                    helpUrl = item.opt("helpUrl")?.takeUnless { it == JSONObject.NULL }?.toString(),
                    authHintKey = item.opt("authHintKey")?.takeUnless { it == JSONObject.NULL }?.toString(),
                )
            }
            val messages = JSONObject(decode(MobileContracts.messagesJSONBase64).toString(Charsets.UTF_8))
            val english = mutableMapOf<String, String>()
            val chinese = mutableMapOf<String, String>()
            messages.keys().forEach { key ->
                when (val item = messages.get(key)) {
                    is String -> { english[key] = item; chinese[key] = item }
                    is JSONObject -> {
                        english[key] = stringMessage(item.opt("en"), key)
                        chinese[key] = stringMessage(item.opt("zh-CN"), english[key] ?: key)
                    }
                }
            }
            return Contracts(
                ProviderCatalog(groupList, presetList),
                MessageCatalog(english, chinese),
                JSONObject(decode(MobileContracts.syncVectorsJSONBase64).toString(Charsets.UTF_8)),
            )
        }

        private fun serverEndpoint(item: JSONObject) = ServerEndpoint(
            host = item.getString("host"),
            port = item.getInt("port"),
            encryption = MailEncryption.parse(item.optString("encryption")),
        )

        private fun stringMessage(item: Any?, fallback: String): String = when (item) {
            is String -> item
            is JSONObject -> item.opt("one").let { first ->
                if (first is String) first else item.opt("other") as? String ?: fallback
            }
            else -> fallback
        }
    }
}

