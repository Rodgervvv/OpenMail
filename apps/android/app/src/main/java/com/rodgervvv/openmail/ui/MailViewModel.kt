package com.rodgervvv.openmail.ui

import android.app.Application
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import com.rodgervvv.openmail.OpenMailApplication
import com.rodgervvv.openmail.domain.*
import com.rodgervvv.openmail.mail.MimeParser
import com.rodgervvv.openmail.work.MailRefreshWorker
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import java.util.Locale
import java.util.UUID

enum class MainTab { MAIL, BOARDS, SETTINGS }

data class ReaderState(
    val message: MailMessage,
    val body: MailBody? = null,
    val loading: Boolean = true,
    val error: String? = null,
    val summary: String? = null,
)

data class MailUiState(
    val accounts: List<MailAccount> = emptyList(),
    val messages: List<MailMessage> = emptyList(),
    val drafts: List<EmailDraft> = emptyList(),
    val sentDrafts: List<EmailDraft> = emptyList(),
    val boards: List<BoardDefinition> = BoardEngine.defaults(),
    val boardViews: List<BoardView> = emptyList(),
    val categories: List<MailCategory> = emptyList(),
    val ai: AiConfig = AiConfig(),
    val webDav: WebDavConfig = WebDavConfig(),
    val sync: MailSyncSnapshot = MailSyncSnapshot(),
    val language: AppLanguage = if (Locale.getDefault().language == "zh") AppLanguage.CHINESE else AppLanguage.ENGLISH,
    val theme: ThemeChoice = ThemeChoice.SYSTEM,
    val notifications: Boolean = false,
    val groupBySender: Boolean = false,
    val selectedAccount: String? = null,
    val selectedView: MailView = MailView.INBOX,
    val tab: MainTab = MainTab.MAIL,
    val search: String = "",
    val loading: Boolean = true,
    val refreshing: Boolean = false,
    val busy: Boolean = false,
    val error: String? = null,
    val status: String? = null,
    val hasOlder: Boolean = false,
    val reader: ReaderState? = null,
    val editor: EmailDraft? = null,
    val contacts: List<EmailAddress> = emptyList(),
    val undoBoard: Pair<String, MailMessage>? = null,
    val undoArchive: MailMessage? = null,
)

class MailViewModel(application: Application) : AndroidViewModel(application) {
    private val repository = (application as OpenMailApplication).repository
    private val _state = MutableStateFlow(MailUiState())
    val state = _state.asStateFlow()
    val providers = Contracts.shared.providers
    private val loadLock = Mutex()
    private var refreshJob: Job? = null
    private var readerJob: Job? = null
    private var searchJob: Job? = null
    private var aiJob: Job? = null
    private var lastRefresh = 0L

    init {
        viewModelScope.launch {
            repository.changed.collect { load() }
        }
        viewModelScope.launch {
            repository.syncState.collect { snapshot -> _state.update { it.copy(sync = snapshot) } }
        }
    }

    private suspend fun load() = loadLock.withLock {
        try {
            val initial = _state.value
            val accounts = repository.accounts()
            val selected = initial.selectedAccount?.takeIf { id -> accounts.any { it.id == id } }
            val messages = repository.messages(selected, initial.selectedView, initial.search)
            val allDrafts = repository.drafts(true)
            val boards = repository.boards()
            val boardViews = repository.boardViews()
            val categories = repository.categories()
            val ai = repository.aiConfig()
            val sync = repository.webDavConfig()
            val language = AppLanguage.parse(repository.setting("language")) ?: initial.language
            val theme = ThemeChoice.parse(repository.setting("theme"))
            val notifications = repository.setting("notifications") == "true"
            val grouping = repository.setting("groupBySender") == "true"
            val older = folderFor(initial.selectedView)?.let { repository.hasOlder(selected, it) } ?: false
            val reader = initial.reader?.let { current ->
                repository.message(current.message.id)?.let { current.copy(message = it) } ?: current
            }
            _state.update { current ->
                val selectionStillCurrent = current.selectedAccount == initial.selectedAccount && current.selectedView == initial.selectedView && current.search == initial.search
                current.copy(
                    accounts = accounts, selectedAccount = if (selectionStillCurrent) selected else current.selectedAccount,
                    messages = if (selectionStillCurrent) messages else current.messages,
                    drafts = allDrafts.filter { it.status != "sent" },
                    sentDrafts = allDrafts.filter { it.status == "sent" },
                    boards = boards, boardViews = boardViews, categories = categories,
                    ai = ai, webDav = sync, language = language, theme = theme, notifications = notifications, groupBySender = grouping,
                    hasOlder = if (selectionStillCurrent) older else current.hasOlder,
                    reader = if (current.reader?.message?.id == reader?.message?.id) reader else current.reader,
                    loading = false,
                )
            }
        } catch (cancel: CancellationException) {
            throw cancel
        } catch (error: Exception) {
            _state.update { it.copy(loading = false, error = description(error)) }
        }
    }

    fun foreground() {
        viewModelScope.launch {
            load()
            if (_state.value.accounts.isNotEmpty() && System.currentTimeMillis() - lastRefresh > 120_000) refresh(manual = false)
        }
    }

    fun setTab(tab: MainTab) { _state.update { it.copy(tab = tab, reader = null) } }
    fun showInbox() { _state.update { it.copy(tab = MainTab.MAIL, selectedView = MailView.INBOX, selectedAccount = null, reader = null) }; reload() }
    fun selectAccount(id: String?) { _state.update { it.copy(selectedAccount = id) }; reload() }
    fun selectView(view: MailView) { _state.update { it.copy(selectedView = view) }; reload() }
    fun search(text: String) {
        _state.update { it.copy(search = text) }
        searchJob?.cancel()
        searchJob = viewModelScope.launch { kotlinx.coroutines.delay(180); load() }
    }
    fun reload() { viewModelScope.launch { load() } }

    fun refresh(accountId: String? = _state.value.selectedAccount, retry: Boolean = false, manual: Boolean = true, older: Boolean = false) {
        if (refreshJob?.isActive == true) return
        val olderFolder = if (older) folderFor(_state.value.selectedView) ?: return else null
        refreshJob = viewModelScope.launch {
            _state.update { it.copy(refreshing = true) }
            try {
                val result = repository.refresh(MailFetchRequest(accountId?.let(::listOf), retry, manual, olderFolder))
                lastRefresh = System.currentTimeMillis()
                load()
                if (manual) {
                    val message = when {
                        result.failed > 0 -> tr("${result.failed} account(s) need attention. Cached mail remains available.", "${result.failed} 个账号收取失败，缓存邮件仍可阅读。")
                        older -> tr("Older mail loaded", "已加载较早的邮件")
                        result.added > 0 -> tr("${result.added} new messages", "收到 ${result.added} 封新邮件")
                        else -> tr("Mailboxes are up to date", "邮箱已是最新")
                    }
                    status(message)
                }
                if (!older) analyzePending()
            } catch (cancel: CancellationException) { throw cancel } catch (error: Exception) { fail(error) }
            finally { _state.update { it.copy(refreshing = false) } }
        }
    }

    private fun analyzePending() {
        if (!_state.value.ai.enabled || _state.value.ai.listenOnly || aiJob?.isActive == true) return
        aiJob = viewModelScope.launch {
            try { repository.analyzePending() } catch (cancel: CancellationException) { throw cancel }
            catch (_: Exception) { status(tr("AI analysis paused. Mail is available.", "AI 分析已暂停，邮件仍可使用。")) }
        }
    }

    fun saveAccount(draft: AccountDraft, existingId: String?, done: (Boolean) -> Unit) = operation {
        val account = repository.saveAccount(draft, existingId)
        if (repository.accounts().isNotEmpty()) MailRefreshWorker.schedule(getApplication())
        load()
        done(true)
        refresh(account.id)
    }

    fun removeAccount(id: String) = operation {
        repository.removeAccount(id)
        if (repository.accounts().isEmpty()) MailRefreshWorker.cancel(getApplication())
        load()
        status(tr("Account removed", "已移除账号"))
    }

    fun openReader(message: MailMessage) {
        readerJob?.cancel()
        _state.update { it.copy(reader = ReaderState(message)) }
        fetchBody(message)
    }

    fun retryReader() { _state.value.reader?.message?.let(::fetchBody) }

    private fun fetchBody(message: MailMessage) {
        readerJob?.cancel()
        readerJob = viewModelScope.launch {
            _state.update { if (it.reader?.message?.id == message.id) it.copy(reader = it.reader.copy(loading = true, error = null)) else it }
            try {
                val body = repository.body(message)
                val current = repository.message(message.id) ?: message
                _state.update { if (it.reader?.message?.id == message.id) it.copy(reader = ReaderState(current, body, false, summary = it.reader.summary)) else it }
                if (!current.seen && current.folder == MessageFolder.INBOX) {
                    try { repository.markSeen(current, true) } catch (cancel: CancellationException) { throw cancel } catch (_: Exception) { /* Cached body remains readable. */ }
                }
            } catch (cancel: CancellationException) { throw cancel }
            catch (error: Exception) {
                _state.update { if (it.reader?.message?.id == message.id) it.copy(reader = it.reader.copy(loading = false, error = description(error))) else it }
            }
        }
    }

    fun closeReader() { readerJob?.cancel(); _state.update { it.copy(reader = null) } }

    fun markSeen(message: MailMessage, value: Boolean) = operation { repository.markSeen(message, value); updateReader(message) }
    fun flag(message: MailMessage, value: Boolean) = operation { repository.markFlagged(message, value); updateReader(message) }
    fun complete(message: MailMessage, value: Boolean) = operation {
        repository.complete(message, value)
        status(if (value) tr("Completed", "已完成") else tr("Returned to inbox", "已恢复到收件箱"))
        closeReader()
    }
    fun archive(message: MailMessage, value: Boolean) = operation {
        val moved = repository.archive(message, value)
        _state.update { it.copy(undoArchive = moved?.takeIf { value }) }
        closeReader()
        status(if (value) tr("Archived", "已归档") else tr("Returned to inbox", "已恢复到收件箱"))
    }

    fun classify(message: MailMessage) = operation { repository.classify(message); updateReader(message); status(tr("Analysis updated", "分析已更新")) }
    fun setPriority(message: MailMessage, priority: AiPriority?) = operation { repository.setPriority(message, priority); updateReader(message) }
    fun setCategory(message: MailMessage, categoryId: String?) = operation { repository.setCategory(message, categoryId); updateReader(message) }
    fun summarize(message: MailMessage) = operation {
        val summary = repository.summarize(message)
        _state.update { if (it.reader?.message?.id == message.id) it.copy(reader = it.reader.copy(summary = summary)) else it }
    }
    private suspend fun updateReader(message: MailMessage) {
        val updated = repository.message(message.id) ?: return
        _state.update { if (it.reader?.message?.id == message.id) it.copy(reader = it.reader.copy(message = updated)) else it }
    }

    fun newDraft() {
        val account = _state.value.accounts.firstOrNull { it.id == _state.value.selectedAccount } ?: _state.value.accounts.firstOrNull() ?: return
        openDraft(EmailDraft(accountId = account.id))
    }

    fun reply(message: MailMessage, all: Boolean = false, forward: Boolean = false, ai: Boolean = false) = operation {
        val account = _state.value.accounts.firstOrNull { it.id == message.accountId } ?: return@operation
        val source = repository.message(message.id) ?: message
        val recipients = if (forward) emptyList() else listOfNotNull(source.from).filterNot { it.address.equals(account.email, true) }
        val cc = if (all && !forward) (source.to + source.cc).filterNot {
            it.address.equals(account.email, true) || recipients.any { first -> first.address.equals(it.address, true) }
        }.distinctBy { it.address.lowercase() } else emptyList()
        val prefix = if (forward) "Fwd: " else "Re: "
        val subject = source.subject.orEmpty().let { if (it.startsWith(prefix, true)) it else prefix + it }
        val quote = "\n\n--- ${source.from?.formatted.orEmpty()} ---\n${source.bodyText ?: source.snippet.orEmpty()}"
        val text = if (ai) repository.draftReply(source) + quote else quote
        openDraft(EmailDraft(
            accountId = account.id, to = recipients, cc = cc, subject = subject, bodyText = text,
            inReplyToMessageId = if (forward) null else source.messageId,
        ))
    }

    fun openDraft(draft: EmailDraft) {
        _state.update { it.copy(editor = draft, contacts = emptyList()) }
        viewModelScope.launch {
            try {
                if (draft.status == "draft") repository.saveDraft(draft)
                val contacts = repository.contacts(draft.accountId)
                _state.update { if (it.editor?.accountId == draft.accountId) it.copy(contacts = contacts) else it }
            } catch (error: Exception) { fail(error) }
        }
    }

    fun editDraft(change: (EmailDraft) -> EmailDraft) {
        val current = _state.value.editor ?: return
        if (current.status != "draft") return
        val next = change(current).copy(revision = current.revision + 1, updatedAt = System.currentTimeMillis())
        _state.update { it.copy(editor = next) }
        viewModelScope.launch {
            try {
                repository.saveDraft(next)
                if (next.accountId != current.accountId) {
                    val contacts = repository.contacts(next.accountId)
                    _state.update { if (it.editor?.accountId == next.accountId) it.copy(contacts = contacts) else it }
                }
            } catch (error: Exception) { fail(error) }
        }
    }

    fun closeDraft() { _state.update { it.copy(editor = null) } }
    fun discardDraft() = operation { _state.value.editor?.let { repository.deleteDraft(it.id) }; closeDraft() }

    fun sendDraft() = operation {
        val editor = _state.value.editor ?: return@operation
        if (editor.status != "draft") throw IllegalStateException(tr("This message has already been submitted.", "此邮件已提交过。"))
        val draft = try {
            editor.copy(
                to = MimeParser.parseRecipients(editor.toInput ?: editor.to.joinToString(", ") { it.formatted }),
                cc = MimeParser.parseRecipients(editor.ccInput ?: editor.cc.joinToString(", ") { it.formatted }),
            )
        } catch (_: Exception) { throw IllegalArgumentException(tr("Check the recipient addresses.", "请检查收件人及抄送邮箱。")) }
        repository.saveDraft(draft)
        try {
            repository.submit(draft)
            closeDraft()
            status(tr("Message sent", "邮件已发送"))
            refresh(draft.accountId)
        } catch (error: Exception) {
            val saved = repository.drafts(true).firstOrNull { it.id == draft.id }
            _state.update { it.copy(editor = saved ?: draft) }
            throw error
        }
    }

    fun rewriteDraft(instruction: String) = operation {
        val current = _state.value.editor ?: return@operation
        val text = repository.rewrite(current.bodyText, instruction)
        if (_state.value.editor?.id == current.id && _state.value.editor?.revision == current.revision) {
            editDraft { it.copy(bodyText = text, bodyHtml = null) }
        } else status(tr("The draft changed while AI was running.", "AI 处理期间草稿已修改。"))
    }

    fun saveAi(config: AiConfig, key: String, done: (() -> Unit)? = null) = operation {
        repository.saveAi(config, key); load(); status(tr("AI settings saved", "AI 设置已保存")); done?.invoke(); analyzePending()
    }
    fun testAi(config: AiConfig, key: String) = operation { repository.testAi(config, key); status(tr("AI connection verified", "AI 连接验证成功")) }
    fun saveWebDav(config: WebDavConfig, password: String, passphrase: String, done: (() -> Unit)? = null) = operation {
        repository.saveWebDav(config, password, passphrase); load(); status(tr("Sync settings saved", "同步设置已保存")); done?.invoke()
    }
    fun testWebDav(config: WebDavConfig, password: String) = operation { repository.testWebDav(config, password); status(tr("WebDAV connection verified", "WebDAV 连接验证成功")) }
    fun syncDevices() = operation { val result = repository.syncNow(); load(); status(tr("Synced with ${result.deviceCount} device(s)", "已与 ${result.deviceCount} 台设备同步")) }

    fun saveBoard(board: BoardDefinition, done: () -> Unit = {}) = operation { repository.saveBoard(board); load(); done() }
    fun deleteBoard(id: String) = operation { repository.deleteBoard(id); load() }
    fun previewBoard(board: BoardDefinition, done: (BoardView) -> Unit) = operation { done(repository.previewBoard(board)) }
    fun newBoard(title: String, description: String): BoardDefinition = BoardDefinition(
        id = "custom-${UUID.randomUUID()}", title = title.trim(), description = description.trim(),
        rule = BoardEngine.localRule(description), position = _state.value.boards.size,
    )
    fun boardComplete(boardId: String, message: MailMessage) = operation {
        repository.boardAction(boardId, message, "complete")
        _state.update { it.copy(undoBoard = boardId to message) }
        status(tr("Completed in this board", "已在当前板块完成"))
    }
    fun undo() = operation {
        val state = _state.value
        if (state.undoBoard != null) {
            repository.boardAction(state.undoBoard.first, state.undoBoard.second, "undo")
            _state.update { it.copy(undoBoard = null, status = null) }
        } else if (state.undoArchive != null) {
            repository.archive(state.undoArchive, false)
            _state.update { it.copy(undoArchive = null, status = null) }
        }
    }
    fun saveCategory(category: MailCategory, done: () -> Unit = {}) = operation { repository.saveCategory(category); load(); done() }
    fun deleteCategory(id: String) = operation { repository.deleteCategory(id); load() }
    fun linkSetting(key: String, value: String) = operation { repository.setSetting(key, value); load() }
    fun notificationPermission(granted: Boolean) {
        linkSetting("notifications", granted.toString())
        if (!granted) status(tr("Notification access was declined. Mail refresh still works.", "通知权限未开启，仍可正常收取邮件。"))
    }
    fun clearError() { _state.update { it.copy(error = null) } }
    fun clearStatus() { _state.update { it.copy(status = null, undoBoard = null, undoArchive = null) } }

    private fun status(message: String) { _state.update { it.copy(status = message) } }
    private fun fail(error: Exception) { _state.update { it.copy(error = description(error)) } }
    private fun description(error: Exception) = when (error) {
        is OpenMailException -> error.message.orEmpty()
        is IllegalArgumentException, is IllegalStateException -> error.message.orEmpty().take(300)
        else -> tr("The operation could not be completed. Try again.", "操作未完成，请重试。")
    }
    private fun operation(block: suspend () -> Unit): Job = viewModelScope.launch {
        if (_state.value.busy) return@launch
        _state.update { it.copy(busy = true, error = null) }
        try { block() } catch (cancel: CancellationException) { throw cancel } catch (error: Exception) { fail(error) }
        finally { _state.update { it.copy(busy = false) } }
    }
    private fun tr(english: String, chinese: String) = if (_state.value.language == AppLanguage.CHINESE) chinese else english
    private fun folderFor(view: MailView): MessageFolder? = when (view) {
        MailView.INBOX, MailView.UNREAD, MailView.FLAGGED -> MessageFolder.INBOX
        MailView.SENT -> MessageFolder.SENT
        MailView.DRAFTS -> MessageFolder.DRAFTS
        else -> null
    }
}
