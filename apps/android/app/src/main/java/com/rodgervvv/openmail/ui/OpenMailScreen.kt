package com.rodgervvv.openmail.ui

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.AttachFile
import androidx.compose.material.icons.filled.Check
import androidx.compose.material.icons.filled.CheckCircle
import androidx.compose.material.icons.filled.ChevronRight
import androidx.compose.material.icons.filled.Dashboard
import androidx.compose.material.icons.filled.Edit
import androidx.compose.material.icons.filled.Flag
import androidx.compose.material.icons.filled.Inbox
import androidx.compose.material.icons.filled.MailOutline
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material.icons.filled.Search
import androidx.compose.material.icons.filled.Settings
import androidx.compose.material.icons.filled.Warning
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ElevatedCard
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.NavigationBar
import androidx.compose.material3.NavigationBarItem
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.rodgervvv.openmail.domain.AppLanguage
import com.rodgervvv.openmail.domain.BoardDefinition
import com.rodgervvv.openmail.domain.BoardView
import com.rodgervvv.openmail.domain.EmailDraft
import com.rodgervvv.openmail.domain.MailAccount
import com.rodgervvv.openmail.domain.MailAccountSyncStatus
import com.rodgervvv.openmail.domain.MailMessage
import com.rodgervvv.openmail.domain.MailView

@Composable
fun OpenMailScreen(model: MailViewModel) {
    val state by model.state.collectAsStateWithLifecycle()
    val chinese = state.language == AppLanguage.CHINESE
    OpenMailTheme(state.theme) {
        var destination by rememberSaveable { mutableStateOf("") }
        val showingTabs = state.editor == null && state.reader == null && destination.isEmpty()
        val showingReader = state.editor == null && state.reader != null
        BackHandler(enabled = state.editor != null || state.reader != null || destination.isNotEmpty()) {
            when {
                state.editor != null -> model.closeDraft()
                state.reader != null -> model.closeReader()
                else -> destination = ""
            }
        }
        Box(Modifier.fillMaxSize().background(MaterialTheme.colorScheme.background)) {
            when {
                state.editor != null -> ComposeScreen(model, state, chinese)
                state.reader != null -> ReaderScreen(model, state, chinese)
                destination.startsWith("board:") -> BoardDetailScreen(
                    model,
                    state,
                    destination.removePrefix("board:"),
                    chinese,
                    onBack = { destination = "" },
                )
                destination.startsWith("account:") -> AccountDetailScreen(
                    model,
                    state,
                    destination.removePrefix("account:"),
                    chinese,
                    onBack = { destination = "" },
                    onRemoved = { destination = "" },
                )
                destination == "addAccount" -> AddAccountScreen(model, state, chinese, onBack = { destination = "" })
                destination == "ai" -> AiSettingsScreen(model, state, chinese, onBack = { destination = "" })
                destination == "boardSettings" -> BoardSettingsScreen(model, state, chinese, onBack = { destination = "" })
                destination == "webdav" -> WebDavSettingsScreen(model, state, chinese, onBack = { destination = "" })
                else -> TabsScreen(
                    model,
                    state,
                    chinese,
                    onAddAccount = { destination = "addAccount" },
                    onAccount = { destination = "account:$it" },
                    onBoard = { destination = "board:$it" },
                    onAi = { destination = "ai" },
                    onBoardSettings = { destination = "boardSettings" },
                    onWebDav = { destination = "webdav" },
                )
            }
            state.status?.let { message ->
                StatusBanner(
                    message = message,
                    canUndo = state.undoBoard != null || state.undoArchive != null,
                    onUndo = model::undo,
                    onDismiss = model::clearStatus,
                    modifier = Modifier
                        .align(Alignment.BottomCenter)
                        .padding(bottom = if (showingTabs) 78.dp else if (showingReader) 64.dp else 4.dp),
                )
            }
        }
        state.error?.let { message -> ErrorDialog(message = message, onDismiss = model::clearError) }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun TabsScreen(
    model: MailViewModel,
    state: MailUiState,
    chinese: Boolean,
    onAddAccount: () -> Unit,
    onAccount: (String) -> Unit,
    onBoard: (String) -> Unit,
    onAi: () -> Unit,
    onBoardSettings: () -> Unit,
    onWebDav: () -> Unit,
) {
    val title = when (state.tab) {
        MainTab.MAIL -> {
            val account = state.accounts.firstOrNull { it.id == state.selectedAccount }
            if (account != null) {
                "${account.title} · ${viewTitle(state.selectedView, chinese)}"
            } else if (state.selectedView == MailView.INBOX) {
                tr(chinese, "All Inboxes", "所有收件箱")
            } else {
                viewTitle(state.selectedView, chinese)
            }
        }
        MainTab.BOARDS -> tr(chinese, "Smart boards", "智能板块")
        MainTab.SETTINGS -> tr(chinese, "Settings", "设置")
    }
    Scaffold(
        topBar = {
            TopAppBar(
                title = { Text(title, maxLines = 1, overflow = TextOverflow.Ellipsis) },
                actions = {
                    when (state.tab) {
                        MainTab.MAIL -> {
                            if (state.refreshing) {
                                CircularProgressIndicator(Modifier.padding(end = 8.dp).size(22.dp), strokeWidth = 2.dp)
                            } else {
                                IconButton(onClick = { model.refresh() }) {
                                    Icon(Icons.Default.Refresh, contentDescription = tr(chinese, "Refresh", "刷新"))
                                }
                            }
                            IconButton(onClick = model::newDraft, enabled = state.accounts.isNotEmpty()) {
                                Icon(Icons.Default.Edit, contentDescription = tr(chinese, "New message", "写邮件"))
                            }
                        }
                        MainTab.BOARDS -> {
                            IconButton(onClick = model::reload) {
                                Icon(Icons.Default.Refresh, contentDescription = tr(chinese, "Refresh", "刷新"))
                            }
                        }
                        MainTab.SETTINGS -> Unit
                    }
                },
            )
        },
        bottomBar = {
            NavigationBar {
                NavigationBarItem(
                    selected = state.tab == MainTab.MAIL,
                    onClick = { model.setTab(MainTab.MAIL) },
                    icon = { Icon(Icons.Default.Inbox, contentDescription = null) },
                    label = { Text(tr(chinese, "Mail", "邮件")) },
                )
                NavigationBarItem(
                    selected = state.tab == MainTab.BOARDS,
                    onClick = { model.setTab(MainTab.BOARDS) },
                    icon = { Icon(Icons.Default.Dashboard, contentDescription = null) },
                    label = { Text(tr(chinese, "Boards", "板块")) },
                )
                NavigationBarItem(
                    selected = state.tab == MainTab.SETTINGS,
                    onClick = { model.setTab(MainTab.SETTINGS) },
                    icon = { Icon(Icons.Default.Settings, contentDescription = null) },
                    label = { Text(tr(chinese, "Settings", "设置")) },
                )
            }
        },
    ) { padding ->
        when (state.tab) {
            MainTab.MAIL -> MailTab(model, state, chinese, padding, onAddAccount)
            MainTab.BOARDS -> BoardsTab(state, chinese, padding, onBoard)
            MainTab.SETTINGS -> SettingsTab(
                model,
                state,
                chinese,
                padding,
                onAddAccount,
                onAccount,
                onAi,
                onBoardSettings,
                onWebDav,
            )
        }
    }
}

@Composable
private fun MailTab(
    model: MailViewModel,
    state: MailUiState,
    chinese: Boolean,
    padding: PaddingValues,
    onAddAccount: () -> Unit,
) {
    Column(Modifier.padding(padding).fillMaxSize()) {
        LazyRow(
            contentPadding = PaddingValues(horizontal = 14.dp, vertical = 8.dp),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            item(key = "all") {
                ChoiceChip(
                    label = tr(chinese, "All Inboxes", "所有收件箱"),
                    selected = state.selectedAccount == null,
                    onClick = { model.selectAccount(null) },
                )
            }
            items(state.accounts, key = { it.id }) { account ->
                ChoiceChip(
                    label = account.title,
                    selected = state.selectedAccount == account.id,
                    onClick = { model.selectAccount(account.id) },
                )
            }
        }
        LazyRow(
            contentPadding = PaddingValues(horizontal = 14.dp),
            horizontalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            items(MailView.entries, key = { it.wire }) { view ->
                ChoiceChip(
                    label = viewTitle(view, chinese),
                    selected = state.selectedView == view,
                    onClick = { model.selectView(view) },
                )
            }
        }
        OutlinedTextField(
            value = state.search,
            onValueChange = model::search,
            modifier = Modifier.fillMaxWidth().padding(horizontal = 14.dp, vertical = 8.dp),
            placeholder = { Text(tr(chinese, "Search mail", "搜索邮件")) },
            leadingIcon = { Icon(Icons.Default.Search, contentDescription = null) },
            singleLine = true,
            shape = RoundedCornerShape(14.dp),
        )
        val failedAccounts = state.sync.accounts.filter { account ->
            account.folders.values.any { it.phase == "failed" }
        }
        if (failedAccounts.isNotEmpty()) {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .background(MaterialTheme.colorScheme.error.copy(alpha = 0.08f))
                    .padding(horizontal = 14.dp, vertical = 6.dp),
                verticalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                failedAccounts.forEach { account ->
                    SyncFailureRow(account, chinese) { model.refresh(account.accountId, retry = true) }
                }
            }
        }
        Box(Modifier.weight(1f).fillMaxWidth()) {
            when {
                state.loading -> Column(
                    Modifier.align(Alignment.Center),
                    horizontalAlignment = Alignment.CenterHorizontally,
                    verticalArrangement = Arrangement.spacedBy(12.dp),
                ) {
                    CircularProgressIndicator()
                    Text(tr(chinese, "Fetching mail for the first time…", "正在首次收取邮件…"))
                }
                state.accounts.isEmpty() -> EmptyState(
                    icon = Icons.Default.MailOutline,
                    title = tr(chinese, "No mail accounts yet", "还没有邮箱账号"),
                    description = tr(chinese, "Add an account to start syncing mail.", "添加邮箱账号后即可开始收取邮件。"),
                    actionLabel = tr(chinese, "Add account", "添加账号"),
                    onAction = onAddAccount,
                    modifier = Modifier.align(Alignment.Center),
                )
                state.selectedView == MailView.DRAFTS -> {
                    if (state.drafts.isEmpty()) {
                        EmptyState(
                            icon = Icons.Default.Edit,
                            title = tr(chinese, "No drafts", "没有草稿"),
                            description = tr(chinese, "Drafts you write on this device appear here.", "在此设备上撰写的草稿会显示在这里。"),
                            modifier = Modifier.align(Alignment.Center),
                        )
                    } else {
                        LazyColumn(contentPadding = PaddingValues(14.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                            items(state.drafts, key = { it.id }) { draft ->
                                DraftRow(draft, state.accounts.firstOrNull { it.id == draft.accountId }, chinese) {
                                    model.openDraft(draft)
                                }
                            }
                        }
                    }
                }
                state.messages.isEmpty() -> EmptyState(
                    icon = Icons.Default.Inbox,
                    title = emptyTitle(state.selectedView, chinese),
                    description = if (state.search.isNotBlank()) {
                        tr(chinese, "No messages match this search.", "没有符合搜索条件的邮件。")
                    } else {
                        tr(chinese, "Pull the latest mail from your accounts.", "从邮箱账号获取最新邮件。")
                    },
                    actionLabel = tr(chinese, "Refresh", "刷新"),
                    onAction = { model.refresh() },
                    modifier = Modifier.align(Alignment.Center),
                )
                else -> LazyColumn(
                    contentPadding = PaddingValues(horizontal = 14.dp, vertical = 8.dp),
                    verticalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    items(state.messages, key = { it.id }) { message ->
                        MessageCard(
                            message = message,
                            account = state.accounts.firstOrNull { it.id == message.accountId },
                            chinese = chinese,
                            onClick = { model.openReader(message) },
                        )
                    }
                    if (state.hasOlder) {
                        item(key = "older") {
                            TextButton(
                                onClick = { model.refresh(older = true) },
                                enabled = !state.refreshing,
                                modifier = Modifier.fillMaxWidth(),
                            ) {
                                Text(tr(chinese, "Load older mail", "加载更早的邮件"))
                            }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun SyncFailureRow(account: MailAccountSyncStatus, chinese: Boolean, onRetry: () -> Unit) {
    val failures = account.folders.values.mapNotNull { it.failure }.toSet()
    val reason = when {
        com.rodgervvv.openmail.domain.MailSyncFailure.CREDENTIALS in failures ->
            tr(chinese, "Sign-in failed. Cached mail is still available.", "登录失败，缓存邮件仍可阅读。")
        com.rodgervvv.openmail.domain.MailSyncFailure.OFFLINE in failures ||
            com.rodgervvv.openmail.domain.MailSyncFailure.CONNECTION in failures ->
            tr(chinese, "Connection failed. Cached mail is still available.", "连接失败，缓存邮件仍可阅读。")
        else -> tr(chinese, "The server could not complete this folder.", "服务器未能完成此文件夹同步。")
    }
    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
        Icon(Icons.Default.Warning, contentDescription = null, tint = Color(0xFFD97706), modifier = Modifier.size(20.dp))
        Column(Modifier.weight(1f)) {
            Text(account.label ?: account.email, style = MaterialTheme.typography.labelMedium, fontWeight = FontWeight.SemiBold)
            Text(reason, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
        TextButton(onClick = onRetry) { Text(tr(chinese, "Retry", "重试")) }
    }
}

@Composable
private fun MessageCard(
    message: MailMessage,
    account: MailAccount?,
    chinese: Boolean,
    onClick: () -> Unit,
) {
    AppCard(onClick = onClick) {
        Column(Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(5.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Box(
                    Modifier
                        .size(8.dp)
                        .background(
                            if (message.seen) Color.Transparent else MaterialTheme.colorScheme.primary,
                            CircleShape,
                        ),
                )
                Text(
                    message.from?.displayName ?: tr(chinese, "Unknown sender", "未知发件人"),
                    modifier = Modifier.weight(1f),
                    style = MaterialTheme.typography.titleSmall,
                    fontWeight = if (message.seen) FontWeight.Medium else FontWeight.Bold,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                Text(formatTimestamp(message.dateMs), style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
            Text(
                message.displaySubject,
                style = MaterialTheme.typography.bodyMedium,
                fontWeight = if (message.seen) FontWeight.Normal else FontWeight.SemiBold,
                maxLines = 2,
                overflow = TextOverflow.Ellipsis,
            )
            if (message.displaySnippet.isNotBlank()) {
                Text(
                    message.displaySnippet,
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                )
            }
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                account?.let {
                    Text(it.title, style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
                message.verificationCode?.let {
                    Surface(shape = RoundedCornerShape(6.dp), color = MaterialTheme.colorScheme.primaryContainer) {
                        Text(
                            it,
                            modifier = Modifier.padding(horizontal = 6.dp, vertical = 2.dp),
                            style = MaterialTheme.typography.labelSmall,
                            color = MaterialTheme.colorScheme.onPrimaryContainer,
                            fontWeight = FontWeight.Bold,
                        )
                    }
                }
                if (message.aiPriority != null) {
                    Text(message.aiPriority.title, style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.primary)
                }
                Spacer(Modifier.weight(1f))
                if (message.flagged) Icon(Icons.Default.Flag, contentDescription = null, modifier = Modifier.size(16.dp), tint = Color(0xFFD97706))
                if (message.hasAttachments) Icon(Icons.Default.AttachFile, contentDescription = null, modifier = Modifier.size(16.dp))
            }
        }
    }
}

@Composable
private fun DraftRow(draft: EmailDraft, account: MailAccount?, chinese: Boolean, onClick: () -> Unit) {
    AppCard(onClick = onClick) {
        Column(Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(
                    draft.subject.ifBlank { tr(chinese, "(no subject)", "（无主题）") },
                    modifier = Modifier.weight(1f),
                    style = MaterialTheme.typography.titleSmall,
                    fontWeight = FontWeight.SemiBold,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                if (draft.status != "draft") {
                    Surface(
                        shape = RoundedCornerShape(6.dp),
                        color = MaterialTheme.colorScheme.error.copy(alpha = 0.12f),
                    ) {
                        Text(
                            when (draft.status) {
                                "sending" -> tr(chinese, "Sending", "发送中")
                                "unknown" -> tr(chinese, "Unconfirmed", "状态未确认")
                                else -> draft.status
                            },
                            modifier = Modifier.padding(horizontal = 6.dp, vertical = 2.dp),
                            style = MaterialTheme.typography.labelSmall,
                            color = MaterialTheme.colorScheme.error,
                        )
                    }
                }
            }
            val recipients = draft.toInput ?: draft.to.joinToString(", ") { it.formatted }
            Text(
                recipients.ifBlank { tr(chinese, "No recipient yet", "尚未填写收件人") },
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(
                    account?.title.orEmpty(),
                    modifier = Modifier.weight(1f),
                    style = MaterialTheme.typography.labelSmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                Text(formatTimestamp(draft.updatedAt), style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
        }
    }
}

@Composable
private fun BoardsTab(
    state: MailUiState,
    chinese: Boolean,
    padding: PaddingValues,
    onBoard: (String) -> Unit,
) {
    val enabledBoards = state.boards.filter { it.enabled }
    LazyColumn(
        modifier = Modifier.padding(padding).fillMaxSize(),
        contentPadding = PaddingValues(14.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        item(key = "summary") {
            Surface(
                shape = RoundedCornerShape(18.dp),
                color = MaterialTheme.colorScheme.primaryContainer.copy(alpha = 0.65f),
            ) {
                Column(Modifier.fillMaxWidth().padding(16.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    Text(
                        tr(chinese, "Smart views", "智能视图"),
                        style = MaterialTheme.typography.titleMedium,
                        fontWeight = FontWeight.Bold,
                    )
                    Text(
                        tr(chinese, "Rules stay on this device and update as mail arrives.", "规则只保存在本机，并随新邮件自动更新。"),
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
            }
        }
        if (enabledBoards.isEmpty()) {
            item(key = "empty") {
                EmptyState(
                    icon = Icons.Default.Dashboard,
                    title = tr(chinese, "No boards enabled", "未启用智能板块"),
                    description = tr(chinese, "Enable or create boards in Settings.", "可在设置中启用或创建板块。"),
                )
            }
        }
        items(enabledBoards, key = { it.id }) { board ->
            BoardCard(
                board = board,
                view = state.boardViews.firstOrNull { it.definition.id == board.id },
                chinese = chinese,
                onClick = { onBoard(board.id) },
            )
        }
    }
}

@Composable
private fun BoardCard(board: BoardDefinition, view: BoardView?, chinese: Boolean, onClick: () -> Unit) {
    AppCard(onClick = onClick) {
        Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                Box(
                    Modifier
                        .size(38.dp)
                        .background(MaterialTheme.colorScheme.primaryContainer, RoundedCornerShape(10.dp)),
                    contentAlignment = Alignment.Center,
                ) {
                    Icon(Icons.Default.Dashboard, contentDescription = null, tint = MaterialTheme.colorScheme.primary, modifier = Modifier.size(21.dp))
                }
                Column(Modifier.weight(1f)) {
                    Text(boardTitle(board, chinese), style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.SemiBold)
                    if (board.description.isNotBlank()) {
                        Text(
                            board.description,
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                            maxLines = 2,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                }
                Column(horizontalAlignment = Alignment.End) {
                    Text("${view?.total ?: 0}", style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.Bold)
                    Text(tr(chinese, "items", "封邮件"), style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
            }
            val items = view?.items.orEmpty().take(3)
            if (items.isNotEmpty()) {
                androidx.compose.material3.HorizontalDivider()
                items.forEach { item ->
                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        Box(
                            Modifier
                                .size(6.dp)
                                .background(if (item.message.seen) Color.Transparent else MaterialTheme.colorScheme.primary, CircleShape),
                        )
                        Column(Modifier.weight(1f)) {
                            Text(
                                item.message.from?.displayName ?: tr(chinese, "Unknown sender", "未知发件人"),
                                style = MaterialTheme.typography.labelMedium,
                                fontWeight = FontWeight.SemiBold,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                            Text(
                                item.message.displaySubject,
                                style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                        }
                        item.message.verificationCode?.let {
                            Text(it, style = MaterialTheme.typography.labelMedium, fontWeight = FontWeight.Bold)
                        }
                    }
                }
            }
            Row(verticalAlignment = Alignment.CenterVertically) {
                if ((view?.newCount ?: 0) > 0) {
                    Text(
                        tr(chinese, "${view?.newCount} new", "${view?.newCount} 封新邮件"),
                        style = MaterialTheme.typography.labelSmall,
                        color = MaterialTheme.colorScheme.primary,
                        fontWeight = FontWeight.SemiBold,
                    )
                }
                Spacer(Modifier.weight(1f))
                Text(tr(chinese, "Open", "查看"), style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                Icon(Icons.Default.ChevronRight, contentDescription = null, modifier = Modifier.size(17.dp))
            }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun BoardDetailScreen(
    model: MailViewModel,
    state: MailUiState,
    boardId: String,
    chinese: Boolean,
    onBack: () -> Unit,
) {
    val board = state.boards.firstOrNull { it.id == boardId }
    val view = state.boardViews.firstOrNull { it.definition.id == boardId }
    Scaffold(
        topBar = {
            TopAppBar(
                title = { Text(boardTitle(board, chinese), maxLines = 1, overflow = TextOverflow.Ellipsis) },
                navigationIcon = {
                    IconButton(onClick = onBack) { Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = tr(chinese, "Back", "返回")) }
                },
                actions = {
                    IconButton(onClick = model::reload) { Icon(Icons.Default.Refresh, contentDescription = tr(chinese, "Refresh", "刷新")) }
                },
            )
        },
    ) { padding ->
        when {
            board == null -> EmptyState(
                Icons.Default.Dashboard,
                tr(chinese, "Board unavailable", "板块不可用"),
                tr(chinese, "This board was removed or disabled.", "此板块已删除或停用。"),
                modifier = Modifier.padding(padding),
            )
            view == null || view.items.isEmpty() -> EmptyState(
                Icons.Default.Dashboard,
                tr(chinese, "Nothing here", "暂无邮件"),
                tr(chinese, "New matching mail will appear automatically.", "符合条件的新邮件会自动出现在这里。"),
                modifier = Modifier.padding(padding),
            )
            else -> LazyColumn(
                modifier = Modifier.padding(padding).fillMaxSize(),
                contentPadding = PaddingValues(14.dp),
                verticalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                item(key = "summary") {
                    Text(
                        tr(chinese, "${view.total} active · ${view.newCount} new", "${view.total} 封活跃 · ${view.newCount} 封新邮件"),
                        style = MaterialTheme.typography.labelMedium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        modifier = Modifier.padding(vertical = 4.dp),
                    )
                }
                items(view.items, key = { it.id }) { item ->
                    AppCard(onClick = { model.openReader(item.message) }) {
                        Row(Modifier.padding(14.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                            Column(
                                Modifier.weight(1f),
                                verticalArrangement = Arrangement.spacedBy(4.dp),
                            ) {
                                Text(
                                    item.message.from?.displayName ?: tr(chinese, "Unknown sender", "未知发件人"),
                                    style = MaterialTheme.typography.labelLarge,
                                    fontWeight = FontWeight.SemiBold,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                )
                                Text(
                                    item.message.displaySubject,
                                    style = MaterialTheme.typography.bodyMedium,
                                    maxLines = 2,
                                    overflow = TextOverflow.Ellipsis,
                                )
                                if (item.message.displaySnippet.isNotBlank()) {
                                    Text(
                                        item.message.displaySnippet,
                                        style = MaterialTheme.typography.bodySmall,
                                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                                        maxLines = 2,
                                        overflow = TextOverflow.Ellipsis,
                                    )
                                }
                            }
                            IconButton(onClick = { model.boardComplete(board.id, item.message) }) {
                                Icon(
                                    Icons.Default.CheckCircle,
                                    contentDescription = tr(chinese, "Complete in board", "在板块中完成"),
                                    tint = MaterialTheme.colorScheme.primary,
                                )
                            }
                        }
                    }
                }
            }
        }
    }
}

private fun viewTitle(view: MailView, chinese: Boolean): String = when (view) {
    MailView.INBOX -> tr(chinese, "Inbox", "收件箱")
    MailView.UNREAD -> tr(chinese, "Unread", "未读")
    MailView.FLAGGED -> tr(chinese, "Flagged", "已标记")
    MailView.DRAFTS -> tr(chinese, "Drafts", "草稿")
    MailView.SENT -> tr(chinese, "Sent", "已发送")
    MailView.COMPLETED -> tr(chinese, "Completed", "已完成")
    MailView.ARCHIVED -> tr(chinese, "Archived", "已归档")
}

private fun emptyTitle(view: MailView, chinese: Boolean): String = when (view) {
    MailView.DRAFTS -> tr(chinese, "No drafts", "没有草稿")
    MailView.SENT -> tr(chinese, "No sent mail", "没有已发送邮件")
    else -> tr(chinese, "No mail here", "这里没有邮件")
}

internal fun boardTitle(board: BoardDefinition?, chinese: Boolean): String {
    if (board == null) return ""
    return when (board.id) {
        "important" -> tr(chinese, "Important", "重要")
        "pending" -> tr(chinese, "Needs reply", "待回复")
        "verification" -> tr(chinese, "Verification codes", "验证码")
        else -> board.title
    }
}

