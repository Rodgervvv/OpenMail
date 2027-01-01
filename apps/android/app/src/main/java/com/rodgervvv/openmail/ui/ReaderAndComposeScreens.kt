package com.rodgervvv.openmail.ui

import android.content.ClipData
import android.text.method.LinkMovementMethod
import android.widget.TextView
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.automirrored.filled.Reply
import androidx.compose.material.icons.automirrored.filled.Send
import androidx.compose.material.icons.filled.Archive
import androidx.compose.material.icons.filled.AutoAwesome
import androidx.compose.material.icons.filled.Check
import androidx.compose.material.icons.filled.CheckCircle
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.ContentCopy
import androidx.compose.material.icons.filled.Delete
import androidx.compose.material.icons.filled.Flag
import androidx.compose.material.icons.filled.Key
import androidx.compose.material.icons.filled.MarkEmailRead
import androidx.compose.material.icons.filled.MarkEmailUnread
import androidx.compose.material.icons.filled.MoreVert
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material.icons.filled.Warning
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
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
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.core.text.HtmlCompat
import com.rodgervvv.openmail.domain.MailBody
import com.rodgervvv.openmail.domain.MailMessage
import com.rodgervvv.openmail.mail.MimeParser
import kotlinx.coroutines.delay

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun ReaderScreen(model: MailViewModel, state: MailUiState, chinese: Boolean) {
    val reader = state.reader ?: return
    val message = reader.message
    val clipboard = LocalContext.current.getSystemService(android.content.ClipboardManager::class.java)
    var copied by remember(message.id) { mutableStateOf(false) }
    var moreOpen by remember { mutableStateOf(false) }
    LaunchedEffect(copied) {
        if (copied) {
            delay(1500)
            copied = false
        }
    }
    Scaffold(
        topBar = {
            TopAppBar(
                title = {
                    Text(
                        message.displaySubject,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                },
                navigationIcon = {
                    IconButton(onClick = model::closeReader) {
                        Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = tr(chinese, "Back", "返回"))
                    }
                },
            )
        },
        bottomBar = {
            Surface(tonalElevation = 3.dp) {
                Row(
                    modifier = Modifier.fillMaxWidth().padding(horizontal = 8.dp, vertical = 5.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.SpaceEvenly,
                ) {
                    ReaderAction(
                        icon = if (message.seen) Icons.Default.MarkEmailUnread else Icons.Default.MarkEmailRead,
                        label = if (message.seen) tr(chinese, "Mark unread", "标为未读") else tr(chinese, "Mark read", "标为已读"),
                        onClick = { model.markSeen(message, !message.seen) },
                    )
                    ReaderAction(
                        icon = Icons.Default.Flag,
                        label = if (message.flagged) tr(chinese, "Remove flag", "取消标记") else tr(chinese, "Flag", "标记"),
                        tint = if (message.flagged) Color(0xFFD97706) else null,
                        onClick = { model.flag(message, !message.flagged) },
                    )
                    ReaderAction(
                        icon = Icons.Default.CheckCircle,
                        label = tr(chinese, "Complete", "完成"),
                        onClick = { model.complete(message, true) },
                    )
                    ReaderAction(
                        icon = Icons.Default.Archive,
                        label = tr(chinese, "Archive", "归档"),
                        onClick = { model.archive(message, true) },
                    )
                    ReaderAction(
                        icon = Icons.AutoMirrored.Filled.Reply,
                        label = tr(chinese, "Reply", "回复"),
                        onClick = { model.reply(message) },
                    )
                    Box {
                        ReaderAction(
                            icon = Icons.Default.MoreVert,
                            label = tr(chinese, "More", "更多"),
                            onClick = { moreOpen = true },
                        )
                        DropdownMenu(expanded = moreOpen, onDismissRequest = { moreOpen = false }) {
                            DropdownMenuItem(
                                text = { Text(tr(chinese, "Reply all", "全部回复")) },
                                onClick = {
                                    moreOpen = false
                                    model.reply(message, all = true)
                                },
                            )
                            DropdownMenuItem(
                                text = { Text(tr(chinese, "Summarize", "AI 摘要")) },
                                onClick = {
                                    moreOpen = false
                                    model.summarize(message)
                                },
                            )
                            DropdownMenuItem(
                                text = { Text(tr(chinese, "Classify with AI", "AI 分类")) },
                                onClick = {
                                    moreOpen = false
                                    model.classify(message)
                                },
                            )
                        }
                    }
                }
            }
        },
    ) { padding ->
        Column(
            modifier = Modifier
                .padding(padding)
                .fillMaxSize()
                .verticalScroll(rememberScrollState())
                .padding(horizontal = 18.dp, vertical = 14.dp),
            verticalArrangement = Arrangement.spacedBy(16.dp),
        ) {
            ReaderHeader(message, chinese)
            message.verificationCode?.let { code ->
                VerificationCard(code, message.verificationPlatform, copied, chinese) {
                    clipboard.setPrimaryClip(ClipData.newPlainText("verification code", code))
                    copied = true
                }
            }
            val summary = reader.summary ?: message.aiSummary
            if (!summary.isNullOrBlank()) {
                Surface(
                    shape = RoundedCornerShape(16.dp),
                    color = MaterialTheme.colorScheme.surfaceVariant,
                ) {
                    Column(Modifier.fillMaxWidth().padding(14.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                            Icon(
                                Icons.Default.AutoAwesome,
                                contentDescription = null,
                                tint = MaterialTheme.colorScheme.primary,
                                modifier = Modifier.size(17.dp),
                            )
                            Text(
                                tr(chinese, "AI summary", "AI 摘要"),
                                style = MaterialTheme.typography.labelMedium,
                                color = MaterialTheme.colorScheme.primary,
                                fontWeight = FontWeight.SemiBold,
                            )
                        }
                        Text(summary, style = MaterialTheme.typography.bodyMedium)
                    }
                }
            }
            androidx.compose.material3.HorizontalDivider()
            when {
                reader.loading -> Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    CircularProgressIndicator(Modifier.size(22.dp), strokeWidth = 2.dp)
                    Text(tr(chinese, "Loading message…", "正在加载邮件…"), color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
                reader.error != null -> Surface(
                    shape = RoundedCornerShape(14.dp),
                    color = MaterialTheme.colorScheme.error.copy(alpha = 0.10f),
                ) {
                    Column(Modifier.fillMaxWidth().padding(14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            Icon(Icons.Default.Warning, contentDescription = null, tint = MaterialTheme.colorScheme.error)
                            Text(
                                tr(chinese, "Message body could not be loaded", "邮件正文加载失败"),
                                fontWeight = FontWeight.SemiBold,
                            )
                        }
                        Text(reader.error, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        OutlinedButton(onClick = model::retryReader, shape = RoundedCornerShape(10.dp)) {
                            Text(tr(chinese, "Retry", "重试"))
                        }
                    }
                }
                reader.body != null -> ReaderBody(reader.body, message, chinese)
                else -> Text(tr(chinese, "Empty message", "空邮件"), color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
        }
    }
}

@Composable
private fun ReaderAction(
    icon: ImageVector,
    label: String,
    onClick: () -> Unit,
    tint: Color? = null,
) {
    IconButton(onClick = onClick) {
        Icon(icon, contentDescription = label, tint = tint ?: MaterialTheme.colorScheme.onSurfaceVariant)
    }
}

@Composable
private fun ReaderHeader(message: MailMessage, chinese: Boolean) {
    Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
        Text(message.displaySubject, style = MaterialTheme.typography.headlineSmall, fontWeight = FontWeight.Bold)
        val sender = message.from?.displayName ?: tr(chinese, "Unknown sender", "未知发件人")
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
            Box(
                Modifier
                    .size(42.dp)
                    .background(MaterialTheme.colorScheme.primaryContainer, CircleShape),
                contentAlignment = Alignment.Center,
            ) {
                Text(initials(sender), color = MaterialTheme.colorScheme.primary, fontWeight = FontWeight.Bold)
            }
            Column(Modifier.weight(1f)) {
                Text(sender, style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.SemiBold)
                if (!message.from?.address.isNullOrBlank() && message.from?.address != message.from?.name) {
                    Text(message.from?.address.orEmpty(), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
                Text(formatTimestamp(message.dateMs), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
        }
        if (message.to.isNotEmpty()) {
            RecipientLine(tr(chinese, "To", "收件人"), message.to.joinToString(", ") { it.address })
        }
        if (message.cc.isNotEmpty()) {
            RecipientLine(tr(chinese, "Cc", "抄送"), message.cc.joinToString(", ") { it.address })
        }
    }
}

@Composable
private fun RecipientLine(label: String, value: String) {
    Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
        Text(label, style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant, fontWeight = FontWeight.SemiBold)
        Text(value, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 2, overflow = TextOverflow.Ellipsis)
    }
}

@Composable
private fun VerificationCard(
    code: String,
    platform: String?,
    copied: Boolean,
    chinese: Boolean,
    onCopy: () -> Unit,
) {
    Surface(
        shape = RoundedCornerShape(16.dp),
        color = MaterialTheme.colorScheme.primaryContainer.copy(alpha = 0.75f),
    ) {
        Row(
            modifier = Modifier.fillMaxWidth().padding(14.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Icon(Icons.Default.Key, contentDescription = null, tint = MaterialTheme.colorScheme.primary)
            Column(Modifier.weight(1f)) {
                Text(code, style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.Bold)
                if (!platform.isNullOrBlank()) {
                    Text(platform, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
            }
            FilledTonalButton(onClick = onCopy, shape = RoundedCornerShape(10.dp)) {
                Icon(
                    if (copied) Icons.Default.Check else Icons.Default.ContentCopy,
                    contentDescription = null,
                    modifier = Modifier.size(16.dp),
                )
                Spacer(Modifier.size(5.dp))
                Text(if (copied) tr(chinese, "Copied", "已复制") else tr(chinese, "Copy", "复制"))
            }
        }
    }
}

@Composable
private fun ReaderBody(body: MailBody, message: MailMessage, chinese: Boolean) {
    Column(verticalArrangement = Arrangement.spacedBy(14.dp)) {
        val html = body.html?.takeIf { it.isNotBlank() }
        val plain = body.text?.takeIf { it.isNotBlank() }
        when {
            html != null -> SafeHtmlView(MimeParser.sanitizeHTML(html, allowRemoteImages = false))
            plain != null -> Text(plain, style = MaterialTheme.typography.bodyLarge)
            else -> Text(
                tr(chinese, "This message has no text body.", "此邮件没有文本正文。"),
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
        if (!body.attachments.isEmpty() || message.hasAttachments) {
            Surface(shape = RoundedCornerShape(14.dp), color = MaterialTheme.colorScheme.surfaceVariant) {
                Column(Modifier.fillMaxWidth().padding(14.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    Text(
                        tr(chinese, "Attachments", "附件"),
                        style = MaterialTheme.typography.labelLarge,
                        fontWeight = FontWeight.SemiBold,
                    )
                    if (body.attachments.isEmpty()) {
                        Text(
                            tr(chinese, "This message includes one or more attachments.", "此邮件包含附件。"),
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    } else {
                        body.attachments.forEach { attachment ->
                            Text("• $attachment", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun SafeHtmlView(html: String) {
    val textColor = MaterialTheme.colorScheme.onSurface.toArgb()
    AndroidView(
        modifier = Modifier.fillMaxWidth(),
        update = { view ->
            view.text = HtmlCompat.fromHtml(
                "<style>body{line-height:1.45;overflow-wrap:anywhere}img{max-width:100%;height:auto}table{max-width:100%;border-collapse:collapse}a{color:#2563eb}</style>$html",
                HtmlCompat.FROM_HTML_MODE_LEGACY,
            )
        },
        factory = { context ->
            TextView(context).apply {
                setTextIsSelectable(true)
                movementMethod = LinkMovementMethod.getInstance()
                setTextColor(textColor)
                textSize = 16f
                setLineSpacing(0f, 1.25f)
                setBackgroundColor(android.graphics.Color.TRANSPARENT)
            }
        },
    )
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun ComposeScreen(model: MailViewModel, state: MailUiState, chinese: Boolean) {
    val draft = state.editor ?: return
    var confirmDiscard by remember(draft.id) { mutableStateOf(false) }
    val editable = draft.status == "draft" && !state.busy
    val toValue = draft.toInput ?: draft.to.joinToString(", ") { it.formatted }
    val ccValue = draft.ccInput ?: draft.cc.joinToString(", ") { it.formatted }
    Scaffold(
        topBar = {
            TopAppBar(
                title = {
                    Text(
                        if (draft.inReplyToMessageId != null) tr(chinese, "Reply", "回复")
                        else tr(chinese, "New Message", "新邮件"),
                    )
                },
                navigationIcon = {
                    IconButton(onClick = model::closeDraft, enabled = !state.busy) {
                        Icon(Icons.Default.Close, contentDescription = tr(chinese, "Close", "关闭"))
                    }
                },
                actions = {
                    if (draft.status == "draft") {
                        IconButton(onClick = { confirmDiscard = true }, enabled = !state.busy) {
                            Icon(Icons.Default.Delete, contentDescription = tr(chinese, "Discard draft", "丢弃草稿"))
                        }
                    }
                    TextButton(
                        onClick = model::sendDraft,
                        enabled = editable && state.accounts.isNotEmpty() && toValue.isNotBlank(),
                    ) {
                        Icon(Icons.AutoMirrored.Filled.Send, contentDescription = null, modifier = Modifier.size(17.dp))
                        Spacer(Modifier.size(4.dp))
                        Text(tr(chinese, "Send", "发送"), fontWeight = FontWeight.SemiBold)
                    }
                },
            )
        },
    ) { padding ->
        Column(
            modifier = Modifier
                .padding(padding)
                .fillMaxSize()
                .imePadding()
                .verticalScroll(rememberScrollState())
                .padding(horizontal = 16.dp, vertical = 10.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            if (draft.status == "unknown") {
                Surface(shape = RoundedCornerShape(14.dp), color = Color(0xFFFFF3D6)) {
                    Row(Modifier.fillMaxWidth().padding(12.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        Icon(Icons.Default.Warning, contentDescription = null, tint = Color(0xFFB45309))
                        Text(
                            tr(
                                chinese,
                                "The server may have accepted this message. Check Sent before trying again.",
                                "服务器可能已接收此邮件。重试前请先检查“已发送”。",
                            ),
                            style = MaterialTheme.typography.bodySmall,
                            color = Color(0xFF7C2D12),
                        )
                    }
                }
            }
            val accountOptions = state.accounts.map { it.id to "${it.title} <${it.email}>" }
            DropdownField(
                label = tr(chinese, "From", "发件账号"),
                value = draft.accountId,
                options = accountOptions,
                onSelected = { accountId -> model.editDraft { it.copy(accountId = accountId) } },
                enabled = editable,
            )
            TextInput(
                label = tr(chinese, "To", "收件人"),
                value = toValue,
                onValueChange = { value -> model.editDraft { it.copy(toInput = value) } },
                enabled = editable,
                keyboardType = KeyboardType.Email,
                supportingText = tr(chinese, "Separate multiple addresses with commas.", "多个地址请用逗号分隔。"),
            )
            TextInput(
                label = tr(chinese, "Cc", "抄送"),
                value = ccValue,
                onValueChange = { value -> model.editDraft { it.copy(ccInput = value) } },
                enabled = editable,
                keyboardType = KeyboardType.Email,
            )
            TextInput(
                label = tr(chinese, "Subject", "主题"),
                value = draft.subject,
                onValueChange = { value -> model.editDraft { it.copy(subject = value) } },
                enabled = editable,
            )
            TextInput(
                label = tr(chinese, "Message", "正文"),
                value = draft.bodyText,
                onValueChange = { value -> model.editDraft { it.copy(bodyText = value) } },
                enabled = editable,
                singleLine = false,
                minLines = 8,
                modifier = Modifier.height(260.dp),
            )
            if (state.ai.enabled) {
                Text(
                    tr(chinese, "AI writing tools", "AI 写作工具"),
                    style = MaterialTheme.typography.labelLarge,
                    color = MaterialTheme.colorScheme.primary,
                    fontWeight = FontWeight.SemiBold,
                )
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    OutlinedButton(
                        onClick = { model.rewriteDraft("Write a concise, clear email body based on the current subject and text.") },
                        enabled = editable,
                        modifier = Modifier.weight(1f),
                    ) { Text(tr(chinese, "Draft", "起草")) }
                    OutlinedButton(
                        onClick = { model.rewriteDraft("Proofread the draft and preserve its meaning.") },
                        enabled = editable,
                        modifier = Modifier.weight(1f),
                    ) { Text(tr(chinese, "Proofread", "校对")) }
                }
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    OutlinedButton(
                        onClick = { model.rewriteDraft("Make the draft shorter without losing important details.") },
                        enabled = editable,
                        modifier = Modifier.weight(1f),
                    ) { Text(tr(chinese, "Shorter", "缩短")) }
                    OutlinedButton(
                        onClick = { model.rewriteDraft("Rewrite the draft in a clear, professional tone.") },
                        enabled = editable,
                        modifier = Modifier.weight(1f),
                    ) { Text(tr(chinese, "Formal", "正式")) }
                }
            }
            if (draft.status != "draft") {
                Text(
                    if (draft.status == "sending") {
                        tr(chinese, "This message is being sent.", "此邮件正在发送。")
                    } else {
                        tr(chinese, "This message cannot be sent again until its status is confirmed.", "在状态确认前，此邮件无法再次发送。")
                    },
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.error,
                )
            }
            Text(
                tr(
                    chinese,
                    "Drafts are saved on this device. Sending uses the selected account's SMTP server.",
                    "草稿保存在此设备上。发送邮件使用所选账号的 SMTP 服务器。",
                ),
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.padding(bottom = 20.dp),
            )
        }
    }
    if (confirmDiscard) {
        AlertDialog(
            onDismissRequest = { confirmDiscard = false },
            title = { Text(tr(chinese, "Discard this draft?", "丢弃此草稿？")) },
            text = { Text(tr(chinese, "The draft on this device will be deleted.", "此设备上的草稿将被删除。")) },
            confirmButton = {
                TextButton(
                    onClick = {
                        confirmDiscard = false
                        model.discardDraft()
                    },
                ) { Text(tr(chinese, "Discard", "丢弃"), color = MaterialTheme.colorScheme.error) }
            },
            dismissButton = {
                TextButton(onClick = { confirmDiscard = false }) { Text(tr(chinese, "Cancel", "取消")) }
            },
        )
    }
}
