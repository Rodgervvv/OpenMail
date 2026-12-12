/**
 * English language pack — the source of truth for every translation key.
 *
 * Conventions:
 *  - Flat keys, grouped by area with section comments.
 *  - `{name}` placeholders are interpolated with parameters.
 *  - A value can be `{ one, other }` for count-based pluralization; the
 *    translated string receives `count` as a parameter either way.
 */
export const en = {
  // Common -------------------------------------------------------------------
  'common.save': 'Save',
  'common.saved': 'Saved',
  'common.cancel': 'Cancel',
  'common.undo': 'Undo',
  'common.loading': 'Loading…',
  'common.never': 'never',
  'common.close': 'Close',
  'notifications.aria': 'Notifications',
  'sidebar.title': 'Sidebar',
  'sidebar.mobileDescription': 'Displays the mobile sidebar.',
  'sidebar.toggle': 'Toggle Sidebar',
  'common.back': 'Back',
  'common.unsavedChanges': 'Unsaved changes — save to apply.',

  // Navigation / sidebar ------------------------------------------------------
  'nav.newMessage': 'New Message',
  'nav.categories': 'Categories',
  'nav.mailboxes': 'Mailboxes',
  'nav.allInboxes': 'All Inboxes',
  'nav.inbox': 'Inbox',
  'nav.other': 'Other',
  'nav.completed': 'Completed',
  'nav.recentlyCompleted': 'Recently Completed',
  'nav.archived': 'Archived',
  'nav.allArchived': 'All Archived',
  'nav.settings': 'Settings',
  'nav.restarting': 'Restarting…',
  'nav.updateTo': 'Update to {version}',
  'nav.updateNow': 'Update now',
  'nav.fetchAll': 'Fetch new mail',
  'nav.fetchingAll': 'Fetching…',
  'nav.fetchAllHint': 'Pull new mail from every account right now.',
  'nav.fetchDone': {
    one: 'Fetched {count} new message.',
    other: 'Fetched {count} new messages.'
  },
  'nav.fetchNothing': 'No new mail.',
  'nav.fetchFailed': 'Fetch failed. Check the connection and try again.',

  // Inbox / message list / reader ---------------------------------------------
  'inbox.titleArchive': '{account} · Archive',
  'inbox.titleCompleted': '{account} · Completed',
  'inbox.titleInbox': '{account} · Inbox',
  'inbox.unknownCategory': 'Category',
  'inbox.showUnreadOnly': 'Show unread only',
  'inbox.showingUnreadOnly': 'Showing unread only',
  'inbox.completeAll': 'Complete all',
  'inbox.refresh': 'Refresh',
  'inbox.syncNow': 'Sync now',
  'inbox.messagesAria': 'Messages',
  'inbox.emptyUnread': 'No unread messages.',
  'inbox.emptyCategory': 'No messages in this category yet.',
  'inbox.emptyOther': 'No other messages.',
  'inbox.emptyArchive': 'No archived messages yet.',
  'inbox.emptyCompleted': 'No completed messages recently.',
  'inbox.emptyInbox': 'Inbox zero. Nice.',
  'inbox.noSubject': '(no subject)',
  'inbox.unknownSender': '(unknown sender)',
  'inbox.unread': 'Unread',
  'inbox.analyzing': 'Analyzing…',
  'inbox.selectMessage': 'Select a message',
  'inbox.markAsUnread': 'Mark as unread',
  'inbox.markAsRead': 'Mark as read',
  'inbox.moveBackToInbox': 'Move back to inbox',
  'inbox.complete': 'Complete',
  'inbox.reply': 'Reply',
  'inbox.replyAll': 'Reply All',
  'inbox.forward': 'Forward',
  'inbox.replyAllWithAi': 'Reply All with AI',
  'inbox.categoryAria': 'Category',
  'inbox.uncategorized': 'Uncategorized',
  'inbox.toastCompleted': 'Completed',
  'inbox.toastMovedToInbox': 'Moved to inbox',
  'inbox.toastMessageCount': { one: '{count} message', other: '{count} messages' },
  'inbox.toastCompleteFailed': 'Complete failed',
  'inbox.toastMoveFailed': 'Move failed',
  'inbox.emptyBody': '(empty message)',
  'inbox.emailBodyTitle': 'Email body',
  'inbox.toLabel': 'To:',
  'inbox.important': 'Important',
  'inbox.needsReply': 'Needs reply',
  'inbox.titleImportant': 'Important',
  'inbox.titleNeedsReply': 'Needs reply',
  'inbox.emptyImportant': 'Nothing flagged important. The AI marks urgent mail here.',
  'inbox.emptyNeedsReply': 'Nothing needs a reply right now.',
  'inbox.analyzeAgain': 'Analyze again',
  'inbox.analyzeAll': 'Analyze all in this view',
  'inbox.analyzingNow': 'Analyzing…',
  'inbox.analyzeQueued': 'Re-analyzing {count} messages…',
  'inbox.markImportant': 'Mark important',
  'inbox.unmarkImportant': 'Remove important flag',
  'inbox.markNeedsReply': 'Mark as needing a reply',
  'inbox.unmarkNeedsReply': 'Mark as not needing a reply',
  'inbox.aiVerdict': 'AI summary',
  'inbox.urgentFlag': 'High priority',
  'inbox.digest': 'Summarize this view',
  'inbox.digesting': 'Summarizing…',
  'inbox.digestTitle': 'Catch-up summary · {count} messages',
  'inbox.collapse': 'Collapse',
  'inbox.expand': 'Expand',
  'inbox.dismissDigest': 'Dismiss summary',
  'inbox.summarizeThread': 'Summarize conversation',
  'inbox.summarizingThread': 'Summarizing conversation…',
  'inbox.threadSummaryTitle': 'Conversation summary · {count} messages',

  // Compose --------------------------------------------------------------------
  'compose.titleNew': 'New Message',
  'compose.titleReply': 'Reply',
  'compose.titleReplyAll': 'Reply All',
  'compose.titleForward': 'Forward',
  'compose.from': 'From',
  'compose.to': 'To',
  'compose.cc': 'Cc',
  'compose.subject': 'Subject',
  'compose.subjectPlaceholder': 'Subject',
  'compose.addressPlaceholder': 'name@example.com',
  'compose.bold': 'Bold',
  'compose.italic': 'Italic',
  'compose.underline': 'Underline',
  'compose.bulletedList': 'Bulleted list',
  'compose.numberedList': 'Numbered list',
  'compose.insertLink': 'Insert link',
  'compose.linkUrlPrompt': 'Link URL',
  'compose.draftWithAi': 'Draft with AI',
  'compose.aiPromptNew': 'Describe the email you want to write…',
  'compose.aiPromptReply': 'How should I reply? (e.g. "accept and propose Tuesday at 3pm")',
  'compose.generate': 'Generate',
  'compose.proofread': 'Proofread',
  'compose.rewrite': 'Rewrite',
  'compose.makeShorter': 'Make shorter',
  'compose.makeFormal': 'Make formal',
  'compose.rewriting': 'Rewriting…',
  'compose.aiTools': 'AI text tools',
  'compose.selectTextFirst': 'Select some text in the message first, then use these tools.',
  'compose.generating': 'Generating…',
  'compose.closeAiPrompt': 'Close AI prompt',
  'compose.messageBodyAria': 'Message body',
  'compose.send': 'Send',
  'compose.sending': 'Sending…',
  'compose.pickAccount': 'Pick an account to send from.',
  'compose.addRecipient': 'Add at least one recipient.',
  'compose.forwardedMessage': '---------- Forwarded message ---------',
  'compose.forwardFrom': 'From',
  'compose.forwardDate': 'Date',
  'compose.forwardSubject': 'Subject',
  'compose.attribution': 'On {date}, {who} wrote:',

  // Accounts -------------------------------------------------------------------
  'accounts.title': 'Email accounts',
  'accounts.subtitle':
    'Connect any IMAP mailbox. Most providers need an app password or authorization code.',
  'accounts.add': 'Add account',
  'accounts.addTitle': 'Add email account',
  'accounts.addDescription':
    "Pick your provider and we'll fill in the servers. Use the app password or authorization code from the provider's website, not your regular password.",
  'accounts.provider': 'Provider',
  'accounts.groupInternational': 'International',
  'accounts.groupChina': 'China',
  'accounts.providerGmail': 'Gmail',
  'accounts.providerIcloud': 'iCloud',
  'accounts.providerOutlook': 'Outlook.com',
  'accounts.providerOffice365': 'Microsoft 365',
  'accounts.providerYahoo': 'Yahoo Mail',
  'accounts.providerFastmail': 'Fastmail',
  'accounts.providerZoho': 'Zoho Mail',
  'accounts.providerGmx': 'GMX',
  'accounts.providerYandex': 'Yandex Mail',
  'accounts.providerProton': 'Proton Mail',
  'accounts.providerQq': 'QQ Mail',
  'accounts.providerExmail': 'Tencent Exmail',
  'accounts.providerNetease163': '163 Mail',
  'accounts.providerNetease126': '126 Mail',
  'accounts.providerYeah': 'yeah.net Mail',
  'accounts.providerAliyun': 'Alibaba Mail',
  'accounts.providerAliyunEnt': 'Alibaba Mail (Enterprise)',
  'accounts.providerSina': 'Sina Mail',
  'accounts.provider139': '139 Mail',
  'accounts.provider189': '189 Mail',
  'accounts.providerSohu': 'Sohu Mail',
  'accounts.providerCustom': 'Custom',
  'accounts.helpGmail': 'Requires 2-Step Verification. Generate an app password and paste it here.',
  'accounts.helpIcloud':
    'Requires two-factor authentication. Sign in → Sign-In and Security → App-Specific Password.',
  'accounts.helpOutlook':
    'Use an app password from your Microsoft account security settings. Some accounts now require OAuth sign-in — if an app password is rejected too, the account cannot be added over IMAP here.',
  'accounts.helpOffice365':
    "Use an app password, or have your organization's admin enable IMAP and SMTP AUTH for the mailbox.",
  'accounts.helpYahoo': 'Account security → Generate app password.',
  'accounts.helpFastmail': 'Settings → Privacy & Security → App passwords.',
  'accounts.helpZoho':
    'IMAP must be enabled for the mailbox; with two-factor authentication on, use an app password.',
  'accounts.helpYandex':
    'Enable IMAP in Mail settings, then create an app password: ID → Security → App passwords.',
  'accounts.helpProton':
    "Proton doesn't offer IMAP directly. Install Proton Mail Bridge, then use the bridge's host, port and generated password.",
  'accounts.helpQq':
    'Settings → Account → enable IMAP/SMTP, then use the generated authorization code (授权码) as the password — not your QQ password.',
  'accounts.helpExmail':
    'The admin console must enable IMAP/SMTP for the mailbox; use the login password or a client-specific password.',
  'accounts.helpNetease':
    'Settings → POP3/IMAP/SMTP: enable IMAP/SMTP and use the authorization code (授权码) instead of your password.',
  'accounts.helpAliyun':
    'Enable IMAP/SMTP in Mail settings. Some accounts use a separate security password for client access.',
  'accounts.helpAliyunEnt':
    'Enable IMAP/SMTP in the admin console, or use a client-specific password.',
  'accounts.helpSina':
    'Enable POP3/IMAP/SMTP in the mailbox settings and use the authorization code shown there.',
  'accounts.help139':
    'Enable IMAP/SMTP in your mailbox settings; some accounts need a client password.',
  'accounts.help189':
    'Enable IMAP/SMTP in your mailbox settings; some accounts need a client password.',
  'accounts.helpSohu':
    'Enable IMAP/SMTP in your mailbox settings; some accounts need a client password.',
  'accounts.openSettings': 'Open settings',
  'accounts.email': 'Email address',
  'accounts.emailPlaceholder': 'you@example.com',
  'accounts.appPassword': 'App password / authorization code',
  'accounts.appPasswordPlaceholder': 'Paste the app password',
  'accounts.username': 'Username',
  'accounts.usernameHint': 'Leave empty to use the email address.',
  'accounts.usernamePlaceholder': 'Usually the same as the address',
  'accounts.manualConfig': 'Server settings',
  'accounts.manualConfigHint': 'Edit the servers if the preset is wrong or you host your own mail.',
  'accounts.incoming': 'Incoming (IMAP)',
  'accounts.outgoing': 'Outgoing (SMTP)',
  'accounts.host': 'Server',
  'accounts.port': 'Port',
  'accounts.encryption': 'Encryption',
  'accounts.encSsl': 'SSL/TLS',
  'accounts.encSslHint':
    'Implicit TLS from the first byte — the usual mode for IMAP 993 and SMTP 465.',
  'accounts.encStarttls': 'STARTTLS',
  'accounts.encStarttlsHint':
    'Plain connection upgraded to TLS — the usual mode for IMAP 143 and SMTP 587.',
  'accounts.encNone': 'None',
  'accounts.encNoneHint': 'No encryption. Only for a local bridge or a trusted network.',
  'accounts.detected': 'Recognized {provider} — servers filled in automatically.',
  'accounts.testing': 'Testing connection…',
  'accounts.testNote':
    'Both the incoming and outgoing servers are tested before the account is saved.',
  'accounts.addButton': 'Add account',
  'accounts.emptyTitle': 'No accounts yet',
  'accounts.emptyBody': 'Add your first account to start fetching mail.',
  'accounts.moveUp': 'Move {email} up',
  'accounts.moveDown': 'Move {email} down',
  'accounts.remove': 'Remove {email}',
  'accounts.labelFor': 'Label for {email}',
  'accounts.fetchWindow': 'Fetch mail from',
  'accounts.window7': 'Last 7 days',
  'accounts.window7Hint': 'Start with the past week — quickest first sync, best for a busy inbox.',
  'accounts.window30': 'Last 30 days',
  'accounts.window30Hint': 'Cover the past month, including recent attachments and threads.',
  'accounts.windowAll': 'All mail',
  'accounts.windowAllHint':
    'Download the entire inbox. The first sync can take a while and uses more disk space.',
  'accounts.fetchWindowLabel': 'from {window}',
  'accounts.addedTitle': 'Account added',
  'accounts.addedDescription':
    'OpenMail is fetching {window} of mail for {email} in the background.',
  'accounts.addedHint':
    'Messages appear as they download — for All mail this can take several minutes. Check progress in the inbox, or use the Fetch new mail button in the sidebar later.',
  'accounts.fetchNow': 'Fetch now',

  // Address autocomplete -------------------------------------------------------
  'addressInput.noMatches': 'No matches.',

  // Settings layout -----------------------------------------------------------
  'settings.title': 'Settings',
  'settings.sectionsAria': 'Settings sections',
  'settings.navAi': 'AI API',
  'settings.navAccounts': 'Accounts',
  'settings.navContacts': 'Contacts',
  'settings.navCategories': 'Categories',
  'settings.navSync': 'Sync',
  'settings.navAppearance': 'Appearance',
  'settings.navAbout': 'About',

  // Settings — appearance ------------------------------------------------------
  'appearance.title': 'Appearance',
  'appearance.description':
    'Choose a color scheme. Automatic follows your macOS appearance — currently {mode}.',
  'appearance.modeDark': 'dark',
  'appearance.modeLight': 'light',
  'appearance.theme': 'Theme',
  'appearance.themeSystem': 'Automatic',
  'appearance.themeSystemHint': 'Follow the macOS appearance setting.',
  'appearance.themeLight': 'Force light',
  'appearance.themeLightHint': 'Always use the light theme.',
  'appearance.themeDark': 'Force dark',
  'appearance.themeDarkHint': 'Always use the dark theme.',
  'appearance.windowChrome': 'Window chrome',
  'appearance.windowChromeDescription': 'The native macOS material drawn behind the window.',
  'appearance.styleDefault': 'Default',
  'appearance.styleDefaultHint':
    'Solid neutral-gray window, the standard macOS look — no material.',
  'appearance.styleVibrant': 'Light glass',
  'appearance.styleVibrantHint':
    'A light blur with a thin tint, so the desktop shows through softly.',
  'appearance.styleTranslucent': 'Deep glass',
  'appearance.styleTranslucentHint':
    'A heavier blur with a thicker tint, so the desktop is only faintly visible.',
  'appearance.accent': 'Accent color',
  'appearance.accentDescription':
    'Tint selections and focus rings with the color macOS is set to use.',
  'appearance.useSystemAccent': 'Use the system accent',
  'appearance.useSystemAccentHint':
    'Matches the color in System Settings → Appearance. Turn off to keep the neutral gray selection.',
  'appearance.language': 'Language',
  'appearance.languageDescription': 'Language used across the OpenMail interface.',
  'appearance.languageSystem': 'System default',
  'appearance.languageSystemHint': 'Follow the macOS language setting. Currently {language}.',
  'appearance.languageEnglish': 'English',
  'appearance.languageEnglishHint': 'Use English throughout the interface.',
  'appearance.languageChinese': '简体中文',
  'appearance.languageChineseHint': 'Use Simplified Chinese throughout the interface.',

  // Settings — AI --------------------------------------------------------------
  'ai.title': 'AI API',
  'ai.description':
    'OpenMail talks to any AI endpoint you point it at — a hosted API, a gateway, or a model running on your own machine. Save only works after a real test call succeeds.',
  'ai.protocol': 'API protocol',
  'ai.protocolHint':
    'Use OpenAI-compatible for OpenAI, DeepSeek, Moonshot, OpenRouter, Groq, Ollama, LM Studio and most gateways. Anthropic and Gemini keep their native protocols.',
  'ai.baseUrl': 'Base URL',
  'ai.baseUrlHint':
    'Without the trailing path, e.g. {url}. Requests go to the protocol’s chat completions path below it.',
  'ai.baseUrlInvalid': 'The base URL must start with http:// or https://.',
  'ai.authMode': 'Authentication',
  'ai.authBearer': 'Bearer token',
  'ai.authBearerHint': 'Sends “Authorization: Bearer <key>”. Most APIs use this.',
  'ai.authXApiKey': 'x-api-key header',
  'ai.authXApiKeyHint': 'Sends the key as an “x-api-key” header instead.',
  'ai.authNone': 'No authentication',
  'ai.authNoneHint': 'For local servers that accept every request.',
  'ai.extraHeaders': 'Extra headers',
  'ai.extraHeadersHint':
    'Optional. One “Name: Value” per line for gateways that need routing or attribution headers. The placeholder token below is replaced with the key.',
  'ai.testConnection': 'Test connection',
  'ai.testing': 'Calling the endpoint…',
  'ai.testOk': 'Connected in {ms} ms',
  'ai.testFailedBadge': 'Test failed',
  'ai.apiKey': 'API key',
  'ai.storedKeyPlaceholder': '•••••••••••• (stored)',
  'ai.pasteKey': 'Paste key',
  'ai.storedKeyOnFile': 'Stored key on file.',
  'ai.noKeyStored': 'No key stored yet.',
  'ai.model': 'Model',
  'ai.modelHint':
    'Type the model ID exactly as the endpoint names it, or load the list from “/models”.',
  'ai.noModelMatches': 'No matching models.',
  'ai.refreshModels': 'Refresh models',
  'ai.loadModels': 'Load models',
  'ai.modelsLoaded': '{count} models loaded',
  'ai.modelsUnavailable': 'The endpoint didn’t list models — type the model ID instead.',
  'ai.showKey': 'Show key',
  'ai.hideKey': 'Hide key',
  'ai.clearKey': 'Remove stored key',
  'ai.keepKeyHint': 'Leave blank to keep the key on file.',
  'ai.replyInstructions': 'Reply instructions',
  'ai.replyInstructionsDescription':
    'Custom instructions the AI follows every time you use "Draft with AI" in the compose window. Tone, signature, language, length — anything goes.',
  'ai.customInstructions': 'Custom instructions',
  'ai.replyInstructionsPlaceholder':
    'e.g. "Write in Spanish, use tú not usted. Never use emojis. Keep replies under 4 sentences. Sign as Nicolás."',
  'ai.saveInstructions': 'Save instructions',
  'ai.summaryLanguage': 'Summary language',
  'ai.summaryLanguageDescription':
    "Language used for the one-sentence summary shown in the message list. Pick one to force every summary into that language, or leave it on auto to match the email's original language.",
  'ai.summaryAuto': 'Auto (detect from email)',
  'ai.summaryEnglish': 'English',
  'ai.summarySpanish': 'Español',
  'ai.summaryPortuguese': 'Português',
  'ai.summaryFrench': 'Français',
  'ai.summaryGerman': 'Deutsch',
  'ai.summaryItalian': 'Italiano',
  'ai.summaryJapanese': '日本語',
  'ai.summaryChinese': '中文',
  'ai.features': 'AI features',
  'ai.featuresDescription':
    'Turn individual AI features on or off. Nothing is sent to your endpoint while a feature is disabled.',
  'ai.featureCategorize': 'Categorize incoming mail',
  'ai.featureCategorizeHint':
    'Runs after every sync: assigns a category, priority and needs-reply verdict to each new message.',
  'ai.featureSummarize': 'Write one-line summaries',
  'ai.featureSummarizeHint':
    'Include the short summary shown in the message list. Turning this off saves tokens on every categorization call.',
  'ai.featureDraftReplies': 'AI reply drafting',
  'ai.featureDraftRepliesHint':
    'Allow “Draft with AI” and “Reply All with AI” in the compose window.',
  'ai.featureDigest': 'Catch-up digests',
  'ai.featureDigestHint':
    'On-demand “Summarize this view” in the message list. Nothing runs until you click.',
  'ai.featureThreadSummary': 'Conversation summaries',
  'ai.featureThreadSummaryHint':
    'On-demand “Summarize conversation” in the reader for long threads.',
  'ai.featureRewrite': 'Proofread & rewrite',
  'ai.featureRewriteHint':
    'On-demand proofread and rewrite tools for the text you select in the composer.',
  'ai.usage': 'Usage',
  'ai.usageDescription':
    'Lifetime counter of every AI call this copy of OpenMail has made. Tokens are reported by the endpoint; some local servers omit them.',
  'ai.usageCalls': '{count} calls',
  'ai.usageTokens': '{input} in / {output} out tokens',
  'ai.usageByKind':
    'Categorize {categorize} · Draft {draft} · Digest {digest} · Thread {thread} · Rewrite {rewrite} · Test {test} calls',
  'ai.usageSince': 'Counting since {date}',
  'ai.usageEmpty': 'No AI calls recorded yet.',
  'ai.resetUsage': 'Reset counters',
  'ai.usageReset': 'Counters reset.',

  // Settings — sync ------------------------------------------------------------
  'sync.title': 'Sync',
  'sync.pageDescription': 'Manage mail fetching and cross-device sync.',
  'sync.mailTitle': 'Mail sync',
  'sync.mailDescription': 'Fetch new mail from your accounts into the local cache.',
  'sync.description':
    "OpenMail syncs and categorizes emails starting from {date}. Anything in your inbox from that date on stays cached locally until it's archived upstream or completed locally. Archived copies and completed message content are removed after {archiveDays} and {completedDays} days respectively; completed tombstones stay lightweight so those emails do not reappear. New mail is watched almost in real time with IMAP IDLE; the interval below is the fallback resync cadence.",
  'sync.syncFrom': 'Sync from',
  'sync.syncFromHint': 'Earliest date to sync. Older messages are ignored.',
  'sync.pollInterval': 'Fallback resync interval (minutes)',
  'sync.pollIntervalHint': 'Used for periodic catch-up syncs between {min} and {max} minutes.',
  'sync.loadRemoteImages': 'Load remote images',
  'sync.loadRemoteImagesHint':
    "When on, the email reader fetches images from the sender's servers. This makes messages render the way they were designed but also lets senders track when you open the email (a tracking pixel).",
  'sync.presetMinutes': '{count} min',
  'sync.presetOneHour': '1 hour',

  // Settings — cross-device sync ----------------------------------------------
  'deviceSync.title': 'Cross-device sync',
  'deviceSync.description':
    'Share categories, AI decisions and a few preferences across your computers. Email bodies, passwords and AI keys never leave this device.',
  'deviceSync.scopeTitle': 'What travels',
  'deviceSync.scopeSynced':
    'Categories and their order, AI verdicts (category, summary, priority, needs reply) and a few shared preferences.',
  'deviceSync.scopeLocal':
    'Email bodies, contacts, account passwords and AI API keys stay on this device.',
  'deviceSync.scopeEncrypted': 'File transports are end-to-end encrypted with a sync passphrase.',
  'deviceSync.setupAction': 'Choose a sync method',
  'deviceSync.connected': 'Connected',
  'deviceSync.lastSynced': 'Last synced {when}',
  'deviceSync.neverSynced': 'Not synced yet',
  'deviceSync.deviceCount': { one: '{count} device', other: '{count} devices' },
  'deviceSync.syncNow': 'Sync now',
  'deviceSync.manage': 'Manage',
  'deviceSync.disconnect': 'Disconnect',
  'deviceSync.listenOnly': 'Receive categories only on this device',
  'deviceSync.listenOnlyHint':
    'Skip the background AI pass here. Mail stays uncategorized until another device categorizes it and the decision syncs down. Useful when this machine should not spend API tokens.',
  'deviceSync.deviceName': 'Device name',
  'deviceSync.deviceNameHint': 'Shown when listing connected devices.',
  'deviceSync.encryptionOn': 'End-to-end encrypted',
  'deviceSync.encryptionOff': 'Not encrypted — set a passphrase to protect your data',
  'deviceSync.lastError': 'Sync failed: {message}',
  'deviceSync.transportWebdav': 'WebDAV',
  'deviceSync.transportFolder': 'Local folder',
  'deviceSync.transportLibsql': 'Turso',
  'deviceSync.presetJianguoyun': 'Nutstore (Jianguoyun)',
  'deviceSync.presetCustom': 'Other WebDAV / NAS',
  'deviceSync.setupTitle': 'Set up cross-device sync',
  'deviceSync.setupDescription':
    'Pick where the encrypted snapshots live. Every device must use the same method and passphrase.',
  'deviceSync.methodJianguoyun': 'Nutstore (recommended)',
  'deviceSync.recommended': 'Recommended',
  'deviceSync.methodJianguoyunHint':
    'Works without a VPN in mainland China; the free plan is enough for this small payload.',
  'deviceSync.methodWebdav': 'WebDAV / NAS',
  'deviceSync.methodWebdavHint': 'Nextcloud, Synology, QNAP or any WebDAV server you already own.',
  'deviceSync.methodFolder': 'Local folder',
  'deviceSync.methodFolderHint':
    'Use a folder your cloud drive already syncs (OneDrive, Aliyun Drive, iCloud Drive, a network share).',
  'deviceSync.methodLibsql': 'Turso (advanced)',
  'deviceSync.methodLibsqlHint':
    'Keep an existing Turso database. New setups should prefer the options above.',
  'deviceSync.jianguoyunGuide':
    'Sign in to Nutstore, open Account settings → Security → Third-party apps, add an app password and paste it here.',
  'deviceSync.serverUrl': 'Server URL',
  'deviceSync.username': 'Account',
  'deviceSync.password': 'Password',
  'deviceSync.appPassword': 'App password',
  'deviceSync.keepPassword': 'Leave blank to keep the saved password',
  'deviceSync.keepToken': 'Leave blank to keep the saved token',
  'deviceSync.directory': 'Folder',
  'deviceSync.directoryHint': 'Created under the server root. Defaults to OpenMail.',
  'deviceSync.allowSelfSigned': 'Accept self-signed certificates',
  'deviceSync.folderPath': 'Folder',
  'deviceSync.folderHint':
    'Snapshots live in an OpenMail subfolder. Pick a folder that your drive app syncs.',
  'deviceSync.chooseFolder': 'Choose…',
  'deviceSync.databaseUrl': 'Database URL',
  'deviceSync.authToken': 'Auth token',
  'deviceSync.libsqlHint':
    'Your existing Turso database. Its old data is imported on the first sync.',
  'deviceSync.passphrase': 'Sync passphrase',
  'deviceSync.passphraseHint':
    'At least 8 characters. Use the same passphrase on every device. It encrypts categories and AI summaries end to end.',
  'deviceSync.passphraseKeep': 'Leave blank to keep the current passphrase',
  'deviceSync.passphraseRequired': 'A sync passphrase is required for file sync.',
  'deviceSync.testConnection': 'Test connection',
  'deviceSync.connect': 'Connect & sync',
  'deviceSync.connectionOk': 'Connection OK',
  'deviceSync.missingFields': 'Fill in all required fields.',
  'deviceSync.wrongPassphrase':
    'The sync passphrase does not match the one used for the existing snapshots.',
  'deviceSync.syncedNow': 'Synced',
  'deviceSync.mergedSummary':
    'Merged {pulled} records from other devices · uploaded {pushed} records this round.',

  // Settings — contacts --------------------------------------------------------
  'contactsSettings.title': 'Contacts',
  'contactsSettings.description':
    'Use names from your macOS Contacts app when autocompleting recipients.',
  'contactsSettings.macosOnly': 'macOS Contacts integration is only available on macOS.',
  'contactsSettings.macName': 'macOS Contacts',
  'contactsSettings.notConnectedYet': 'Not connected yet.',
  'contactsSettings.permissionDenied': 'Permission denied by the user.',
  'contactsSettings.blocked': 'Blocked.',
  'contactsSettings.importedSummary': {
    one: '{count} address imported · last refresh {when}',
    other: '{count} addresses imported · last refresh {when}'
  },
  'contactsSettings.connectHint':
    'OpenMail will ask macOS for permission. Once granted, names from your address book override whatever shows up in email headers.',
  'contactsSettings.connect': 'Connect Mac Contacts',
  'contactsSettings.deniedHintPrefix': 'Access was denied. Grant it in',
  'contactsSettings.deniedHintSuffix': ', then come back and import.',
  'contactsSettings.checkAgain': 'Check again',
  'contactsSettings.restrictedHint':
    'Contacts access is blocked by parental controls or an MDM profile.',
  'contactsSettings.importNow': 'Import now',
  'contactsSettings.refreshImport': 'Refresh import',
  'contactsSettings.imported': 'Imported.',
  'contactsSettings.disconnect': 'Disconnect',
  'contactsSettings.connected': 'Connected',
  'contactsSettings.denied': 'Denied',
  'contactsSettings.restricted': 'Restricted',
  'contactsSettings.notConnected': 'Not connected',

  // Settings — categories ------------------------------------------------------
  'categories.title': 'Categories',
  'categories.description':
    'OpenMail sorts incoming messages into these buckets. Each category has a name and free-form instructions the AI uses to decide whether a message belongs in it.',
  'categories.empty': 'No categories yet. Add one to get started.',
  'categories.untitled': 'Untitled category',
  'categories.add': 'Add category',
  'categories.name': 'Name',
  'categories.namePlaceholder': 'e.g. Receipts',
  'categories.unsortedPlaceholder': 'e.g. Unsorted',
  'categories.whenMatches': 'When a message matches',
  'categories.folderName': 'Folder name',
  'categories.folderPlaceholder': 'e.g. Receipts or Archive/2026',
  'categories.command': 'Command',
  'categories.commandPlaceholder': 'e.g. /usr/local/bin/notify {{subject}}',
  'categories.instructions': 'Instructions',
  'categories.instructionsPlaceholder':
    'Describe which messages belong in this category. The AI reads this to decide.',
  'categories.badgeShows': 'Sidebar badge shows',
  'categories.iconPick': 'Pick icon',
  'categories.iconChange': 'Change icon',
  'categories.iconSearch': 'Search icons…',
  'categories.iconNone': 'No icons match.',
  'categories.iconLimit': 'Showing first 400 of {total}. Keep typing to narrow.',
  'categories.remove': 'Remove category',
  'categories.fallbackTitle': 'When a message matches no category',
  'categories.fallbackDescription':
    "Fallback action for incoming mail that doesn't fit any of the categories above.",
  'categories.allowNone': 'Allow category none',
  'categories.allowNoneHint':
    'Enabled by default. If you turn this off, the AI must always choose one of your categories and can’t leave the message as uncategorized.',
  'categories.actionLabel': 'Action',
  'categories.actionNone': 'Do nothing',
  'categories.actionNoneHint': 'Leave the message untouched in the inbox.',
  'categories.actionMarkRead': 'Mark as read',
  'categories.actionMarkReadHint': 'Clear the unread flag.',
  'categories.actionComplete': 'Complete',
  'categories.actionCompleteHint':
    'Hide the message from OpenMail inboxes without touching the email server.',
  'categories.actionArchive': 'Archive',
  'categories.actionArchiveHint': 'Move the message out of INBOX on the email server.',
  'categories.actionDelete': 'Delete',
  'categories.actionDeleteHint': 'Move the message to Trash on the email server.',
  'categories.actionMove': 'Move to folder…',
  'categories.actionMoveHint': 'Move into an IMAP folder you name on the email server.',
  'categories.actionRun': 'Run a command…',
  'categories.actionRunHint':
    'Run a shell command on your machine. The message is also left as-is.',
  'categories.moveSummary': 'Move to "{folder}"',
  'categories.runSummary': 'Run: {command}',
  'categories.nameRequired': 'Each category needs a name.',
  'categories.paramRequired': 'Fill in the folder or command for each action.',
  'categories.countUnread': 'Unread messages',
  'categories.countUnreadHint': 'Only count messages you haven’t read yet.',
  'categories.countTotal': 'Total messages',
  'categories.countTotalHint': 'Count every non-archived message in the category.',

  // Settings — about -----------------------------------------------------------
  'about.title': 'About',
  'about.descriptionPrefix': 'OpenMail is an open-source email client built by',
  'about.descriptionSuffix': '. Released under the MIT license.',
  'about.sourceCode': 'Source code',
  'about.viewOnGitHub': 'View on GitHub',
  'about.version': 'Version',
  'about.checkAgain': 'Check again',
  'about.checkForUpdates': 'Check for updates',
  'about.troubleshooting': 'Troubleshooting',
  'about.troubleshootingDescription':
    'Export a log bundle with version and device info to attach to a GitHub issue.',
  'about.exportLogs': 'Export logs',
  'about.logsSaved': 'Logs saved. Attach the file to your GitHub issue.',
  'about.logsExportFailed': "Couldn't export logs: {error}",
  'about.updateDev': 'Updates are only available in packaged builds.',
  'about.updateChecking': 'Checking for updates…',
  'about.updateLatest': "You're on the latest version.",
  'about.updateAvailableVersion': 'Update available: version {version}. Downloading…',
  'about.updateAvailable': 'Update available. Downloading…',
  'about.updateDownloadingPercent': 'Downloading update… {percent}%',
  'about.updateDownloading': 'Downloading update…',
  'about.updateDownloadedVersion':
    'Version {version} downloaded — it will install when you quit OpenMail.',
  'about.updateDownloaded': 'Update downloaded — it will install when you quit OpenMail.',
  'about.updateDownloadedManualVersion':
    'Version {version} downloaded. This build is not code-signed, so macOS cannot install it automatically — replace OpenMail.app with the downloaded copy by hand (see the update file opened in Finder).',
  'about.updateDownloadedManual':
    'Update downloaded. This build is not code-signed, so macOS cannot install it automatically — replace OpenMail.app with the downloaded copy by hand (see the update file opened in Finder).',
  'about.openDownloadedUpdate': 'Show downloaded update',
  'about.updateErrorWith': 'Update error: {message}',
  'about.updateError': 'Update error.',

  // Native (main process) -------------------------------------------------------
  'native.exportLogsDialog': 'Export OpenMail logs',
  'native.logFileFilter': 'Log file',

  // Errors shown to the user over IPC ------------------------------------------
  'errors.secureStorageStoreKey':
    'OS secure storage is not available; cannot store API key safely.',
  'errors.secureStorageReadKey': 'OS secure storage is not available; cannot read stored API key.',
  'errors.secureStorageStorePassword':
    'OS secure storage is not available; cannot store account password safely.',
  'errors.secureStorageReadPassword':
    'OS secure storage is not available; cannot read stored password.',
  'errors.secureStorageStoreCloud':
    'OS secure storage is not available; cannot store the cloud token safely.',
  'errors.ai.notConfigured': 'Set up your AI API endpoint in Settings first.',
  'errors.ai.noApiKey': 'This AI endpoint needs an API key — add one in Settings.',
  'errors.ai.draftDisabled': 'AI reply drafting is turned off in Settings → AI → AI features.',
  'errors.ai.digestDisabled': 'AI digests are turned off in Settings → AI → AI features.',
  'errors.ai.threadDisabled':
    'AI conversation summaries are turned off in Settings → AI → AI features.',
  'errors.ai.rewriteDisabled': 'AI proofread/rewrite is turned off in Settings → AI → AI features.',
  'errors.ai.noThread':
    'This message has no Message-Id, so it cannot be grouped into a conversation.',
  'errors.ai.testFailed': 'The endpoint did not answer ({status}): {message}',
  'errors.message.notFound': 'Message not found locally.',
  'errors.account.notFound': 'Account not found.',
  'errors.account.exists': 'An account for {email} already exists.',
  'errors.account.noPassword': 'No stored password for account {email}.',
  'errors.mail.hostRequired': '{kind} server address is required.',
  'errors.mail.portInvalid': '{kind} port must be a number between 1 and 65535.',
  'errors.imap.gmailAuth':
    'Gmail rejected the credentials. Make sure you used an app password (not your Google password) and that 2-Step Verification is enabled.',
  'errors.imap.icloudAuth':
    'iCloud rejected the credentials. Make sure you used an app-specific password and that two-factor authentication is enabled.',
  'errors.imap.outlookAuth':
    'Microsoft rejected the credentials. Use an app password — if that is also rejected, this account requires OAuth sign-in, which OpenMail does not support.',
  'errors.imap.yahooAuth':
    'Yahoo rejected the credentials. Generate an app password in Account security and use that instead of your regular password.',
  'errors.imap.fastmailAuth':
    'Fastmail rejected the credentials. Create an app password in Settings → Privacy & Security.',
  'errors.imap.zohoAuth':
    'Zoho rejected the credentials. Make sure IMAP access is enabled and, with two-factor authentication, that you used an app password.',
  'errors.imap.yandexAuth':
    'Yandex rejected the credentials. Enable IMAP in Mail settings and use an app password from Yandex ID → Security.',
  'errors.imap.protonAuth':
    'The Proton Bridge rejected the credentials. Start Proton Mail Bridge, use the host/port and password it shows, and keep the bridge running.',
  'errors.imap.qqAuth':
    'QQ Mail rejected the credentials. Enable IMAP/SMTP in Settings → Account and use the authorization code (授权码) instead of your QQ password.',
  'errors.imap.exmailAuth':
    'Tencent Exmail rejected the credentials. The admin console must enable IMAP/SMTP for the mailbox; the password is the one set in the admin console.',
  'errors.imap.neteaseAuth':
    '163/126 rejected the credentials. Enable IMAP/SMTP in Settings → POP3/IMAP/SMTP and use the authorization code (授权码), not your password.',
  'errors.imap.aliyunAuth':
    'Alibaba Mail rejected the credentials. Enable IMAP/SMTP in Mail settings and use the client-specific security password if one is set.',
  'errors.imap.sinaAuth':
    'Sina Mail rejected the credentials. Enable IMAP/SMTP in mailbox settings and use the authorization code shown there.',
  'errors.imap.authFailed': 'Authentication failed: {message}',
  'errors.imap.tlsFailed':
    'TLS handshake failed: {message}. Check the encryption mode — SSL/TLS and STARTTLS are not interchangeable.',
  'errors.imap.resolveHost': 'Could not resolve host: {message}',
  'errors.imap.unreachable': 'Could not reach IMAP server: {message}',
  'errors.smtp.authFailed': 'The outgoing server rejected the credentials: {message}',
  'errors.smtp.unreachable': 'Could not reach SMTP server: {message}',
  'errors.imap.noArchiveFolder': 'No archive folder found for {email}.',
  'errors.imap.noTrashFolder': 'No Trash folder found for {email}.',
  'errors.imap.notInArchive': 'Message not found in any archive folder for {email}.',
  'errors.contacts.unsupported': 'macOS Contacts are not available on this platform.',
  'errors.contacts.denied':
    'Contacts access was denied. Grant access in System Settings → Privacy & Security → Contacts.',
  'errors.contacts.notGranted': 'Contacts access not granted ({status}).',
  'errors.url.unsupported': 'Refusing to open non-http URL.',
  'errors.deviceSync.notConfigured': 'Cross-device sync is not configured.',
  'errors.deviceSync.missingFields': 'Fill in all required fields.',
  'errors.deviceSync.passphraseTooShort': 'The sync passphrase must be at least 8 characters.',
  'errors.deviceSync.missingPassphrase': 'Set a sync passphrase in Settings first.',
  'errors.deviceSync.wrongPassphrase':
    'The sync passphrase does not match the one used for the existing snapshots.',
  'errors.deviceSync.secureStorage':
    'Secure storage is unavailable, so credentials cannot be saved.',
  'errors.deviceSync.unsupportedTransport': 'This sync method is not available.',
  'errors.deviceSync.passphraseMismatch':
    "Another device's encrypted snapshot could not be decrypted. The sync passphrase must match the one used on that device."
}

export type EnDictionary = typeof en
