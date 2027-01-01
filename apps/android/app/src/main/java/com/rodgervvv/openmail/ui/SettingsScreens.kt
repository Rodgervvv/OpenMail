package com.rodgervvv.openmail.ui

import android.Manifest
import android.content.pm.PackageManager
import android.os.Build
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.AutoAwesome
import androidx.compose.material.icons.filled.Category
import androidx.compose.material.icons.filled.ChevronRight
import androidx.compose.material.icons.filled.Dashboard
import androidx.compose.material.icons.filled.Delete
import androidx.compose.material.icons.filled.Lock
import androidx.compose.material.icons.filled.MailOutline
import androidx.compose.material.icons.filled.Notifications
import androidx.compose.material.icons.filled.Person
import androidx.compose.material.icons.filled.Settings
import androidx.compose.material.icons.filled.Sync
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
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
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.core.content.ContextCompat
import com.rodgervvv.openmail.BuildConfig
import com.rodgervvv.openmail.domain.AccountDraft
import com.rodgervvv.openmail.domain.AiApiProtocol
import com.rodgervvv.openmail.domain.AiConfig
import com.rodgervvv.openmail.domain.AppLanguage
import com.rodgervvv.openmail.domain.Contracts
import com.rodgervvv.openmail.domain.MailAccount
import com.rodgervvv.openmail.domain.MailCategory
import com.rodgervvv.openmail.domain.MailEncryption
import com.rodgervvv.openmail.domain.MailProvider
import com.rodgervvv.openmail.domain.ThemeChoice
import com.rodgervvv.openmail.domain.WebDavConfig
import java.util.Locale

@Composable
private fun LinkCard(
    icon: ImageVector,
    title: String,
    subtitle: String,
    onClick: () -> Unit,
    tint: Color = MaterialTheme.colorScheme.primary,
) {
    AppCard(onClick = onClick) {
        Row(
            modifier = Modifier.fillMaxWidth().padding(14.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Box(
                Modifier
                    .size(36.dp)
                    .background(tint.copy(alpha = 0.12f), RoundedCornerShape(10.dp)),
                contentAlignment = Alignment.Center,
            ) {
                Icon(icon, contentDescription = null, tint = tint, modifier = Modifier.size(20.dp))
            }
            Column(Modifier.weight(1f)) {
                Text(title, style = MaterialTheme.typography.bodyLarge, fontWeight = FontWeight.Medium)
                if (subtitle.isNotBlank()) {
                    Text(
                        subtitle,
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
            }
            Icon(Icons.Default.ChevronRight, contentDescription = null, tint = MaterialTheme.colorScheme.onSurfaceVariant)
        }
    }
}

@Composable
private fun AccountCard(account: MailAccount, chinese: Boolean, onClick: () -> Unit) {
    AppCard(onClick = onClick) {
        Row(
            modifier = Modifier.fillMaxWidth().padding(14.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Box(
                Modifier
                    .size(38.dp)
                    .background(MaterialTheme.colorScheme.primaryContainer, RoundedCornerShape(10.dp)),
                contentAlignment = Alignment.Center,
            ) {
                Text(
                    account.title.take(1).uppercase(),
                    color = MaterialTheme.colorScheme.primary,
                    fontWeight = FontWeight.Bold,
                )
            }
            Column(Modifier.weight(1f)) {
                Text(account.title, style = MaterialTheme.typography.bodyLarge, fontWeight = FontWeight.Medium)
                Text(account.email, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
            Text(tr(chinese, "Manage", "管理"), style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            Icon(Icons.Default.ChevronRight, contentDescription = null, tint = MaterialTheme.colorScheme.onSurfaceVariant)
        }
    }
}

@Composable
internal fun SettingsTab(
    model: MailViewModel,
    state: MailUiState,
    chinese: Boolean,
    padding: PaddingValues,
    onAddAccount: () -> Unit,
    onAccount: (String) -> Unit,
    onAi: () -> Unit,
    onBoardSettings: () -> Unit,
    onWebDav: () -> Unit,
) {
    val context = LocalContext.current
    val permissionLauncher = rememberLauncherForActivityResult(
        ActivityResultContracts.RequestPermission(),
    ) { granted -> model.notificationPermission(granted) }
    LazyColumn(
        modifier = Modifier.padding(padding).fillMaxSize(),
        contentPadding = PaddingValues(14.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        item(key = "accounts-title") { SectionTitle(tr(chinese, "Mail accounts", "邮箱账号")) }
        if (state.accounts.isEmpty()) {
            item(key = "accounts-empty") {
                AppCard {
                    Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                        Text(
                            tr(chinese, "Add a mail account to start syncing.", "添加邮箱账号后即可开始收取邮件。"),
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                        Button(onClick = onAddAccount, shape = RoundedCornerShape(12.dp)) {
                            Text(tr(chinese, "Add mail account", "添加邮箱账号"))
                        }
                    }
                }
            }
        } else {
            items(state.accounts, key = { it.id }) { account ->
                AccountCard(account, chinese) { onAccount(account.id) }
            }
            item(key = "accounts-add") {
                OutlinedButton(
                    onClick = onAddAccount,
                    modifier = Modifier.fillMaxWidth(),
                    shape = RoundedCornerShape(12.dp),
                ) {
                    Text(tr(chinese, "Add mail account", "添加邮箱账号"))
                }
            }
        }

        item(key = "intelligence-title") { SectionTitle(tr(chinese, "Intelligence", "智能功能")) }
        item(key = "ai") {
            LinkCard(
                icon = Icons.Default.AutoAwesome,
                title = tr(chinese, "AI assistant", "AI 助手"),
                subtitle = if (state.ai.enabled) "${state.ai.apiProtocol.title} · ${state.ai.model}" else tr(chinese, "Off", "未启用"),
                onClick = onAi,
                tint = Color(0xFF7C3AED),
            )
        }
        item(key = "boards") {
            LinkCard(
                icon = Icons.Default.Dashboard,
                title = tr(chinese, "Smart boards and categories", "智能板块与分类"),
                subtitle = tr(
                    chinese,
                    "${state.boards.count { it.enabled }} enabled · ${state.categories.size} categories",
                    "已启用 ${state.boards.count { it.enabled }} 个 · ${state.categories.size} 个分类",
                ),
                onClick = onBoardSettings,
                tint = Color(0xFF2563EB),
            )
        }

        item(key = "devices-title") { SectionTitle(tr(chinese, "Devices", "设备")) }
        item(key = "webdav") {
            LinkCard(
                icon = Icons.Default.Sync,
                title = tr(chinese, "Cross-device sync", "跨设备同步"),
                subtitle = if (state.webDav.enabled) tr(chinese, "WebDAV enabled", "WebDAV 已启用") else tr(chinese, "Not configured", "未配置"),
                onClick = onWebDav,
                tint = Color(0xFF059669),
            )
        }

        item(key = "appearance-title") { SectionTitle(tr(chinese, "Appearance", "外观")) }
        item(key = "appearance") {
            AppCard {
                Column(Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    Text(tr(chinese, "Language", "语言"), style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        ChoiceChip(
                            label = "English",
                            selected = state.language == AppLanguage.ENGLISH,
                            onClick = { model.linkSetting("language", AppLanguage.ENGLISH.wire) },
                        )
                        ChoiceChip(
                            label = "中文",
                            selected = state.language == AppLanguage.CHINESE,
                            onClick = { model.linkSetting("language", AppLanguage.CHINESE.wire) },
                        )
                    }
                    androidx.compose.material3.HorizontalDivider()
                    Text(tr(chinese, "Theme", "主题"), style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        ChoiceChip(tr(chinese, "System", "跟随系统"), state.theme == ThemeChoice.SYSTEM, { model.linkSetting("theme", ThemeChoice.SYSTEM.wire) })
                        ChoiceChip(tr(chinese, "Light", "浅色"), state.theme == ThemeChoice.LIGHT, { model.linkSetting("theme", ThemeChoice.LIGHT.wire) })
                        ChoiceChip(tr(chinese, "Dark", "深色"), state.theme == ThemeChoice.DARK, { model.linkSetting("theme", ThemeChoice.DARK.wire) })
                    }
                }
            }
        }

        item(key = "privacy-title") { SectionTitle(tr(chinese, "Privacy and storage", "隐私与存储")) }
        item(key = "privacy") {
            AppCard {
                Column(Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                        Icon(Icons.Default.Notifications, contentDescription = null, tint = MaterialTheme.colorScheme.primary)
                        ToggleRow(
                            title = tr(chinese, "Notify me when new mail arrives", "新邮件到达时通知我"),
                            checked = state.notifications,
                            onCheckedChange = { enabled ->
                                if (!enabled) {
                                    model.notificationPermission(false)
                                } else if (
                                    Build.VERSION.SDK_INT >= 33 &&
                                    ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
                                ) {
                                    permissionLauncher.launch(Manifest.permission.POST_NOTIFICATIONS)
                                } else {
                                    model.notificationPermission(true)
                                }
                            },
                            modifier = Modifier.weight(1f),
                        )
                    }
                    androidx.compose.material3.HorizontalDivider()
                    Text(
                        tr(
                            chinese,
                            "Mail cache stays in this app's protected storage. Remote HTML content is blocked by default; scripts and event handlers are removed.",
                            "邮件缓存保存在应用受保护的存储中。默认阻止远程 HTML 内容，并移除脚本和事件处理器。",
                        ),
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
            }
        }

        item(key = "about-title") { SectionTitle(tr(chinese, "About", "关于")) }
        item(key = "about") {
            AppCard {
                Column(Modifier.padding(14.dp)) {
                    InfoRow(tr(chinese, "App", "应用"), "OpenMail Mobile")
                    InfoRow(tr(chinese, "Version", "版本"), "${BuildConfig.VERSION_NAME} (${BuildConfig.VERSION_CODE})")
                    InfoRow(tr(chinese, "Shared contracts", "共享契约"), "OMSYNC1")
                    Text(
                        tr(
                            chinese,
                            "Native Android client using IMAP, SMTP, local SQLite, Keystore-backed secrets, and the same provider, message, and smart-board contracts as OpenMail desktop.",
                            "原生 Android 客户端，使用 IMAP、SMTP、本地 SQLite、Keystore 密钥保护，并与 OpenMail 桌面端共享服务商、文案和智能板块契约。",
                        ),
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        modifier = Modifier.padding(top = 6.dp),
                    )
                }
            }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun AddAccountScreen(
    model: MailViewModel,
    state: MailUiState,
    chinese: Boolean,
    onBack: () -> Unit,
) {
    val uriHandler = LocalUriHandler.current
    var providerId by remember { mutableStateOf("custom") }
    var email by remember { mutableStateOf("") }
    var displayName by remember { mutableStateOf("") }
    var username by remember { mutableStateOf("") }
    var password by remember { mutableStateOf("") }
    var imapHost by remember { mutableStateOf("") }
    var imapPort by remember { mutableStateOf("993") }
    var imapEncryption by remember { mutableStateOf(MailEncryption.SSL) }
    var smtpHost by remember { mutableStateOf("") }
    var smtpPort by remember { mutableStateOf("465") }
    var smtpEncryption by remember { mutableStateOf(MailEncryption.SSL) }
    var showAdvanced by remember { mutableStateOf(false) }
    var editedProvider by remember { mutableStateOf(false) }
    var inlineError by remember { mutableStateOf<String?>(null) }

    fun applyProvider(id: String) {
        val preset = model.providers.preset(id)
        if (id == "custom") {
            imapHost = ""
            imapPort = "993"
            imapEncryption = MailEncryption.SSL
            smtpHost = ""
            smtpPort = "465"
            smtpEncryption = MailEncryption.SSL
            return
        }
        preset?.imap?.let {
            imapHost = it.host
            imapPort = it.port.toString()
            imapEncryption = it.encryption
        }
        preset?.smtp?.let {
            smtpHost = it.host
            smtpPort = it.port.toString()
            smtpEncryption = it.encryption
        }
    }

    val providerOptions = buildList {
        add("custom" to tr(chinese, "Custom IMAP / SMTP", "自定义 IMAP / SMTP"))
        model.providers.presets.forEach { preset ->
            add(preset.id to providerLabel(preset, chinese))
        }
    }
    val selectedProvider = model.providers.preset(providerId)
    Scaffold(
        topBar = {
            TopAppBar(
                title = { Text(tr(chinese, "Add mail account", "添加邮箱账号")) },
                navigationIcon = {
                    IconButton(onClick = onBack, enabled = !state.busy) {
                        Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = tr(chinese, "Back", "返回"))
                    }
                },
            )
        },
    ) { padding ->
        Column(
            modifier = Modifier
                .padding(padding)
                .fillMaxSize()
                .verticalScroll(rememberScrollState())
                .padding(horizontal = 16.dp, vertical = 12.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            AppCard {
                Column(Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    SectionTitle(tr(chinese, "Provider", "服务商"))
                    DropdownField(
                        label = tr(chinese, "Mail provider", "邮箱服务商"),
                        value = providerId,
                        options = providerOptions,
                        onSelected = { id ->
                            editedProvider = true
                            providerId = id
                            applyProvider(id)
                        },
                        enabled = !state.busy,
                    )
                    selectedProvider?.helpKey?.let { key ->
                        Text(
                            Contracts.shared.messages.text(key, chinese, key),
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                    selectedProvider?.helpUrl?.takeIf { it.startsWith("https://") }?.let { url ->
                        TextButton(onClick = { uriHandler.openUri(url) }) {
                            Text(tr(chinese, "Open provider password settings", "打开服务商密码设置"))
                        }
                    }
                }
            }
            AppCard {
                Column(Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    SectionTitle(tr(chinese, "Account", "账号"))
                    TextInput(
                        label = tr(chinese, "Email address", "邮箱地址"),
                        value = email,
                        onValueChange = { value ->
                            email = value
                            if (!editedProvider) {
                                model.providers.detect(value)?.let { detected ->
                                    providerId = detected.id
                                    applyProvider(detected.id)
                                }
                            }
                        },
                        enabled = !state.busy,
                        keyboardType = KeyboardType.Email,
                    )
                    TextInput(
                        label = tr(chinese, "Display name", "显示名称"),
                        value = displayName,
                        onValueChange = { displayName = it },
                        enabled = !state.busy,
                    )
                    TextInput(
                        label = tr(chinese, "Username", "用户名"),
                        value = username,
                        onValueChange = { username = it },
                        enabled = !state.busy,
                        supportingText = tr(chinese, "Leave blank to use the email address.", "留空则使用邮箱地址。"),
                    )
                    TextInput(
                        label = tr(chinese, "App password", "应用专用密码"),
                        value = password,
                        onValueChange = { password = it },
                        enabled = !state.busy,
                        keyboardType = KeyboardType.Password,
                        isPassword = true,
                    )
                }
            }
            AppCard {
                Column(Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    SectionTitle(tr(chinese, "Servers", "服务器"))
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Column(Modifier.weight(1f)) {
                            Text(tr(chinese, "Advanced server settings", "高级服务器设置"))
                            Text(
                                tr(chinese, "TLS is required for incoming and outgoing mail.", "收发邮件必须使用 TLS 加密连接。"),
                                style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                        }
                        androidx.compose.material3.Switch(
                            checked = showAdvanced,
                            onCheckedChange = { showAdvanced = it },
                            enabled = !state.busy,
                        )
                    }
                    if (showAdvanced) {
                        ServerFields(
                            title = tr(chinese, "Incoming · IMAP", "收件 · IMAP"),
                            host = imapHost,
                            onHost = { imapHost = it },
                            port = imapPort,
                            onPort = { imapPort = it.filter(Char::isDigit).take(5) },
                            encryption = imapEncryption,
                            onEncryption = { next ->
                                if (next == MailEncryption.STARTTLS && imapPort == "993") imapPort = "143"
                                if (next == MailEncryption.SSL && imapPort == "143") imapPort = "993"
                                imapEncryption = next
                            },
                            enabled = !state.busy,
                        )
                        androidx.compose.material3.HorizontalDivider()
                        ServerFields(
                            title = tr(chinese, "Outgoing · SMTP", "发件 · SMTP"),
                            host = smtpHost,
                            onHost = { smtpHost = it },
                            port = smtpPort,
                            onPort = { smtpPort = it.filter(Char::isDigit).take(5) },
                            encryption = smtpEncryption,
                            onEncryption = { next ->
                                if (next == MailEncryption.STARTTLS && smtpPort == "465") smtpPort = "587"
                                if (next == MailEncryption.SSL && smtpPort == "587") smtpPort = "465"
                                smtpEncryption = next
                            },
                            enabled = !state.busy,
                        )
                    } else {
                        InfoRow("IMAP", if (imapHost.isBlank()) "—" else "$imapHost:$imapPort · ${imapEncryption.title}")
                        InfoRow("SMTP", if (smtpHost.isBlank()) "—" else "$smtpHost:$smtpPort · ${smtpEncryption.title}")
                    }
                }
            }
            inlineError?.let {
                Text(it, color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodyMedium)
            }
            Button(
                onClick = {
                    inlineError = null
                    val trimmedEmail = email.trim()
                    val incomingPort = imapPort.toIntOrNull()
                    val outgoingPort = smtpPort.toIntOrNull()
                    when {
                        !trimmedEmail.contains('@') ->
                            inlineError = tr(chinese, "Enter a valid email address.", "请输入有效的邮箱地址。")
                        password.isEmpty() ->
                            inlineError = tr(chinese, "Enter the account password or app password.", "请输入邮箱密码或应用专用密码。")
                        imapHost.isBlank() || smtpHost.isBlank() ->
                            inlineError = tr(chinese, "Incoming and outgoing server hostnames are required.", "请填写收件和发件服务器地址。")
                        incomingPort == null || incomingPort !in 1..65535 || outgoingPort == null || outgoingPort !in 1..65535 ->
                            inlineError = tr(chinese, "Check the server ports.", "请检查服务器端口。")
                        else -> model.saveAccount(
                            AccountDraft(
                                displayName = displayName.trim(),
                                email = trimmedEmail,
                                username = username.trim(),
                                providerId = providerId,
                                imap = com.rodgervvv.openmail.domain.ServerEndpoint(imapHost.trim(), incomingPort, imapEncryption),
                                smtp = com.rodgervvv.openmail.domain.ServerEndpoint(smtpHost.trim(), outgoingPort, smtpEncryption),
                                password = password,
                            ),
                            existingId = null,
                        ) { success ->
                            if (success) {
                                password = ""
                                onBack()
                            }
                        }
                    }
                },
                enabled = !state.busy,
                modifier = Modifier.fillMaxWidth(),
                shape = RoundedCornerShape(12.dp),
            ) {
                if (state.busy) {
                    CircularProgressIndicator(Modifier.size(18.dp), strokeWidth = 2.dp, color = MaterialTheme.colorScheme.onPrimary)
                    Spacer(Modifier.width(8.dp))
                    Text(tr(chinese, "Checking servers…", "正在检查服务器…"))
                } else {
                    Text(tr(chinese, "Add account", "添加账号"), fontWeight = FontWeight.SemiBold)
                }
            }
            Text(
                tr(
                    chinese,
                    "OpenMail verifies IMAP first, then SMTP, and only saves the account after both checks pass. The password is stored in Android Keystore-protected storage.",
                    "OpenMail 会先验证 IMAP，再验证 SMTP，两项都通过后才保存账号。密码保存在 Android Keystore 保护的存储中。",
                ),
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.padding(bottom = 20.dp),
            )
        }
    }
}

private fun providerLabel(provider: MailProvider, chinese: Boolean): String =
    Contracts.shared.messages.text(
        provider.labelKey,
        chinese,
        provider.id.replaceFirstChar { it.uppercase() },
    )

@Composable
private fun ServerFields(
    title: String,
    host: String,
    onHost: (String) -> Unit,
    port: String,
    onPort: (String) -> Unit,
    encryption: MailEncryption,
    onEncryption: (MailEncryption) -> Unit,
    enabled: Boolean,
) {
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Text(title, style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.SemiBold)
        TextInput(
            label = "Server hostname",
            value = host,
            onValueChange = onHost,
            enabled = enabled,
            keyboardType = KeyboardType.Uri,
        )
        Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            TextInput(
                label = "Port",
                value = port,
                onValueChange = onPort,
                enabled = enabled,
                keyboardType = KeyboardType.Number,
                modifier = Modifier.weight(1f),
            )
            DropdownField(
                label = "Encryption",
                value = encryption.wire,
                options = listOf(
                    MailEncryption.SSL.wire to "SSL/TLS",
                    MailEncryption.STARTTLS.wire to "STARTTLS",
                ),
                onSelected = { wire ->
                    val parsed = MailEncryption.parse(wire).takeIf { it != MailEncryption.NONE }
                    if (parsed != null) onEncryption(parsed)
                },
                enabled = enabled,
                modifier = Modifier.weight(1f),
            )
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun AccountDetailScreen(
    model: MailViewModel,
    state: MailUiState,
    accountId: String,
    chinese: Boolean,
    onBack: () -> Unit,
    onRemoved: () -> Unit,
) {
    val account = state.accounts.firstOrNull { it.id == accountId }
    var confirmRemove by remember { mutableStateOf(false) }
    var removeRequested by remember { mutableStateOf(false) }
    LaunchedEffect(state.accounts, removeRequested) {
        if (removeRequested && state.accounts.none { it.id == accountId }) onRemoved()
    }
    Scaffold(
        topBar = {
            TopAppBar(
                title = { Text(account?.title ?: tr(chinese, "Account", "账号"), maxLines = 1, overflow = TextOverflow.Ellipsis) },
                navigationIcon = {
                    IconButton(onClick = onBack) { Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = tr(chinese, "Back", "返回")) }
                },
            )
        },
    ) { padding ->
        if (account == null) {
            EmptyState(
                icon = Icons.Default.Person,
                title = tr(chinese, "Account unavailable", "账号不可用"),
                description = tr(chinese, "This account was removed.", "此账号已移除。"),
                modifier = Modifier.padding(padding),
            )
        } else {
            Column(
                modifier = Modifier.padding(padding).fillMaxSize().verticalScroll(rememberScrollState()).padding(14.dp),
                verticalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                AppCard {
                    Column(Modifier.padding(14.dp)) {
                        SectionTitle(tr(chinese, "Account", "账号"))
                        InfoRow(tr(chinese, "Name", "名称"), account.title)
                        InfoRow(tr(chinese, "Email", "邮箱"), account.email)
                        InfoRow(tr(chinese, "Username", "用户名"), account.loginUser)
                        InfoRow(tr(chinese, "Provider", "服务商"), account.providerId)
                    }
                }
                AppCard {
                    Column(Modifier.padding(14.dp)) {
                        SectionTitle(tr(chinese, "Incoming mail · IMAP", "收件 · IMAP"))
                        InfoRow(tr(chinese, "Server", "服务器"), account.imap.host)
                        InfoRow(tr(chinese, "Port", "端口"), account.imap.port.toString())
                        InfoRow(tr(chinese, "Security", "安全"), account.imap.encryption.title)
                    }
                }
                AppCard {
                    Column(Modifier.padding(14.dp)) {
                        SectionTitle(tr(chinese, "Outgoing mail · SMTP", "发件 · SMTP"))
                        InfoRow(tr(chinese, "Server", "服务器"), account.smtp.host)
                        InfoRow(tr(chinese, "Port", "端口"), account.smtp.port.toString())
                        InfoRow(tr(chinese, "Security", "安全"), account.smtp.encryption.title)
                    }
                }
                OutlinedButton(
                    onClick = { confirmRemove = true },
                    enabled = !state.busy,
                    modifier = Modifier.fillMaxWidth(),
                    shape = RoundedCornerShape(12.dp),
                ) {
                    Text(tr(chinese, "Remove account", "移除账号"), color = MaterialTheme.colorScheme.error)
                }
                Text(
                    tr(
                        chinese,
                        "Removing an account deletes its password and cached messages from this device. Mail on the server is not changed.",
                        "移除账号会删除此设备上的密码和邮件缓存，不会修改服务器上的邮件。",
                    ),
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier.padding(bottom = 18.dp),
                )
            }
        }
    }
    if (confirmRemove && account != null) {
        AlertDialog(
            onDismissRequest = { confirmRemove = false },
            title = { Text(tr(chinese, "Remove ${account.email}?", "移除 ${account.email}？")) },
            text = { Text(tr(chinese, "Cached messages and the saved password will be deleted from this device.", "此设备上的缓存邮件和已保存密码将被删除。")) },
            confirmButton = {
                TextButton(
                    onClick = {
                        confirmRemove = false
                        removeRequested = true
                        model.removeAccount(account.id)
                    },
                ) { Text(tr(chinese, "Remove account", "移除账号"), color = MaterialTheme.colorScheme.error) }
            },
            dismissButton = { TextButton(onClick = { confirmRemove = false }) { Text(tr(chinese, "Cancel", "取消")) } },
        )
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun AiSettingsScreen(
    model: MailViewModel,
    state: MailUiState,
    chinese: Boolean,
    onBack: () -> Unit,
) {
    var enabled by remember(state.ai) { mutableStateOf(state.ai.enabled) }
    var apiProtocol by remember(state.ai) { mutableStateOf(state.ai.apiProtocol) }
    var baseUrl by remember(state.ai) { mutableStateOf(state.ai.baseUrl) }
    var modelName by remember(state.ai) { mutableStateOf(state.ai.model) }
    var authMode by remember(state.ai) { mutableStateOf(state.ai.authMode) }
    var extraHeaders by remember(state.ai) { mutableStateOf(state.ai.extraHeaders) }
    var apiKey by remember { mutableStateOf("") }
    val config = AiConfig(
        enabled = enabled,
        apiProtocol = apiProtocol,
        baseUrl = baseUrl.trim(),
        model = modelName.trim(),
        authMode = authMode,
        extraHeaders = extraHeaders,
        listenOnly = state.ai.listenOnly,
    )
    Scaffold(
        topBar = {
            TopAppBar(
                title = { Text(tr(chinese, "AI assistant", "AI 助手")) },
                navigationIcon = {
                    IconButton(onClick = onBack) { Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = tr(chinese, "Back", "返回")) }
                },
            )
        },
    ) { padding ->
        Column(
            modifier = Modifier.padding(padding).fillMaxSize().verticalScroll(rememberScrollState()).padding(14.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            AppCard {
                Column(Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    ToggleRow(
                        title = tr(chinese, "Enable AI features", "启用 AI 功能"),
                        checked = enabled,
                        onCheckedChange = { enabled = it },
                    )
                    DropdownField(
                        label = tr(chinese, "Protocol", "协议"),
                        value = apiProtocol.wire,
                        options = AiApiProtocol.entries.map { it.wire to it.title },
                        onSelected = { apiProtocol = AiApiProtocol.parse(it) },
                    )
                    TextInput(
                        label = tr(chinese, "Base URL", "接口地址"),
                        value = baseUrl,
                        onValueChange = { baseUrl = it },
                        keyboardType = KeyboardType.Uri,
                    )
                    TextInput(
                        label = tr(chinese, "Model", "模型"),
                        value = modelName,
                        onValueChange = { modelName = it },
                    )
                    Text(
                        tr(
                            chinese,
                            "The endpoint must be compatible with the selected protocol. Requests leave only when you test, classify, summarize, or use AI writing tools.",
                            "接口需兼容所选协议。只有在你测试、分类、摘要或使用 AI 写作工具时才会发起请求。",
                        ),
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
            }
            AppCard {
                Column(Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    SectionTitle(tr(chinese, "Authentication", "认证"))
                    DropdownField(
                        label = tr(chinese, "Mode", "认证方式"),
                        value = authMode,
                        options = listOf(
                            "bearer" to "Bearer",
                            "x-api-key" to "x-api-key",
                            "none" to tr(chinese, "No authentication", "无需认证"),
                        ),
                        onSelected = { authMode = it },
                    )
                    TextInput(
                        label = tr(chinese, "API key", "API 密钥"),
                        value = apiKey,
                        onValueChange = { apiKey = it },
                        isPassword = true,
                        keyboardType = KeyboardType.Password,
                        supportingText = tr(chinese, "Leave blank to keep the API key already stored.", "留空则保留已保存的 API 密钥。"),
                    )
                    TextInput(
                        label = tr(chinese, "Extra headers", "额外请求头"),
                        value = extraHeaders,
                        onValueChange = { extraHeaders = it },
                        singleLine = false,
                        minLines = 3,
                        supportingText = tr(
                            chinese,
                            "One Name: Value header per line. Use \${apiKey} to reference the stored key.",
                            "每行一个 Name: Value 请求头。可使用 \${apiKey} 引用已保存的密钥。",
                        ),
                    )
                }
            }
            Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                OutlinedButton(
                    onClick = { model.testAi(config, apiKey) },
                    enabled = !state.busy && modelName.isNotBlank(),
                    modifier = Modifier.weight(1f),
                    shape = RoundedCornerShape(12.dp),
                ) { Text(tr(chinese, "Test connection", "测试连接")) }
                Button(
                    onClick = { model.saveAi(config, apiKey) { apiKey = "" } },
                    enabled = !state.busy,
                    modifier = Modifier.weight(1f),
                    shape = RoundedCornerShape(12.dp),
                ) { Text(tr(chinese, "Save", "保存")) }
            }
            if (state.busy) {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    CircularProgressIndicator(Modifier.size(18.dp), strokeWidth = 2.dp)
                    Text(tr(chinese, "Working…", "处理中…"), style = MaterialTheme.typography.bodySmall)
                }
            }
            Spacer(Modifier.size(20.dp))
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun BoardSettingsScreen(
    model: MailViewModel,
    state: MailUiState,
    chinese: Boolean,
    onBack: () -> Unit,
) {
    var boardName by remember { mutableStateOf("") }
    var boardDescription by remember { mutableStateOf("") }
    var categoryName by remember { mutableStateOf("") }
    var categoryInstructions by remember { mutableStateOf("") }
    var categoryAction by remember { mutableStateOf("none") }
    Scaffold(
        topBar = {
            TopAppBar(
                title = { Text(tr(chinese, "Smart boards", "智能板块")) },
                navigationIcon = {
                    IconButton(onClick = onBack) { Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = tr(chinese, "Back", "返回")) }
                },
            )
        },
    ) { padding ->
        LazyColumn(
            modifier = Modifier.padding(padding).fillMaxSize(),
            contentPadding = PaddingValues(14.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            item(key = "boards") {
                AppCard {
                    Column(Modifier.padding(14.dp)) {
                        SectionTitle(tr(chinese, "Smart boards", "智能板块"))
                        state.boards.forEachIndexed { index, board ->
                            if (index > 0) androidx.compose.material3.HorizontalDivider()
                            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                ToggleRow(
                                    title = boardTitle(board, chinese),
                                    subtitle = board.description,
                                    checked = board.enabled,
                                    onCheckedChange = { enabled -> model.saveBoard(board.copy(enabled = enabled)) },
                                    modifier = Modifier.weight(1f).padding(vertical = 4.dp),
                                )
                                if (!board.builtIn) {
                                    IconButton(
                                        onClick = { model.deleteBoard(board.id) },
                                        enabled = !state.busy,
                                    ) {
                                        Icon(Icons.Default.Delete, contentDescription = tr(chinese, "Delete board", "删除板块"), tint = MaterialTheme.colorScheme.error)
                                    }
                                }
                            }
                        }
                        Text(
                            tr(
                                chinese,
                                "Board actions are independent. Completing a message in one board does not complete it in another.",
                                "各板块的操作相互独立。在一个板块中完成邮件不会影响其他板块。",
                            ),
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                            modifier = Modifier.padding(top = 8.dp),
                        )
                    }
                }
            }
            item(key = "create-board") {
                AppCard {
                    Column(Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        SectionTitle(tr(chinese, "Create a board", "创建板块"))
                        TextInput(
                            label = tr(chinese, "Board name", "板块名称"),
                            value = boardName,
                            onValueChange = { boardName = it },
                            enabled = !state.busy,
                        )
                        TextInput(
                            label = tr(chinese, "Describe what this board should collect", "描述此板块应收集的邮件"),
                            value = boardDescription,
                            onValueChange = { boardDescription = it },
                            enabled = !state.busy,
                            singleLine = false,
                            minLines = 3,
                        )
                        Button(
                            onClick = {
                                val description = boardDescription.trim()
                                val title = boardName.trim().ifBlank { description.take(32).ifBlank { tr(chinese, "Custom board", "自定义板块") } }
                                model.saveBoard(model.newBoard(title, description))
                                boardName = ""
                                boardDescription = ""
                            },
                            enabled = !state.busy && boardDescription.isNotBlank(),
                            shape = RoundedCornerShape(12.dp),
                        ) { Text(tr(chinese, "Create from description", "按描述创建")) }
                        Text(
                            tr(
                                chinese,
                                "Examples: invoices, flight changes, orders with a deadline, or a sender or keyword.",
                                "示例：发票、航班变更、带截止日期的订单，或发件人、关键词。",
                            ),
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                }
            }
            item(key = "categories-title") { SectionTitle(tr(chinese, "Categories", "分类")) }
            if (state.categories.isEmpty()) {
                item(key = "categories-empty") {
                    Text(
                        tr(chinese, "No custom categories yet.", "还没有自定义分类。"),
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        modifier = Modifier.padding(horizontal = 4.dp),
                    )
                }
            } else {
                items(state.categories, key = { it.id }) { category ->
                    AppCard {
                        Row(
                            modifier = Modifier.fillMaxWidth().padding(14.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(10.dp),
                        ) {
                            Icon(Icons.Default.Category, contentDescription = null, tint = MaterialTheme.colorScheme.primary)
                            Column(Modifier.weight(1f)) {
                                Text(category.name, style = MaterialTheme.typography.bodyLarge, fontWeight = FontWeight.Medium)
                                Text(
                                    actionLabel(category.action, chinese),
                                    style = MaterialTheme.typography.bodySmall,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                                )
                            }
                            IconButton(onClick = { model.deleteCategory(category.id) }, enabled = !state.busy) {
                                Icon(Icons.Default.Delete, contentDescription = tr(chinese, "Delete category", "删除分类"), tint = MaterialTheme.colorScheme.error)
                            }
                        }
                    }
                }
            }
            item(key = "add-category") {
                AppCard {
                    Column(Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        SectionTitle(tr(chinese, "Add a category", "添加分类"))
                        TextInput(
                            label = tr(chinese, "Category name", "分类名称"),
                            value = categoryName,
                            onValueChange = { categoryName = it },
                            enabled = !state.busy,
                        )
                        TextInput(
                            label = tr(chinese, "Instructions for AI classification", "AI 分类说明"),
                            value = categoryInstructions,
                            onValueChange = { categoryInstructions = it },
                            enabled = !state.busy,
                            singleLine = false,
                            minLines = 3,
                        )
                        DropdownField(
                            label = tr(chinese, "Action", "自动操作"),
                            value = categoryAction,
                            options = listOf(
                                "none" to tr(chinese, "No automatic action", "不自动操作"),
                                "complete" to tr(chinese, "Mark complete", "标为完成"),
                                "suppress" to tr(chinese, "Suppress from boards", "从板块中隐藏"),
                            ),
                            onSelected = { categoryAction = it },
                            enabled = !state.busy,
                        )
                        Button(
                            onClick = {
                                model.saveCategory(
                                    MailCategory(
                                        name = categoryName.trim(),
                                        instructions = categoryInstructions.trim(),
                                        action = categoryAction,
                                        position = state.categories.size,
                                    ),
                                )
                                categoryName = ""
                                categoryInstructions = ""
                                categoryAction = "none"
                            },
                            enabled = !state.busy && categoryName.isNotBlank(),
                            shape = RoundedCornerShape(12.dp),
                        ) { Text(tr(chinese, "Add category", "添加分类")) }
                    }
                }
            }
        }
    }
}

private fun actionLabel(action: String, chinese: Boolean): String = when (action) {
    "complete" -> tr(chinese, "Mark complete", "标为完成")
    "suppress" -> tr(chinese, "Suppress from boards", "从板块中隐藏")
    else -> tr(chinese, "AI only", "仅 AI 使用")
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun WebDavSettingsScreen(
    model: MailViewModel,
    state: MailUiState,
    chinese: Boolean,
    onBack: () -> Unit,
) {
    var enabled by remember(state.webDav) { mutableStateOf(state.webDav.enabled) }
    var url by remember(state.webDav) { mutableStateOf(state.webDav.url) }
    var username by remember(state.webDav) { mutableStateOf(state.webDav.username) }
    var directory by remember(state.webDav) { mutableStateOf(state.webDav.directory) }
    var allowSelfSigned by remember(state.webDav) { mutableStateOf(state.webDav.allowSelfSigned) }
    var serverPassword by remember { mutableStateOf("") }
    var passphrase by remember { mutableStateOf("") }
    val config = state.webDav.copy(
        enabled = enabled,
        url = url.trim(),
        username = username.trim(),
        directory = directory.trim().ifBlank { "OpenMail" },
        allowSelfSigned = allowSelfSigned,
    )
    Scaffold(
        topBar = {
            TopAppBar(
                title = { Text(tr(chinese, "Cross-device sync", "跨设备同步")) },
                navigationIcon = {
                    IconButton(onClick = onBack) { Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = tr(chinese, "Back", "返回")) }
                },
            )
        },
    ) { padding ->
        Column(
            modifier = Modifier.padding(padding).fillMaxSize().verticalScroll(rememberScrollState()).padding(14.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            AppCard {
                Column(Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    SectionTitle(tr(chinese, "WebDAV server", "WebDAV 服务器"))
                    ToggleRow(
                        title = tr(chinese, "Enable cross-device sync", "启用跨设备同步"),
                        checked = enabled,
                        onCheckedChange = { enabled = it },
                    )
                    TextInput(
                        label = tr(chinese, "WebDAV URL", "WebDAV 地址"),
                        value = url,
                        onValueChange = { url = it },
                        keyboardType = KeyboardType.Uri,
                    )
                    TextInput(
                        label = tr(chinese, "Username", "用户名"),
                        value = username,
                        onValueChange = { username = it },
                    )
                    TextInput(
                        label = tr(chinese, "Password or app password", "密码或应用专用密码"),
                        value = serverPassword,
                        onValueChange = { serverPassword = it },
                        isPassword = true,
                        keyboardType = KeyboardType.Password,
                        supportingText = tr(chinese, "Leave blank to keep the saved password.", "留空则保留已保存密码。"),
                    )
                    TextInput(
                        label = tr(chinese, "Remote directory", "远程目录"),
                        value = directory,
                        onValueChange = { directory = it },
                    )
                    ToggleRow(
                        title = tr(chinese, "Allow self-signed certificate", "允许自签名证书"),
                        checked = allowSelfSigned,
                        onCheckedChange = { allowSelfSigned = it },
                    )
                    Text(
                        tr(
                            chinese,
                            "Snapshots contain categories, preferences, smart-board overlays, and AI metadata. Message bodies and mail credentials are excluded.",
                            "同步快照仅包含分类、偏好设置、智能板块状态和 AI 标记，不包含邮件正文和邮箱凭据。",
                        ),
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
            }
            AppCard {
                Column(Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    SectionTitle(tr(chinese, "Encryption", "加密"))
                    TextInput(
                        label = tr(chinese, "Sync passphrase", "同步口令"),
                        value = passphrase,
                        onValueChange = { passphrase = it },
                        isPassword = true,
                        keyboardType = KeyboardType.Password,
                        supportingText = tr(chinese, "At least 8 characters. Leave blank to keep the saved passphrase.", "至少 8 个字符，留空则保留已保存口令。"),
                    )
                    Text(
                        tr(
                            chinese,
                            "The same passphrase is required on every device. It is never uploaded. OMSYNC1 uses scrypt and AES-256-GCM.",
                            "每台设备必须使用相同口令，口令不会上传。OMSYNC1 使用 scrypt 和 AES-256-GCM。",
                        ),
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
            }
            AppCard {
                Column(Modifier.padding(14.dp)) {
                    SectionTitle(tr(chinese, "Device", "设备"))
                    InfoRow(tr(chinese, "Device ID", "设备 ID"), "${state.webDav.deviceId.take(8)}…")
                    InfoRow(
                        tr(chinese, "Last sync", "上次同步"),
                        state.webDav.lastSyncAt?.let(::formatTimestamp) ?: tr(chinese, "Never", "从未"),
                    )
                }
            }
            Button(
                onClick = {
                    model.saveWebDav(config, serverPassword, passphrase) {
                        serverPassword = ""
                        passphrase = ""
                    }
                },
                enabled = !state.busy,
                modifier = Modifier.fillMaxWidth(),
                shape = RoundedCornerShape(12.dp),
            ) { Text(tr(chinese, "Save sync settings", "保存同步设置")) }
            OutlinedButton(
                onClick = model::syncDevices,
                enabled = !state.busy && state.webDav.enabled && state.webDav.url.isNotBlank(),
                modifier = Modifier.fillMaxWidth(),
                shape = RoundedCornerShape(12.dp),
            ) { Text(tr(chinese, "Sync now", "立即同步")) }
            if (state.busy) {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    CircularProgressIndicator(Modifier.size(18.dp), strokeWidth = 2.dp)
                    Text(tr(chinese, "Working…", "处理中…"), style = MaterialTheme.typography.bodySmall)
                }
            }
            Spacer(Modifier.size(20.dp))
        }
    }
}
