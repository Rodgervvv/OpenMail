package com.rodgervvv.openmail.mail

import com.rodgervvv.openmail.domain.*

interface MailTransport {
    suspend fun verifyIncoming(account: MailAccount, password: String)
    suspend fun verifyOutgoing(account: MailAccount, password: String)
    suspend fun fetch(account: MailAccount, password: String, folder: MessageFolder, cache: FolderCache?, limit: Int, older: Boolean = false): FetchedFolder
    suspend fun fetchMessage(account: MailAccount, password: String, message: MailMessage): MailMessage
    suspend fun setSeen(account: MailAccount, password: String, message: MailMessage, seen: Boolean)
    suspend fun setFlagged(account: MailAccount, password: String, message: MailMessage, flagged: Boolean)
    suspend fun move(account: MailAccount, password: String, message: MailMessage, target: MessageFolder): MailMessage?
    suspend fun send(account: MailAccount, password: String, draft: EmailDraft)
}
