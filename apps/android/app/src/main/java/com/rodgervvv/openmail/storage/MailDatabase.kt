package com.rodgervvv.openmail.storage

import android.content.ContentValues
import android.content.Context
import android.database.Cursor
import android.database.sqlite.SQLiteDatabase
import android.database.sqlite.SQLiteOpenHelper
import com.rodgervvv.openmail.domain.*
import com.rodgervvv.openmail.mail.MimeParser
import org.json.JSONArray
import org.json.JSONObject
import org.json.JSONTokener

/** Versioned private SQLite cache. All message mutations use the complete server identity. */
class MailDatabase(context: Context, name: String = "openmail-cache.sqlite") :
    SQLiteOpenHelper(context, name, null, 1) {

    override fun onConfigure(db: SQLiteDatabase) {
        db.setForeignKeyConstraintsEnabled(true)
    }

    override fun onCreate(db: SQLiteDatabase) {
        db.execSQL(
            """CREATE TABLE accounts (
            id TEXT PRIMARY KEY, display_name TEXT NOT NULL, email TEXT NOT NULL, username TEXT NOT NULL,
            provider_id TEXT NOT NULL, imap_host TEXT NOT NULL, imap_port INTEGER NOT NULL, imap_encryption TEXT NOT NULL,
            smtp_host TEXT NOT NULL, smtp_port INTEGER NOT NULL, smtp_encryption TEXT NOT NULL, created_at INTEGER NOT NULL)""",
        )
        db.execSQL(
            """CREATE TABLE messages (
            account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
            folder TEXT NOT NULL, uid_validity INTEGER NOT NULL, uid INTEGER NOT NULL,
            message_id TEXT, subject TEXT, from_name TEXT, from_address TEXT,
            to_json TEXT NOT NULL, cc_json TEXT NOT NULL, date_ms INTEGER NOT NULL,
            seen INTEGER NOT NULL, flagged INTEGER NOT NULL, snippet TEXT, body_text TEXT, body_html TEXT,
            has_attachments INTEGER NOT NULL, category_id TEXT, ai_summary TEXT, ai_priority TEXT,
            ai_needs_reply INTEGER NOT NULL, completed_at INTEGER, archived_at INTEGER,
            verification_code TEXT, verification_platform TEXT, verification_expires_at INTEGER,
            PRIMARY KEY(account_id, folder, uid_validity, uid))""",
        )
        db.execSQL("CREATE INDEX idx_messages_date ON messages(account_id, folder, date_ms DESC)")
        db.execSQL("CREATE INDEX idx_messages_message_id ON messages(message_id)")
        db.execSQL(
            """CREATE TABLE folders (
            account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
            folder TEXT NOT NULL, uid_validity INTEGER NOT NULL, has_older INTEGER NOT NULL DEFAULT 0,
            PRIMARY KEY(account_id, folder))""",
        )
        db.execSQL(
            """CREATE TABLE categories (
            id TEXT PRIMARY KEY, name TEXT NOT NULL, instructions TEXT NOT NULL, action TEXT NOT NULL,
            action_parameter TEXT, icon TEXT NOT NULL, count_mode TEXT NOT NULL, position INTEGER NOT NULL, updated_at INTEGER NOT NULL)""",
        )
        db.execSQL(
            """CREATE TABLE drafts (
            id TEXT PRIMARY KEY, account_id TEXT NOT NULL, to_json TEXT NOT NULL, cc_json TEXT NOT NULL,
            to_input TEXT, cc_input TEXT, subject TEXT NOT NULL, body_text TEXT NOT NULL, body_html TEXT,
            in_reply_to TEXT, revision INTEGER NOT NULL, updated_at INTEGER NOT NULL,
            status TEXT NOT NULL, submit_id TEXT)""",
        )
        db.execSQL(
            """CREATE TABLE board_actions (
            board_id TEXT NOT NULL, account_id TEXT NOT NULL, folder TEXT NOT NULL, uid_validity INTEGER NOT NULL, uid INTEGER NOT NULL,
            action TEXT NOT NULL, updated_at INTEGER NOT NULL,
            PRIMARY KEY(board_id, account_id, folder, uid_validity, uid),
            FOREIGN KEY(account_id, folder, uid_validity, uid) REFERENCES messages(account_id, folder, uid_validity, uid) ON DELETE CASCADE)""",
        )
        db.execSQL("CREATE TABLE sync_records (key TEXT PRIMARY KEY, updated_at INTEGER NOT NULL, deleted_at INTEGER, value_json TEXT)")
        db.execSQL("CREATE TABLE settings (key TEXT PRIMARY KEY, value_json TEXT NOT NULL)")
    }

    override fun onUpgrade(db: SQLiteDatabase, oldVersion: Int, newVersion: Int) {
        error("No migration from $oldVersion to $newVersion")
    }

    private inline fun <T> transaction(operation: (SQLiteDatabase) -> T): T {
        val db = writableDatabase
        db.beginTransaction()
        try {
            val result = operation(db)
            db.setTransactionSuccessful()
            return result
        } finally { db.endTransaction() }
    }

    fun saveAccount(account: MailAccount) {
        val values = ContentValues().apply {
            put("id", account.id); put("display_name", account.displayName); put("email", account.email)
            put("username", account.username); put("provider_id", account.providerId); put("created_at", account.createdAt)
            put("imap_host", account.imap.host); put("imap_port", account.imap.port); put("imap_encryption", account.imap.encryption.wire)
            put("smtp_host", account.smtp.host); put("smtp_port", account.smtp.port); put("smtp_encryption", account.smtp.encryption.wire)
        }
        transaction { db ->
            if (db.update("accounts", values, "id=?", arrayOf(account.id)) == 0) db.insertOrThrow("accounts", null, values)
        }
    }

    fun listAccounts(): List<MailAccount> = readableDatabase.query(
        "accounts", null, null, null, null, null, "created_at, id",
    ).use { cursor ->
        cursor.rows { row -> MailAccount(
            id = row.text("id")!!, displayName = row.text("display_name").orEmpty(), email = row.text("email")!!,
            username = row.text("username").orEmpty(), providerId = row.text("provider_id") ?: "custom",
            imap = ServerEndpoint(row.text("imap_host")!!, row.int("imap_port")!!, MailEncryption.parse(row.text("imap_encryption"))),
            smtp = ServerEndpoint(row.text("smtp_host")!!, row.int("smtp_port")!!, MailEncryption.parse(row.text("smtp_encryption"))),
            createdAt = row.long("created_at")!!,
        ) }
    }

    fun deleteAccount(id: String) = transaction { db ->
        db.delete("drafts", "account_id=?", arrayOf(id))
        db.delete("accounts", "id=?", arrayOf(id))
        Unit
    }

    fun folderCache(accountId: String, folder: MessageFolder): FolderCache? {
        val validity = readableDatabase.query(
            "folders", arrayOf("uid_validity"), "account_id=? AND folder=?", arrayOf(accountId, folder.wire), null, null, null,
        ).use { if (it.moveToFirst()) it.getLong(0) else null } ?: return null
        val uids = readableDatabase.query(
            "messages", arrayOf("uid"), "account_id=? AND folder=? AND uid_validity=?",
            arrayOf(accountId, folder.wire, validity.toString()), null, null, null,
        ).use { it.rows { row -> row.getLong(0) }.toSet() }
        return FolderCache(validity, uids)
    }

    fun hasOlder(accountId: String?, folder: MessageFolder): Boolean {
        val clause = "folder=? AND has_older=1" + if (accountId == null) "" else " AND account_id=?"
        val args = if (accountId == null) arrayOf(folder.wire) else arrayOf(folder.wire, accountId)
        return readableDatabase.rawQuery("SELECT 1 FROM folders WHERE $clause LIMIT 1", args).use { it.moveToFirst() }
    }

    /** A successful remote listing can replace an epoch and reconcile deletions. A failed listing never changes mail. */
    fun applyFetchedFolder(accountId: String, folder: MessageFolder, batch: FetchedFolder): Int {
        val validity = batch.uidValidity ?: return 0
        require(validity > 0)
        require(batch.messages.all { it.accountId == accountId && it.folder == folder && it.uidValidity == validity })
        return transaction { db ->
            val existing = folderCache(accountId, folder)
            if (existing?.uidValidity != validity) {
                db.delete("messages", "account_id=? AND folder=? AND uid_validity<>?", arrayOf(accountId, folder.wire, validity.toString()))
            }
            val known = existing?.takeIf { it.uidValidity == validity }?.uids.orEmpty()
            val added = batch.messages.count { it.uid !in known }
            for (uid in known - batch.flags.keys) {
                // Completed records stay available locally while their server copy disappears.
                db.delete("messages", "$IDENTITY AND completed_at IS NULL", identity(accountId, folder, validity, uid))
            }
            batch.messages.forEach { upsertMessage(db, it) }
            for ((uid, flags) in batch.flags) {
                if (uid in known) db.update("messages", ContentValues().apply {
                    put("seen", flags.seen.asInt); put("flagged", flags.flagged.asInt)
                }, IDENTITY, identity(accountId, folder, validity, uid))
            }
            val loaded = (known intersect batch.flags.keys) + batch.messages.map { it.uid }
            val more = batch.flags.keys.any { it !in loaded }
            db.insertWithOnConflict("folders", null, ContentValues().apply {
                put("account_id", accountId); put("folder", folder.wire)
                put("uid_validity", validity); put("has_older", more.asInt)
            }, SQLiteDatabase.CONFLICT_REPLACE)
            added
        }
    }

    fun upsertMessages(messages: Collection<MailMessage>) = transaction { db ->
        messages.forEach { upsertMessage(db, it) }
    }

    private fun upsertMessage(db: SQLiteDatabase, incoming: MailMessage) {
        val old = message(incoming.id)
        val overlay = incoming.messageId?.let { syncRecord("ovl:$it") }?.takeIf { it.deletedAt == null }?.value?.asObject()
        val priority = overlay?.get("aiPriority")?.asText()?.let(AiPriority::parse)
            ?: old?.aiPriority ?: incoming.aiPriority
        val code = incoming.verificationCode ?: old?.verificationCode
        val verification = code != null || old?.verificationPlatform != null || incoming.verificationPlatform != null
        val values = ContentValues().apply {
            put("account_id", incoming.accountId); put("folder", incoming.folder.wire)
            put("uid_validity", incoming.uidValidity); put("uid", incoming.uid)
            put("message_id", incoming.messageId); put("subject", incoming.subject)
            put("from_name", incoming.from?.name); put("from_address", incoming.from?.address)
            put("to_json", encodeAddresses(incoming.to)); put("cc_json", encodeAddresses(incoming.cc))
            put("date_ms", incoming.dateMs); put("seen", incoming.seen.asInt); put("flagged", incoming.flagged.asInt)
            put("snippet", incoming.snippet ?: old?.snippet)
            put("body_text", incoming.bodyText ?: old?.bodyText); put("body_html", incoming.bodyHtml ?: old?.bodyHtml)
            put("has_attachments", (incoming.hasAttachments || old?.hasAttachments == true).asInt)
            put("category_id", if (overlay != null) overlay["categoryId"]?.asText() else old?.categoryId ?: incoming.categoryId)
            put("ai_summary", if (overlay != null) overlay["aiSummary"]?.asText() else old?.aiSummary ?: incoming.aiSummary)
            put("ai_priority", if (verification && priority == AiPriority.HIGH) "normal" else priority?.wire)
            val needsReply = if (overlay != null) overlay["aiNeedsReply"]?.asBool() ?: false else old?.aiNeedsReply ?: incoming.aiNeedsReply
            put("ai_needs_reply", (needsReply && !verification).asInt)
            put("completed_at", old?.completedAt ?: incoming.completedAt); put("archived_at", old?.archivedAt ?: incoming.archivedAt)
            put("verification_code", code)
            put("verification_platform", incoming.verificationPlatform ?: old?.verificationPlatform)
            put("verification_expires_at", incoming.verificationExpiresAt ?: old?.verificationExpiresAt)
        }
        val args = identity(incoming)
        if (db.update("messages", values, IDENTITY, args) == 0) db.insertOrThrow("messages", null, values)
    }

    fun messages(
        accountId: String? = null,
        folder: MessageFolder? = null,
        view: MailView? = null,
        search: String? = null,
    ): List<MailMessage> {
        val clauses = mutableListOf<String>()
        val args = mutableListOf<String>()
        accountId?.let { clauses += "account_id=?"; args += it }
        folder?.let { clauses += "folder=?"; args += it.wire }
        when (view) {
            MailView.INBOX -> clauses += "folder='inbox' AND completed_at IS NULL AND archived_at IS NULL"
            MailView.UNREAD -> clauses += "folder='inbox' AND seen=0 AND completed_at IS NULL AND archived_at IS NULL"
            MailView.FLAGGED -> clauses += "flagged=1 AND completed_at IS NULL AND archived_at IS NULL"
            MailView.DRAFTS -> clauses += "folder='drafts'"
            MailView.SENT -> clauses += "folder='sent'"
            MailView.COMPLETED -> clauses += "completed_at IS NOT NULL AND archived_at IS NULL"
            MailView.ARCHIVED -> clauses += "(folder='archive' OR archived_at IS NOT NULL)"
            null -> Unit
        }
        if (!search.isNullOrBlank()) {
            clauses += "(COALESCE(subject,'') LIKE ? OR COALESCE(snippet,'') LIKE ? OR COALESCE(from_address,'') LIKE ? OR COALESCE(from_name,'') LIKE ?)"
            repeat(4) { args += "%${search.trim()}%" }
        }
        return readableDatabase.query(
            "messages", LIST_COLUMNS, clauses.takeIf { it.isNotEmpty() }?.joinToString(" AND "),
            args.toTypedArray().takeIf { it.isNotEmpty() }, null, null, "date_ms DESC, uid DESC",
        ).use { cursor -> cursor.rows(::readMessage) }
    }

    fun message(id: String): MailMessage? {
        val fields = id.split(':', limit = 4)
        if (fields.size != 4) return null
        return readableDatabase.query("messages", null, IDENTITY, fields.toTypedArray(), null, null, null)
            .use { cursor -> if (cursor.moveToFirst()) readMessage(cursor) else null }
    }

    private fun readMessage(row: Cursor): MailMessage = MailMessage(
        accountId = row.text("account_id")!!, folder = MessageFolder.parse(row.text("folder"))!!,
        uidValidity = row.long("uid_validity")!!, uid = row.long("uid")!!,
        messageId = row.text("message_id"), subject = row.text("subject"),
        from = row.text("from_address")?.let { EmailAddress(row.text("from_name"), it) },
        to = decodeAddresses(row.text("to_json")), cc = decodeAddresses(row.text("cc_json")),
        dateMs = row.long("date_ms") ?: 0, seen = row.int("seen") == 1, flagged = row.int("flagged") == 1,
        snippet = row.text("snippet"), bodyText = row.text("body_text"), bodyHtml = row.text("body_html"),
        hasAttachments = row.int("has_attachments") == 1, categoryId = row.text("category_id"),
        aiSummary = row.text("ai_summary"), aiPriority = AiPriority.parse(row.text("ai_priority")),
        aiNeedsReply = row.int("ai_needs_reply") == 1, completedAt = row.long("completed_at"), archivedAt = row.long("archived_at"),
        verificationCode = row.text("verification_code"), verificationPlatform = row.text("verification_platform"),
        verificationExpiresAt = row.long("verification_expires_at"),
    )

    fun updateFlags(message: MailMessage, seen: Boolean? = null, flagged: Boolean? = null) {
        val values = ContentValues()
        seen?.let { values.put("seen", it.asInt) }
        flagged?.let { values.put("flagged", it.asInt) }
        if (values.size() > 0) updateMessage(message, values)
    }

    fun setCompleted(message: MailMessage, at: Long?) = updateMessage(message, ContentValues().apply { put("completed_at", at) })

    fun moveConfirmed(source: MailMessage, destination: MailMessage?) = transaction { db ->
        val full = message(source.id) ?: source
        db.delete("messages", IDENTITY, identity(source))
        if (destination != null) {
            upsertMessage(db, full.copy(
                folder = destination.folder, uid = destination.uid, uidValidity = destination.uidValidity,
                completedAt = null, archivedAt = if (destination.folder == MessageFolder.ARCHIVE) System.currentTimeMillis() else null,
            ))
        }
    }

    private fun updateMessage(message: MailMessage, values: ContentValues) {
        if (writableDatabase.update("messages", values, IDENTITY, identity(message)) == 0) {
            throw OpenMailException(OpenMailException.Kind.STALE_MESSAGE, "This message is no longer cached. Refresh the mailbox.")
        }
    }

    fun setAi(message: MailMessage, summary: String?, priority: AiPriority?, needsReply: Boolean, categoryId: String?) =
        transaction { db ->
            val current = message(message.id) ?: throw OpenMailException(OpenMailException.Kind.STALE_MESSAGE, "Message is unavailable")
            val valid = if (current.isVerification && priority == AiPriority.HIGH) AiPriority.NORMAL else priority
            val reply = needsReply && !current.isVerification
            db.update("messages", ContentValues().apply {
                put("ai_summary", summary); put("ai_priority", valid?.wire)
                put("ai_needs_reply", reply.asInt); put("category_id", categoryId)
            }, IDENTITY, identity(message))
            val messageId = MimeParser.canonicalMessageId(current.messageId)
            if (messageId != null) {
                val record = SyncRecord(System.currentTimeMillis(), value = SyncValue.objectValue(
                    "categoryId" to (categoryId?.let(SyncValue::Text) ?: SyncValue.Null),
                    "aiSummary" to (summary?.let(SyncValue::Text) ?: SyncValue.Null),
                    "aiPriority" to (valid?.wire?.let(SyncValue::Text) ?: SyncValue.Null),
                    "aiNeedsReply" to SyncValue.Bool(reply),
                ))
                storeSyncRecord(db, "ovl:$messageId", record)
                applyOverlay(db, messageId, record)
            }
        }

    fun saveDraft(draft: EmailDraft) = transaction { db ->
        val existing = draft(draft.id)
        if (existing != null && (existing.status != "draft" || existing.revision > draft.revision)) return@transaction
        writeDraft(db, draft.copy(status = "draft"))
    }

    fun beginSending(draft: EmailDraft): EmailDraft = transaction { db ->
        val existing = draft(draft.id)
        if (existing != null && existing.status != "draft") {
            throw OpenMailException(OpenMailException.Kind.SEND_UNCONFIRMED, "This draft has already been submitted. Check Sent before sending again.")
        }
        if (existing != null && existing.revision > draft.revision) {
            throw OpenMailException(OpenMailException.Kind.INVALID_INPUT, "The draft was updated. Open the latest revision.")
        }
        val sending = draft.copy(status = "sending", submitId = draft.submitId ?: java.util.UUID.randomUUID().toString(), updatedAt = System.currentTimeMillis())
        writeDraft(db, sending)
        sending
    }

    fun finishSending(draft: EmailDraft, status: String) = transaction { db ->
        val existing = draft(draft.id)
        if (existing?.status == "sending" && existing.submitId == draft.submitId) {
            writeDraft(db, draft.copy(status = status, updatedAt = System.currentTimeMillis(), submitId = if (status == "draft") null else draft.submitId))
        }
    }

    fun recoverInterruptedSends() {
        writableDatabase.update("drafts", ContentValues().apply { put("status", "unknown") }, "status='sending'", null)
    }

    private fun writeDraft(db: SQLiteDatabase, draft: EmailDraft) {
        db.insertWithOnConflict("drafts", null, ContentValues().apply {
            put("id", draft.id); put("account_id", draft.accountId); put("to_json", encodeAddresses(draft.to)); put("cc_json", encodeAddresses(draft.cc))
            put("to_input", draft.toInput); put("cc_input", draft.ccInput)
            put("subject", draft.subject); put("body_text", draft.bodyText); put("body_html", draft.bodyHtml); put("in_reply_to", draft.inReplyToMessageId)
            put("revision", draft.revision); put("updated_at", draft.updatedAt); put("status", draft.status); put("submit_id", draft.submitId)
        }, SQLiteDatabase.CONFLICT_REPLACE)
    }

    fun draft(id: String): EmailDraft? = readableDatabase.query("drafts", null, "id=?", arrayOf(id), null, null, null)
        .use { if (it.moveToFirst()) readDraft(it) else null }

    fun drafts(includeSent: Boolean = false): List<EmailDraft> = readableDatabase.query(
        "drafts", null, if (includeSent) null else "status<>'sent'", null, null, null, "updated_at DESC",
    ).use { it.rows(::readDraft) }

    private fun readDraft(row: Cursor): EmailDraft = EmailDraft(
        id = row.text("id")!!, accountId = row.text("account_id")!!,
        to = decodeAddresses(row.text("to_json")), cc = decodeAddresses(row.text("cc_json")),
        subject = row.text("subject").orEmpty(), bodyText = row.text("body_text").orEmpty(), bodyHtml = row.text("body_html"),
        inReplyToMessageId = row.text("in_reply_to"), revision = row.long("revision") ?: 1, updatedAt = row.long("updated_at") ?: 0,
        status = row.text("status") ?: "draft", submitId = row.text("submit_id"), toInput = row.text("to_input"), ccInput = row.text("cc_input"),
    )

    fun deleteDraft(id: String) { writableDatabase.delete("drafts", "id=? AND status<>'sending'", arrayOf(id)) }

    fun categories(): List<MailCategory> = readableDatabase.query("categories", null, null, null, null, null, "position, id").use {
        it.rows { row -> MailCategory(
            id = row.text("id")!!, name = row.text("name")!!, instructions = row.text("instructions").orEmpty(),
            action = row.text("action").orEmpty(), icon = row.text("icon") ?: "Tag", countMode = row.text("count_mode") ?: "unread",
            position = row.int("position") ?: 0, updatedAt = row.long("updated_at") ?: 0, actionParameter = row.text("action_parameter"),
        ) }
    }

    fun saveCategory(category: MailCategory) = transaction { db ->
        writeCategory(db, category)
        storeSyncRecord(db, "cat:${category.id}", categoryRecord(category))
    }

    fun deleteCategory(id: String) = transaction { db ->
        val stamp = System.currentTimeMillis()
        db.delete("categories", "id=?", arrayOf(id))
        db.update("messages", ContentValues().apply { putNull("category_id") }, "category_id=?", arrayOf(id))
        storeSyncRecord(db, "cat:$id", SyncRecord(stamp, stamp))
    }

    private fun writeCategory(db: SQLiteDatabase, category: MailCategory) {
        db.insertWithOnConflict("categories", null, ContentValues().apply {
            put("id", category.id); put("name", category.name); put("instructions", category.instructions); put("action", category.action)
            put("action_parameter", category.actionParameter); put("icon", category.icon); put("count_mode", category.countMode)
            put("position", category.position); put("updated_at", category.updatedAt)
        }, SQLiteDatabase.CONFLICT_REPLACE)
    }

    fun setBoardAction(boardId: String, message: MailMessage, action: String) {
        if (action == "undo") {
            writableDatabase.delete("board_actions", "board_id=? AND $IDENTITY", arrayOf(boardId, *identity(message)))
            return
        }
        writableDatabase.insertWithOnConflict("board_actions", null, ContentValues().apply {
            put("board_id", boardId); put("account_id", message.accountId); put("folder", message.folder.wire)
            put("uid_validity", message.uidValidity); put("uid", message.uid); put("action", action)
            put("updated_at", System.currentTimeMillis())
        }, SQLiteDatabase.CONFLICT_REPLACE)
    }

    fun boardActions(boardId: String): Map<String, String> = readableDatabase.query(
        "board_actions", null, "board_id=?", arrayOf(boardId), null, null, null,
    ).use { cursor -> buildMap {
        while (cursor.moveToNext()) put(
            "${cursor.text("account_id")}:${cursor.text("folder")}:${cursor.long("uid_validity")}:${cursor.long("uid")}",
            cursor.text("action")!!,
        )
    } }

    fun setSetting(key: String, value: String) = putSetting(writableDatabase, key, value)

    private fun putSetting(db: SQLiteDatabase, key: String, value: String) {
        db.insertWithOnConflict("settings", null, ContentValues().apply {
            put("key", key); put("value_json", value)
        }, SQLiteDatabase.CONFLICT_REPLACE)
    }

    fun setting(key: String): String? = readableDatabase.query(
        "settings", arrayOf("value_json"), "key=?", arrayOf(key), null, null, null,
    ).use { if (it.moveToFirst()) it.getString(0) else null }

    fun localSyncRecords(): Map<String, SyncRecord> = syncRecords()

    fun applySyncRecords(records: Map<String, SyncRecord>) = transaction { db ->
        for ((key, record) in records) {
            val current = syncRecord(key)
            if (current != null && current.updatedAt > record.updatedAt) continue
            storeSyncRecord(db, key, record)
            when {
                key.startsWith("cat:") -> {
                    val id = key.removePrefix("cat:")
                    if (record.deletedAt != null) {
                        db.delete("categories", "id=?", arrayOf(id))
                        db.update("messages", ContentValues().apply { putNull("category_id") }, "category_id=?", arrayOf(id))
                    } else {
                        val value = record.value?.asObject() ?: continue
                        val action = value["action"]?.asObject()
                        writeCategory(db, MailCategory(
                            id = id, name = value["name"]?.asText() ?: continue,
                            instructions = value["instructions"]?.asText().orEmpty(), action = action?.get("kind")?.asText() ?: "none",
                            actionParameter = action?.get("folder")?.asText() ?: action?.get("command")?.asText(),
                            icon = value["icon"]?.asText() ?: "Tag", countMode = value["countMode"]?.asText() ?: "unread",
                            position = value["position"]?.asNumber()?.toInt()?.coerceAtLeast(0) ?: 0, updatedAt = record.updatedAt,
                        ))
                    }
                }
                key.startsWith("ovl:") -> applyOverlay(db, key.removePrefix("ovl:"), record)
                key.startsWith("kv:") -> if (record.deletedAt == null && record.value != null) {
                    putSetting(db, key.removePrefix("kv:"), record.value.jsonString())
                }
            }
        }
    }

    private fun applyOverlay(db: SQLiteDatabase, messageId: String, record: SyncRecord) {
        val value = record.value?.asObject() ?: return
        if (record.deletedAt != null) return
        val args = arrayOf<Any?>(
            value["categoryId"]?.asText(), value["aiSummary"]?.asText(), value["aiPriority"]?.asText(),
            value["aiPriority"]?.asText(), if (value["aiNeedsReply"]?.asBool() == true) 1 else 0, messageId,
        )
        db.execSQL(
            """UPDATE messages SET category_id=?, ai_summary=?,
            ai_priority=CASE WHEN (verification_code IS NOT NULL OR verification_platform IS NOT NULL) AND ?='high' THEN 'normal' ELSE ? END,
            ai_needs_reply=CASE WHEN verification_code IS NOT NULL OR verification_platform IS NOT NULL THEN 0 ELSE ? END WHERE message_id=?""",
            args,
        )
    }

    private fun storeSyncRecord(db: SQLiteDatabase, key: String, record: SyncRecord) {
        db.insertWithOnConflict("sync_records", null, ContentValues().apply {
            put("key", key); put("updated_at", record.updatedAt); put("deleted_at", record.deletedAt)
            put("value_json", record.value?.jsonString())
        }, SQLiteDatabase.CONFLICT_REPLACE)
    }

    private fun syncRecord(key: String): SyncRecord? = readableDatabase.query(
        "sync_records", null, "key=?", arrayOf(key), null, null, null,
    ).use { if (it.moveToFirst()) readSyncRecord(it) else null }

    private fun syncRecords(): Map<String, SyncRecord> = readableDatabase.query("sync_records", null, null, null, null, null, null)
        .use { cursor -> buildMap {
            while (cursor.moveToNext()) put(cursor.text("key")!!, readSyncRecord(cursor))
        } }

    private fun readSyncRecord(row: Cursor) = SyncRecord(
        updatedAt = row.long("updated_at") ?: 0, deletedAt = row.long("deleted_at"),
        value = row.text("value_json")?.let { SyncValue.fromJson(JSONTokener(it).nextValue()) },
    )

    private fun categoryRecord(category: MailCategory): SyncRecord {
        val action = mutableMapOf<String, SyncValue>("kind" to SyncValue.Text(category.action))
        category.actionParameter?.let {
            if (category.action == "moveToFolder") action["folder"] = SyncValue.Text(it)
            if (category.action == "runCommand") action["command"] = SyncValue.Text(it)
        }
        return SyncRecord(category.updatedAt, value = SyncValue.objectValue(
            "id" to SyncValue.Text(category.id), "name" to SyncValue.Text(category.name),
            "instructions" to SyncValue.Text(category.instructions), "action" to SyncValue.Object(action),
            "icon" to SyncValue.Text(category.icon), "countMode" to SyncValue.Text(category.countMode),
            "position" to SyncValue.Number(category.position.toDouble()),
        ))
    }

    private inline fun <T> Cursor.rows(read: (Cursor) -> T): List<T> = buildList { while (moveToNext()) add(read(this@rows)) }
    private fun Cursor.text(key: String): String? = getColumnIndexOrThrow(key).let { if (isNull(it)) null else getString(it) }
    private fun Cursor.long(key: String): Long? = getColumnIndexOrThrow(key).let { if (isNull(it)) null else getLong(it) }
    private fun Cursor.int(key: String): Int? = getColumnIndexOrThrow(key).let { if (isNull(it)) null else getInt(it) }
    private val Boolean.asInt get() = if (this) 1 else 0

    companion object {
        private const val IDENTITY = "account_id=? AND folder=? AND uid_validity=? AND uid=?"
        private val LIST_COLUMNS = arrayOf(
            "account_id", "folder", "uid_validity", "uid", "message_id", "subject", "from_name", "from_address", "to_json", "cc_json",
            "date_ms", "seen", "flagged", "snippet", "NULL AS body_text", "NULL AS body_html", "has_attachments",
            "category_id", "ai_summary", "ai_priority", "ai_needs_reply", "completed_at", "archived_at",
            "verification_code", "verification_platform", "verification_expires_at",
        )
        private fun identity(message: MailMessage) = identity(message.accountId, message.folder, message.uidValidity, message.uid)
        private fun identity(accountId: String, folder: MessageFolder, validity: Long, uid: Long) =
            arrayOf(accountId, folder.wire, validity.toString(), uid.toString())

        private fun encodeAddresses(addresses: List<EmailAddress>): String = JSONArray().apply {
            addresses.forEach { address -> put(JSONObject().apply {
                put("name", address.name ?: JSONObject.NULL); put("address", address.address)
            }) }
        }.toString()
        private fun decodeAddresses(raw: String?): List<EmailAddress> = runCatching {
            val items = JSONArray(raw ?: "[]")
            (0 until items.length()).map { index ->
                val item = items.getJSONObject(index)
                EmailAddress(if (item.isNull("name")) null else item.optString("name").ifBlank { null }, item.getString("address"))
            }
        }.getOrDefault(emptyList())
    }
}
