package com.rodgervvv.openmail.mail

import com.rodgervvv.openmail.domain.*
import com.sun.mail.imap.IMAPFolder
import com.sun.mail.imap.IMAPMessage
import com.sun.mail.imap.IMAPStore
import com.sun.mail.smtp.SMTPSendFailedException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.net.SocketTimeoutException
import java.util.Date
import java.util.Properties
import javax.mail.*
import javax.mail.internet.InternetAddress
import javax.mail.internet.MimeBodyPart
import javax.mail.internet.MimeMessage
import javax.mail.internet.MimeMultipart
import javax.mail.search.HeaderTerm

/** IMAP/SMTP over the Android build of JavaMail, including mandatory STARTTLS. */
class AndroidMailTransport : MailTransport {
    override suspend fun verifyIncoming(account: MailAccount, password: String) = withContext(Dispatchers.IO) {
        withStore(account, password) { store ->
            val inbox = requireFolder(store, MessageFolder.INBOX)
            withFolder(inbox, Folder.READ_ONLY) { checkValidity(it) }
            Unit
        }
    }

    override suspend fun verifyOutgoing(account: MailAccount, password: String) = withContext(Dispatchers.IO) {
        withSmtp(account, password) { _, _ -> Unit }
    }

    override suspend fun fetch(
        account: MailAccount,
        password: String,
        folder: MessageFolder,
        cache: FolderCache?,
        limit: Int,
        older: Boolean,
    ): FetchedFolder = withContext(Dispatchers.IO) {
        withStore(account, password) { store ->
            val selected = findFolder(store, folder)
            if (selected == null) {
                if (folder == MessageFolder.INBOX) throw missingFolder(folder)
                return@withStore FetchedFolder(null)
            }
            withFolder(selected, Folder.READ_ONLY) { opened ->
                val validity = checkValidity(opened)
                val all = opened.messages
                val profile = FetchProfile().apply {
                    add(UIDFolder.FetchProfileItem.UID)
                    add(FetchProfile.Item.FLAGS)
                }
                val byUid = linkedMapOf<Long, Message>()
                val flags = linkedMapOf<Long, RemoteFlags>()
                for (chunk in all.toList().chunked(500)) {
                    opened.fetch(chunk.toTypedArray(), profile)
                    for (message in chunk) {
                        if (message.isExpunged) continue
                        val uid = opened.getUID(message)
                        if (uid <= 0) throw protocol("The server omitted a message UID")
                        byUid[uid] = message
                        flags[uid] = RemoteFlags(message.isSet(Flags.Flag.SEEN), message.isSet(Flags.Flag.FLAGGED))
                    }
                }
                val current = cache?.takeIf { it.uidValidity == validity }
                val sorted = byUid.keys.sorted()
                val known = current?.uids.orEmpty()
                val maxCached = known.maxOrNull()
                val minCached = known.minOrNull()
                val newUids = when {
                    current == null || known.isEmpty() -> sorted.takeLast(limit)
                    else -> sorted.filter { it > (maxCached ?: 0) && it !in known }
                }
                val olderUids = if (older && minCached != null) {
                    sorted.filter { it < minCached && it !in known }.takeLast(limit)
                } else emptyList()
                val picked = (newUids + olderUids).distinct()
                val rows = mutableListOf<MailMessage>()
                for (chunk in picked.chunked(50)) {
                    val messages = chunk.mapNotNull(byUid::get)
                    opened.fetch(messages.toTypedArray(), FetchProfile().apply {
                        add(FetchProfile.Item.ENVELOPE)
                        add(FetchProfile.Item.CONTENT_INFO)
                    })
                    for (message in messages) {
                        if (message.isExpunged) continue
                        rows += readMail(account, folder, validity, opened.getUID(message), message)
                    }
                }
                FetchedFolder(validity, rows, flags)
            }
        }
    }

    override suspend fun fetchMessage(account: MailAccount, password: String, message: MailMessage): MailMessage =
        withContext(Dispatchers.IO) {
            withStore(account, password) { store ->
                withFolder(requireFolder(store, message.folder), Folder.READ_ONLY) { folder ->
                    val remote = exactMessage(folder, message)
                    readMail(account, message.folder, message.uidValidity, message.uid, remote)
                }
            }
        }

    override suspend fun setSeen(account: MailAccount, password: String, message: MailMessage, seen: Boolean) =
        setFlag(account, password, message, Flags.Flag.SEEN, seen)

    override suspend fun setFlagged(account: MailAccount, password: String, message: MailMessage, flagged: Boolean) =
        setFlag(account, password, message, Flags.Flag.FLAGGED, flagged)

    private suspend fun setFlag(account: MailAccount, password: String, message: MailMessage, flag: Flags.Flag, enabled: Boolean) =
        withContext(Dispatchers.IO) {
            withStore(account, password) { store ->
                withFolder(requireFolder(store, message.folder), Folder.READ_WRITE) { folder ->
                    exactMessage(folder, message).setFlag(flag, enabled)
                }
            }
        }

    override suspend fun move(account: MailAccount, password: String, message: MailMessage, target: MessageFolder): MailMessage? =
        withContext(Dispatchers.IO) {
            withStore(account, password) { store ->
                val source = requireFolder(store, message.folder)
                val destination = findFolder(store, target) ?: if (target == MessageFolder.ARCHIVE) {
                    (store.getFolder("Archive") as IMAPFolder).also {
                        if (!it.exists() && !it.create(Folder.HOLDS_MESSAGES)) throw missingFolder(target)
                    }
                } else throw missingFolder(target)
                if (source.fullName == destination.fullName) return@withStore message

                val mapping = withFolder(source, Folder.READ_WRITE) { opened ->
                    val remote = exactMessage(opened, message)
                    when {
                        store.hasCapability("MOVE") && store.hasCapability("UIDPLUS") ->
                            opened.moveUIDMessages(arrayOf(remote), destination).firstOrNull()
                        store.hasCapability("MOVE") -> {
                            opened.moveMessages(arrayOf(remote), destination)
                            null
                        }
                        store.hasCapability("UIDPLUS") -> {
                            // UID EXPUNGE targets this message only. Never expunge another client's deletions.
                            val copied = opened.copyUIDMessages(arrayOf(remote), destination).firstOrNull()
                            remote.setFlag(Flags.Flag.DELETED, true)
                            opened.expunge(arrayOf(remote))
                            copied
                        }
                        else -> throw protocol("This server does not support safe archive moves")
                    }
                }
                if (mapping != null && mapping.uid > 0 && mapping.uidvalidity > 0) {
                    return@withStore message.copy(folder = target, uidValidity = mapping.uidvalidity, uid = mapping.uid)
                }
                // Some servers omit COPYUID. Reidentify the destination only if one exact Message-ID matches.
                val id = message.messageId ?: return@withStore null
                withFolder(destination, Folder.READ_ONLY) { opened ->
                    val matches = opened.search(HeaderTerm("Message-ID", id)).filter {
                        MimeParser.canonicalMessageId(it.getHeader("Message-ID")?.firstOrNull()) == id
                    }
                    if (matches.size != 1) null else message.copy(
                        folder = target,
                        uidValidity = checkValidity(opened),
                        uid = opened.getUID(matches.single()),
                    )
                }
            }
        }

    override suspend fun send(account: MailAccount, password: String, draft: EmailDraft) = withContext(Dispatchers.IO) {
        withSmtp(account, password) { smtp, session ->
            val message = buildMessage(session, account, draft)
            try {
                smtp.sendMessage(message, message.allRecipients)
            } catch (error: MessagingException) {
                val sent = (error as? SendFailedException)?.validSentAddresses.orEmpty()
                val reject = error as? SMTPSendFailedException
                if (sent.isEmpty() && reject != null && reject.returnCode in 400..599) {
                    throw protocol("SMTP rejected the message (${reject.returnCode})")
                }
                if (sent.isEmpty() && error is SendFailedException && !error.invalidAddresses.isNullOrEmpty()) {
                    throw protocol("One or more recipients were rejected")
                }
                // An interrupted transaction can already be accepted by the server. Never automatically resend.
                throw OpenMailException(OpenMailException.Kind.SEND_UNCONFIRMED, "The server may have accepted this message. Check Sent before retrying.", error)
            }
        }
    }

    private fun readMail(account: MailAccount, folder: MessageFolder, validity: Long, uid: Long, message: Message): MailMessage {
        (message as? IMAPMessage)?.setPeek(true)
        val parsed = MimeParser.parseMessage(message)
        val date = message.receivedDate?.time ?: parsed.dateMs.takeIf { it > 0 } ?: System.currentTimeMillis()
        val text = parsed.text ?: parsed.html?.let(MimeParser::stripHTML)
        val code = MimeParser.extractVerificationCode("${parsed.subject.orEmpty()}\n${text.orEmpty()}")
        return MailMessage(
            accountId = account.id, folder = folder, uidValidity = validity, uid = uid,
            messageId = parsed.messageId, subject = parsed.subject, from = parsed.from, to = parsed.to, cc = parsed.cc,
            dateMs = date, seen = message.isSet(Flags.Flag.SEEN), flagged = message.isSet(Flags.Flag.FLAGGED),
            snippet = text?.trim()?.replace(Regex("\\s+"), " ")?.take(240), bodyText = parsed.text,
            bodyHtml = parsed.html, hasAttachments = parsed.hasAttachments,
            verificationCode = code, verificationPlatform = parsed.from?.displayName?.takeIf { code != null },
            verificationExpiresAt = code?.let { date + 10 * 60_000L },
        )
    }

    private fun findFolder(store: IMAPStore, kind: MessageFolder): IMAPFolder? {
        if (kind == MessageFolder.INBOX) return (store.getFolder("INBOX") as? IMAPFolder)?.takeIf { it.exists() }
        val attribute = when (kind) {
            MessageFolder.SENT -> "\\Sent"
            MessageFolder.DRAFTS -> "\\Drafts"
            MessageFolder.ARCHIVE -> "\\Archive"
            else -> "\\Inbox"
        }
        val all = store.defaultFolder.list("*").filterIsInstance<IMAPFolder>()
        val selectable = all.filter { it.type and Folder.HOLDS_MESSAGES != 0 }
        selectable.firstOrNull { it.attributes.any { name -> name.equals(attribute, true) } }?.let { return it }
        for (candidate in kind.candidates) {
            selectable.firstOrNull { it.fullName.equals(candidate, true) || it.name.equals(candidate, true) }?.let { return it }
        }
        if (kind == MessageFolder.ARCHIVE) {
            selectable.firstOrNull { it.attributes.any { name -> name.equals("\\All", true) } }?.let { return it }
        }
        return null
    }

    private fun requireFolder(store: IMAPStore, kind: MessageFolder): IMAPFolder = findFolder(store, kind) ?: throw missingFolder(kind)

    private fun exactMessage(folder: IMAPFolder, ref: MailMessage): Message {
        if (checkValidity(folder) != ref.uidValidity) throw stale()
        return folder.getMessageByUID(ref.uid)?.takeUnless { it.isExpunged } ?: throw stale()
    }

    private fun checkValidity(folder: IMAPFolder): Long = folder.uidValidity.takeIf { it > 0 }
        ?: throw protocol("Server did not supply UIDVALIDITY")

    private fun <T> withStore(account: MailAccount, password: String, action: (IMAPStore) -> T): T {
        requireEncrypted(account.imap)
        val name = if (account.imap.encryption == MailEncryption.SSL) "imaps" else "imap"
        val session = Session.getInstance(properties(name, account.imap))
        val store = session.getStore(name) as IMAPStore
        try {
            store.connect(account.imap.host, account.imap.port, account.loginUser, password)
            return action(store)
        } catch (error: MessagingException) {
            throw classify(error)
        } finally { if (store.isConnected) runCatching { store.close() } }
    }

    private fun <T> withFolder(folder: IMAPFolder, mode: Int, action: (IMAPFolder) -> T): T {
        folder.open(mode)
        try { return action(folder) } finally { if (folder.isOpen) runCatching { folder.close(false) } }
    }

    private fun <T> withSmtp(account: MailAccount, password: String, action: (Transport, Session) -> T): T {
        requireEncrypted(account.smtp)
        val name = if (account.smtp.encryption == MailEncryption.SSL) "smtps" else "smtp"
        val session = Session.getInstance(properties(name, account.smtp).apply {
            put("mail.$name.auth", "true")
            put("mail.$name.sendpartial", "false")
            put("mail.$name.quitwait", "false")
        })
        val smtp = session.getTransport(name)
        try {
            smtp.connect(account.smtp.host, account.smtp.port, account.loginUser, password)
            return action(smtp, session)
        } catch (error: MessagingException) {
            throw classify(error)
        } finally { if (smtp.isConnected) runCatching { smtp.close() } }
    }

    companion object {
        internal fun requireEncrypted(endpoint: ServerEndpoint) {
            if (endpoint.encryption != MailEncryption.SSL && endpoint.encryption != MailEncryption.STARTTLS) {
                throw OpenMailException(OpenMailException.Kind.INVALID_INPUT, "Mail servers must use SSL/TLS or STARTTLS. Unencrypted connections are disabled.")
            }
        }

        internal fun properties(protocol: String, endpoint: ServerEndpoint): Properties = Properties().apply {
            put("mail.$protocol.host", endpoint.host)
            put("mail.$protocol.port", endpoint.port.toString())
            put("mail.$protocol.connectiontimeout", "15000")
            put("mail.$protocol.timeout", "30000")
            put("mail.$protocol.writetimeout", "30000")
            put("mail.$protocol.ssl.enable", (endpoint.encryption == MailEncryption.SSL).toString())
            put("mail.$protocol.ssl.checkserveridentity", "true")
            put("mail.$protocol.starttls.enable", (endpoint.encryption == MailEncryption.STARTTLS).toString())
            put("mail.$protocol.starttls.required", (endpoint.encryption == MailEncryption.STARTTLS).toString())
            put("mail.$protocol.peek", "true")
            put("mail.$protocol.partialfetch", "true")
            put("mail.$protocol.fetchsize", "65536")
        }

        internal fun buildMessage(session: Session, account: MailAccount, draft: EmailDraft): MimeMessage {
            val id = draft.submitId ?: draft.id
            val message = object : MimeMessage(session) {
                override fun updateMessageID() { setHeader("Message-ID", "<$id@openmail.local>") }
            }
            message.setFrom(InternetAddress(account.email))
            message.setRecipients(Message.RecipientType.TO, draft.to.map(::internetAddress).toTypedArray())
            if (draft.cc.isNotEmpty()) message.setRecipients(Message.RecipientType.CC, draft.cc.map(::internetAddress).toTypedArray())
            message.setSubject(draft.subject.replace(Regex("[\\r\\n]"), " "), "UTF-8")
            message.sentDate = Date()
            MimeParser.canonicalMessageId(draft.inReplyToMessageId)?.let { parent ->
                if (!parent.contains('\r') && !parent.contains('\n')) {
                    message.setHeader("In-Reply-To", parent)
                    message.setHeader("References", parent)
                }
            }
            if (draft.bodyHtml != null) {
                message.setContent(MimeMultipart("alternative").apply {
                    addBodyPart(MimeBodyPart().apply { setText(draft.bodyText, "UTF-8") })
                    addBodyPart(MimeBodyPart().apply { setContent(draft.bodyHtml, "text/html; charset=UTF-8") })
                })
            } else message.setText(draft.bodyText, "UTF-8")
            message.saveChanges()
            return message
        }

        private fun internetAddress(address: EmailAddress): InternetAddress = InternetAddress(address.address, address.name, "UTF-8").apply { validate() }

        private fun classify(error: MessagingException): OpenMailException {
            val kind = when {
                error is AuthenticationFailedException -> OpenMailException.Kind.AUTHENTICATION
                error is FolderNotFoundException || error is SendFailedException -> OpenMailException.Kind.PROTOCOL
                error.nextException is SocketTimeoutException || error.cause is SocketTimeoutException -> OpenMailException.Kind.CONNECTION
                else -> OpenMailException.Kind.CONNECTION
            }
            val description = when (kind) {
                OpenMailException.Kind.AUTHENTICATION -> "Mail server rejected the login. Check the app password and username."
                OpenMailException.Kind.PROTOCOL -> "The mail server rejected the request."
                else -> "Could not complete the connection to the mail server. Check the server, network, and encryption settings."
            }
            return OpenMailException(kind, description, error)
        }

        private fun missingFolder(folder: MessageFolder) = protocol("${folder.name.lowercase()} folder is unavailable")
        private fun protocol(message: String) = OpenMailException(OpenMailException.Kind.PROTOCOL, message)
        private fun stale() = OpenMailException(OpenMailException.Kind.STALE_MESSAGE, "This message is no longer available under the same server identity. Refresh the mailbox.")
    }
}
