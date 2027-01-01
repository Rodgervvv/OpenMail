package com.rodgervvv.openmail.data

import com.rodgervvv.openmail.ai.AiClient
import com.rodgervvv.openmail.domain.*
import com.rodgervvv.openmail.mail.AndroidMailTransport
import com.rodgervvv.openmail.mail.MailTransport
import com.rodgervvv.openmail.mail.MimeParser
import com.rodgervvv.openmail.storage.*
import com.rodgervvv.openmail.sync.DeviceSyncEngine
import com.rodgervvv.openmail.sync.DeviceSyncResult
import com.rodgervvv.openmail.sync.SnapshotTransport
import com.rodgervvv.openmail.sync.WebDavTransport
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import org.json.JSONArray
import org.json.JSONObject
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap

class MailRepository(
    val database: MailDatabase,
    private val secrets: SecretStore,
    private val transport: MailTransport = AndroidMailTransport(),
    private val ai: AiClient = AiClient(),
    private val syncTransport: (WebDavConfig, String) -> SnapshotTransport = ::WebDavTransport,
) {
    private val accountLocks = ConcurrentHashMap<String, Mutex>()
    private val refreshLock = Mutex()
    private val settingsLock = Mutex()
    private val analysisLock = Mutex()
    private val deviceSyncLock = Mutex()
    private val _syncState = MutableStateFlow(MailSyncSnapshot())
    val syncState: StateFlow<MailSyncSnapshot> = _syncState.asStateFlow()
    private val _changed = MutableStateFlow(0L)
    val changed: StateFlow<Long> = _changed.asStateFlow()

    private fun lock(id: String) = accountLocks.computeIfAbsent(id) { Mutex() }
    private fun publish() { _changed.update { it + 1 } }

    suspend fun accounts(): List<MailAccount> = io { database.listAccounts() }

    suspend fun saveAccount(draft: AccountDraft, existingId: String? = null): MailAccount = io {
        val old = existingId?.let { id -> database.listAccounts().firstOrNull { it.id == id } ?: throw missingAccount() }
        val account = if (old == null) draft.account else draft.account.copy(id = old.id, createdAt = old.createdAt, email = old.email)
        validateAccount(account)
        if (old == null && database.listAccounts().any { it.email.equals(account.email, true) }) {
            throw input("This email address has already been added")
        }
        lock(account.id).withLock {
            val previous = old?.let { secrets.get(SecretKeys.mailPassword(it.id)) }
            val password = draft.password.ifEmpty { previous.orEmpty() }
            if (password.isEmpty()) throw input("Enter the account password or app password")
            transport.verifyIncoming(account, password)
            transport.verifyOutgoing(account, password)
            secrets.set(SecretKeys.mailPassword(account.id), password)
            try {
                database.saveAccount(account)
            } catch (error: Exception) {
                if (previous == null) secrets.delete(SecretKeys.mailPassword(account.id)) else secrets.set(SecretKeys.mailPassword(account.id), previous)
                throw error
            }
            publish()
            account
        }
    }

    suspend fun removeAccount(id: String) = io {
        lock(id).withLock {
            database.deleteAccount(id)
            secrets.delete(SecretKeys.mailPassword(id))
            _syncState.update { state -> state.copy(accounts = state.accounts.filter { it.accountId != id }) }
            publish()
        }
    }

    suspend fun refresh(request: MailFetchRequest = MailFetchRequest()): FetchSummary = io {
        refreshLock.withLock {
            val accounts = database.listAccounts()
            val selected = accounts.filter { request.accountIds == null || it.id in request.accountIds }
            val round = _syncState.value.revision + 1
            _syncState.update { state -> MailSyncSnapshot(round, accounts.map { account ->
                state.accounts.firstOrNull { it.accountId == account.id } ?: MailAccountSyncStatus(account.id, account.email, account.displayName.ifBlank { null })
            }) }
            val results = coroutineScope {
                selected.map { account -> async { refreshAccount(account, request, round) } }.awaitAll()
            }
            publish()
            FetchSummary(results.sumOf(FetchSummary::added), results.sumOf(FetchSummary::failed))
        }
    }

    private suspend fun refreshAccount(account: MailAccount, request: MailFetchRequest, round: Int): FetchSummary =
        lock(account.id).withLock {
            if (database.listAccounts().none { it.id == account.id }) return@withLock FetchSummary()
            val folders = request.olderFolder?.let(::listOf) ?: listOf(MessageFolder.INBOX, MessageFolder.SENT, MessageFolder.DRAFTS)
            var added = 0
            var inboxFailed = false
            for (folder in folders) {
                currentCoroutineContext().ensureActive()
                val previous = _syncState.value.accounts.firstOrNull { it.accountId == account.id }?.folders?.get(folder.wire)
                val checking = MailFolderSyncStatus(
                    phase = "checking", round = round, manual = request.manual, retrying = request.retry,
                    lastSuccessfulAt = previous?.lastSuccessfulAt,
                )
                updateFolder(account, folder, checking)
                try {
                    val password = password(account.id)
                    val cache = database.folderCache(account.id, folder)
                    val result = transport.fetch(account, password, folder, cache, 100, request.olderFolder == folder)
                    currentCoroutineContext().ensureActive()
                    val now = System.currentTimeMillis()
                    if (!result.available) {
                        if (folder == MessageFolder.INBOX) throw OpenMailException(OpenMailException.Kind.PROTOCOL, "Inbox is unavailable")
                        updateFolder(account, folder, checking.copy(phase = "unavailable", finishedAt = now))
                        continue
                    }
                    val count = database.applyFetchedFolder(account.id, folder, result)
                    // Historical loading is not a new-mail notification.
                    if (folder == MessageFolder.INBOX && request.olderFolder == null && (request.manual || cache != null)) added += count
                    updateFolder(account, folder, checking.copy(
                        phase = "succeeded", received = count, lastSuccessfulAt = now, finishedAt = now,
                    ))
                    publish()
                } catch (cancel: CancellationException) {
                    updateFolder(account, folder, previous ?: MailFolderSyncStatus())
                    throw cancel
                } catch (error: Exception) {
                    if (folder == MessageFolder.INBOX) inboxFailed = true
                    updateFolder(account, folder, checking.copy(
                        phase = "failed", failure = failure(error), finishedAt = System.currentTimeMillis(),
                    ))
                }
            }
            FetchSummary(added, if (inboxFailed) 1 else 0)
        }

    private fun updateFolder(account: MailAccount, folder: MessageFolder, status: MailFolderSyncStatus) {
        _syncState.update { state ->
            state.copy(accounts = state.accounts.map {
                if (it.accountId != account.id) it else it.copy(folders = it.folders + (folder.wire to status))
            })
        }
    }

    suspend fun messages(accountId: String? = null, view: MailView? = null, search: String? = null) =
        io { database.messages(accountId = accountId, view = view, search = search) }

    suspend fun hasOlder(accountId: String?, folder: MessageFolder) = io { database.hasOlder(accountId, folder) }
    suspend fun message(id: String) = io { database.message(id) }

    suspend fun body(reference: MailMessage): MailBody = io {
        val cached = requireCached(reference)
        if (cached.bodyText != null || cached.bodyHtml != null) return@io MailBody(cached.bodyText, cached.bodyHtml)
        lock(reference.accountId).withLock {
            val account = account(reference.accountId)
            val fetched = transport.fetchMessage(account, password(account.id), reference)
            if (fetched.id != reference.id) throw stale()
            database.upsertMessages(listOf(fetched))
            publish()
            MailBody(fetched.bodyText, fetched.bodyHtml)
        }
    }

    suspend fun markSeen(message: MailMessage, seen: Boolean) = io {
        lock(message.accountId).withLock {
            val current = requireCached(message)
            if (current.seen != seen) {
                transport.setSeen(account(message.accountId), password(message.accountId), current, seen)
                database.updateFlags(current, seen = seen)
                publish()
            }
        }
    }

    suspend fun markFlagged(message: MailMessage, flagged: Boolean) = io {
        lock(message.accountId).withLock {
            val current = requireCached(message)
            if (current.flagged != flagged) {
                transport.setFlagged(account(message.accountId), password(message.accountId), current, flagged)
                database.updateFlags(current, flagged = flagged)
                publish()
            }
        }
    }

    suspend fun complete(message: MailMessage, completed: Boolean) = io {
        lock(message.accountId).withLock {
            database.setCompleted(requireCached(message), if (completed) System.currentTimeMillis() else null)
            publish()
        }
    }

    suspend fun archive(message: MailMessage, archived: Boolean): MailMessage? = io {
        lock(message.accountId).withLock {
            val current = requireCached(message)
            val destination = transport.move(
                account(message.accountId), password(message.accountId), current,
                if (archived) MessageFolder.ARCHIVE else MessageFolder.INBOX,
            )
            database.moveConfirmed(current, destination)
            publish()
            destination
        }
    }

    suspend fun drafts(includeSent: Boolean = false) = io { database.drafts(includeSent) }
    suspend fun saveDraft(draft: EmailDraft) = io { database.saveDraft(draft); publish() }
    suspend fun deleteDraft(id: String) = io { database.deleteDraft(id); publish() }
    suspend fun recoverInterruptedSends() = io { database.recoverInterruptedSends(); publish() }

    suspend fun submit(draft: EmailDraft): SendOutcome = io {
        lock(draft.accountId).withLock {
            if (draft.to.isEmpty()) throw input("Enter at least one recipient")
            val recipients = draft.to + draft.cc
            if (recipients.any { !isEmail(it.address) }) throw input("Check recipient addresses")
            val account = account(draft.accountId)
            val password = password(account.id)
            val sending = database.beginSending(draft)
            publish()
            try {
                transport.send(account, password, sending)
            } catch (cancel: CancellationException) {
                database.finishSending(sending, "unknown")
                publish()
                throw cancel
            } catch (error: Exception) {
                val unknown = (error as? OpenMailException)?.kind == OpenMailException.Kind.SEND_UNCONFIRMED
                database.finishSending(sending, if (unknown) "unknown" else "draft")
                publish()
                throw error
            }
            database.finishSending(sending, "sent")
            publish()
            SendOutcome.SENT
        }
    }

    suspend fun contacts(accountId: String): List<EmailAddress> = io {
        val own = account(accountId).email
        database.messages(accountId).flatMap { listOfNotNull(it.from) + it.to + it.cc }
            .filterNot { it.address.equals(own, true) }
            .distinctBy { it.address.lowercase() }.take(300)
    }

    suspend fun categories() = io { database.categories() }
    suspend fun saveCategory(category: MailCategory) = io { database.saveCategory(category.copy(updatedAt = System.currentTimeMillis())); publish() }
    suspend fun deleteCategory(id: String) = io { database.deleteCategory(id); publish() }

    suspend fun boards(): List<BoardDefinition> = io {
        val stored = database.setting("boards")?.let { raw ->
            val items = JSONArray(raw)
            (0 until items.length()).map { BoardDefinition.fromJson(items.getJSONObject(it)) }
        }.orEmpty()
        BoardEngine.mergeDefinitions(stored)
    }

    suspend fun saveBoard(definition: BoardDefinition) = io {
        settingsLock.withLock {
            val current = boards()
            val old = current.firstOrNull { it.id == definition.id }
            if (old != null && old.revision != definition.revision) throw input("This board was edited. Open its latest preview.")
            val next = current.filterNot { it.id == definition.id } + definition.copy(revision = (old?.revision ?: 0) + 1)
            saveBoards(next)
        }
    }

    suspend fun deleteBoard(id: String) = io {
        settingsLock.withLock { saveBoards(boards().filter { it.id != id || it.builtIn }) }
    }

    private fun saveBoards(boards: List<BoardDefinition>) {
        val json = JSONArray().apply { boards.forEach { put(it.toJson()) } }
        database.setSetting("boards", json.toString())
        publish()
    }

    suspend fun boardViews(): List<BoardView> = io {
        val inbox = database.messages(folder = MessageFolder.INBOX)
        boards().filter(BoardDefinition::enabled).map { BoardEngine.evaluate(it, inbox, database.boardActions(it.id)) }
    }

    suspend fun previewBoard(definition: BoardDefinition) = io {
        BoardEngine.evaluate(definition, database.messages(folder = MessageFolder.INBOX))
    }

    suspend fun boardAction(boardId: String, message: MailMessage, action: String) = io {
        database.setBoardAction(boardId, requireCached(message), action)
        publish()
    }

    suspend fun setPriority(message: MailMessage, priority: AiPriority?) = io {
        val current = requireCached(message)
        database.setAi(current, current.aiSummary, priority, current.aiNeedsReply, current.categoryId)
        publish()
    }

    suspend fun setCategory(message: MailMessage, categoryId: String?) = io {
        val current = requireCached(message)
        database.setAi(current, current.aiSummary, current.aiPriority, current.aiNeedsReply, categoryId)
        publish()
    }

    suspend fun aiConfig(): AiConfig = io { readAiConfig() }
    private fun readAiConfig(): AiConfig {
        val config = database.setting("ai.config")?.let { raw ->
            val json = JSONObject(raw)
            AiConfig(
                enabled = json.optBoolean("enabled"), apiProtocol = AiApiProtocol.parse(json.optString("protocol")),
                baseUrl = json.optString("baseUrl"), model = json.optString("model"),
                authMode = json.optString("authMode", "bearer"), listenOnly = json.optBoolean("listenOnly"),
            )
        } ?: AiConfig()
        return config.copy(extraHeaders = secrets.get(SecretKeys.AI_EXTRA_HEADERS).orEmpty())
    }

    suspend fun testAi(config: AiConfig, key: String): String = ai.test(config, key.ifEmpty { secrets.get(SecretKeys.AI_API_KEY).orEmpty() })

    suspend fun saveAi(config: AiConfig, key: String) = io {
        settingsLock.withLock {
            val old = readAiConfig()
            val credentialsChanged = config.copy(enabled = false, listenOnly = false) != old.copy(enabled = false, listenOnly = false) || key.isNotEmpty()
            if (config.enabled && credentialsChanged) testAi(config, key)
            if (key.isNotEmpty()) secrets.set(SecretKeys.AI_API_KEY, key)
            secrets.set(SecretKeys.AI_EXTRA_HEADERS, config.extraHeaders)
            database.setSetting("ai.config", JSONObject().apply {
                put("enabled", config.enabled); put("protocol", config.apiProtocol.wire); put("baseUrl", config.baseUrl)
                put("model", config.model); put("authMode", config.authMode); put("listenOnly", config.listenOnly)
            }.toString())
            publish()
        }
    }

    suspend fun classify(message: MailMessage) = io {
        analysisLock.withLock { classifyUnlocked(message); publish() }
    }

    private suspend fun classifyUnlocked(message: MailMessage) {
        val config = readAiConfig()
        val key = aiKey(config)
        val full = requireCached(message)
        val result = ai.classify(config, key, full, database.categories())
        // The user may have changed settings while the model was running.
        if (!readAiConfig().enabled) return
        database.setAi(full, result.summary, result.priority, result.needsReply, result.categoryId)
    }

    suspend fun analyzePending(limit: Int = 8) = io {
        analysisLock.withLock {
            val config = readAiConfig()
            if (!config.enabled || config.listenOnly) return@withLock
            val rows = database.messages(view = MailView.INBOX).filter { it.aiPriority == null && it.aiSummary == null && !it.isVerification }.take(limit)
            for (message in rows) {
                currentCoroutineContext().ensureActive()
                val latest = readAiConfig()
                if (!latest.enabled || latest.listenOnly) break
                classifyUnlocked(message)
                publish()
            }
        }
    }

    suspend fun summarize(message: MailMessage) = io { val config = readAiConfig(); ai.summarize(config, aiKey(config), requireCached(message)) }
    suspend fun rewrite(text: String, instruction: String) = io { val config = readAiConfig(); ai.rewrite(config, aiKey(config), text, instruction) }
    suspend fun draftReply(message: MailMessage) = io { val config = readAiConfig(); ai.draftReply(config, aiKey(config), requireCached(message)) }

    private fun aiKey(config: AiConfig): String {
        if (!config.enabled) throw OpenMailException(OpenMailException.Kind.NOT_CONFIGURED, "AI is disabled")
        return secrets.get(SecretKeys.AI_API_KEY).orEmpty().also {
            if (it.isEmpty() && config.authMode != "none") throw input("Set your AI API key")
        }
    }

    suspend fun webDavConfig(): WebDavConfig = io { readWebDavConfig() }
    private fun readWebDavConfig(): WebDavConfig {
        val stored = database.setting("webdav.config")?.let(::JSONObject)
        var deviceId = database.setting("sync.deviceId")
        if (deviceId == null) {
            deviceId = UUID.randomUUID().toString()
            database.setSetting("sync.deviceId", deviceId)
        }
        return WebDavConfig(
            enabled = stored?.optBoolean("enabled") ?: false,
            url = stored?.optString("url").orEmpty(), username = stored?.optString("username").orEmpty(),
            directory = stored?.optString("directory") ?: "OpenMail", allowSelfSigned = stored?.optBoolean("allowSelfSigned") ?: false,
            deviceId = deviceId, lastSyncAt = database.setting("sync.lastAt")?.toLongOrNull(),
        )
    }

    suspend fun testWebDav(config: WebDavConfig, password: String) = io {
        syncTransport(config, password.ifEmpty { secrets.get(SecretKeys.WEBDAV_PASSWORD).orEmpty() }).test()
    }

    suspend fun saveWebDav(config: WebDavConfig, password: String, passphrase: String) = io {
        deviceSyncLock.withLock {
            val old = readWebDavConfig()
            val effectivePassword = password.ifEmpty { secrets.get(SecretKeys.WEBDAV_PASSWORD).orEmpty() }
            val effectivePassphrase = passphrase.ifEmpty { secrets.get(SecretKeys.SYNC_PASSPHRASE).orEmpty() }
            if (config.enabled) {
                if (effectivePassphrase.length < 8) throw input("Enter a sync passphrase of at least 8 characters")
                syncTransport(config, effectivePassword).test()
            }
            if (password.isNotEmpty()) secrets.set(SecretKeys.WEBDAV_PASSWORD, password)
            if (passphrase.isNotEmpty()) secrets.set(SecretKeys.SYNC_PASSPHRASE, passphrase)
            if (config.url != old.url || config.directory != old.directory || config.username != old.username || passphrase.isNotEmpty()) {
                database.setSetting("sync.hash", "")
            }
            database.setSetting("webdav.config", JSONObject().apply {
                put("enabled", config.enabled); put("url", config.url); put("username", config.username)
                put("directory", config.directory); put("allowSelfSigned", config.allowSelfSigned)
            }.toString())
            publish()
        }
    }

    suspend fun syncNow(): DeviceSyncResult = io {
        deviceSyncLock.withLock {
            val config = readWebDavConfig()
            if (!config.enabled) throw OpenMailException(OpenMailException.Kind.NOT_CONFIGURED, "WebDAV sync is disabled")
            val passphrase = secrets.get(SecretKeys.SYNC_PASSPHRASE).orEmpty()
            val result = DeviceSyncEngine.run(
                syncTransport(config, secrets.get(SecretKeys.WEBDAV_PASSWORD).orEmpty()),
                SyncDevice(config.deviceId, "Android", "1.0.0"),
                database.localSyncRecords(), passphrase, database.setting("sync.hash"), database::applySyncRecords,
            )
            database.setSetting("sync.hash", result.hash)
            database.setSetting("sync.lastAt", System.currentTimeMillis().toString())
            publish()
            result
        }
    }

    suspend fun setting(key: String) = io { database.setting(key) }
    suspend fun setSetting(key: String, value: String) = io { database.setSetting(key, value); publish() }

    private fun account(id: String) = database.listAccounts().firstOrNull { it.id == id } ?: throw missingAccount()
    private fun password(id: String): String = secrets.get(SecretKeys.mailPassword(id))?.takeIf(String::isNotEmpty)
        ?: throw OpenMailException(OpenMailException.Kind.AUTHENTICATION, "Password is missing. Update the account.")
    private fun requireCached(message: MailMessage) = database.message(message.id) ?: throw stale()

    private fun validateAccount(account: MailAccount) {
        if (!isEmail(account.email)) throw input("Enter a valid email address")
        for (endpoint in listOf(account.imap, account.smtp)) {
            if (endpoint.host.isBlank() || endpoint.host.any(Char::isWhitespace) || endpoint.port !in 1..65535) throw input("Check the host names and ports")
            if (endpoint.encryption != MailEncryption.SSL && endpoint.encryption != MailEncryption.STARTTLS) {
                throw input("SSL/TLS or STARTTLS is required. Unencrypted mail connections are not supported.")
            }
        }
        if (account.loginUser.any { it == '\r' || it == '\n' }) throw input("Invalid username")
    }

    private fun failure(error: Exception): MailSyncFailure = when ((error as? OpenMailException)?.kind) {
        OpenMailException.Kind.AUTHENTICATION, OpenMailException.Kind.KEYCHAIN -> MailSyncFailure.CREDENTIALS
        OpenMailException.Kind.CONNECTION -> MailSyncFailure.CONNECTION
        OpenMailException.Kind.PERMISSION -> MailSyncFailure.PERMISSION
        OpenMailException.Kind.PROTOCOL, OpenMailException.Kind.STALE_MESSAGE -> MailSyncFailure.SERVER
        else -> MailSyncFailure.UNKNOWN
    }

    private fun isEmail(email: String): Boolean = runCatching {
        val address = MimeParser.parseRecipients(email)
        address.size == 1 && address.single().address == email
    }.getOrDefault(false)
    private fun input(message: String) = OpenMailException(OpenMailException.Kind.INVALID_INPUT, message)
    private fun missingAccount() = OpenMailException(OpenMailException.Kind.NOT_CONFIGURED, "The mail account is unavailable")
    private fun stale() = OpenMailException(OpenMailException.Kind.STALE_MESSAGE, "The message is no longer cached. Refresh the mailbox.")
    private suspend fun <T> io(action: suspend () -> T): T = withContext(Dispatchers.IO) { action() }
}
