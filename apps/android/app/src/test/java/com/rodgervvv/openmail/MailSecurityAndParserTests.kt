package com.rodgervvv.openmail

import com.rodgervvv.openmail.domain.AiPriority
import com.rodgervvv.openmail.domain.BoardEngine
import com.rodgervvv.openmail.domain.EmailAddress
import com.rodgervvv.openmail.domain.EmailDraft
import com.rodgervvv.openmail.domain.MailAccount
import com.rodgervvv.openmail.domain.MailEncryption
import com.rodgervvv.openmail.domain.MailMessage
import com.rodgervvv.openmail.domain.OpenMailException
import com.rodgervvv.openmail.domain.ServerEndpoint
import com.rodgervvv.openmail.mail.AndroidMailTransport
import com.rodgervvv.openmail.mail.MimeParser
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.Properties
import javax.mail.Session

class MailSecurityAndParserTests {
    @Test
    fun unencryptedMailEndpointsAreRejected() {
        val endpoint = ServerEndpoint(host = "mail.example.com", port = 143, encryption = MailEncryption.NONE)
        val error = assertThrows(OpenMailException::class.java) {
            AndroidMailTransport.requireEncrypted(endpoint)
        }
        assertEquals(OpenMailException.Kind.INVALID_INPUT, error.kind)

        AndroidMailTransport.requireEncrypted(endpoint.copy(port = 993, encryption = MailEncryption.SSL))
        AndroidMailTransport.requireEncrypted(endpoint.copy(port = 143, encryption = MailEncryption.STARTTLS))
    }

    @Test
    fun smtpPropertiesRequireIdentityChecksAndMandatoryStartTls() {
        val startTls = AndroidMailTransport.properties(
            "smtp",
            ServerEndpoint(host = "smtp.example.com", port = 587, encryption = MailEncryption.STARTTLS),
        )
        assertEquals("true", startTls.getProperty("mail.smtp.ssl.checkserveridentity"))
        assertEquals("true", startTls.getProperty("mail.smtp.starttls.enable"))
        assertEquals("true", startTls.getProperty("mail.smtp.starttls.required"))
        assertEquals("false", startTls.getProperty("mail.smtp.ssl.enable"))

        val implicitTls = AndroidMailTransport.properties(
            "smtps",
            ServerEndpoint(host = "smtp.example.com", port = 465, encryption = MailEncryption.SSL),
        )
        assertEquals("true", implicitTls.getProperty("mail.smtps.ssl.enable"))
        assertEquals("true", implicitTls.getProperty("mail.smtps.ssl.checkserveridentity"))
        assertEquals("false", implicitTls.getProperty("mail.smtps.starttls.required"))
    }

    @Test
    fun submittedDraftIdIsReusedAsStableMessageId() {
        val account = MailAccount(
            displayName = "Sender",
            email = "sender@example.com",
            imap = ServerEndpoint("imap.example.com", 993, MailEncryption.SSL),
            smtp = ServerEndpoint("smtp.example.com", 465, MailEncryption.SSL),
        )
        val draft = EmailDraft(
            accountId = account.id,
            to = listOf(EmailAddress("Recipient", "to@example.com")),
            subject = "Hello",
            bodyText = "Body",
            submitId = "submit-123",
        )
        val message = AndroidMailTransport.buildMessage(Session.getInstance(Properties()), account, draft)
        assertEquals("<submit-123@openmail.local>", message.getHeader("Message-ID")?.firstOrNull())
    }

    @Test
    fun htmlSanitizerBlocksScriptsAndRemoteImages() {
        val sanitized = MimeParser.sanitizeHTML(
            "<p>Hello</p><script>alert('x')</script><img src=\"https://tracker.example/pixel\">",
        )
        assertTrue(sanitized.contains("Hello"))
        assertFalse(sanitized.contains("<script"))
        assertFalse(sanitized.contains("https://tracker.example"))
    }

    @Test
    fun verificationMailNeverEntersImportantOrNeedsReplyBoards() {
        val definitions = BoardEngine.defaults().associateBy { it.id }
        val verification = MailMessage(
            accountId = "a",
            uid = 1,
            subject = "Your login code",
            from = EmailAddress(address = "security@example.com"),
            snippet = "Your verification code is 123456",
            bodyText = "Your verification code is 123456",
            aiPriority = AiPriority.HIGH,
            aiNeedsReply = true,
            verificationCode = "123456",
        )
        assertTrue(BoardEngine.evaluate(definitions.getValue("important"), listOf(verification)).items.isEmpty())
        assertTrue(BoardEngine.evaluate(definitions.getValue("pending"), listOf(verification)).items.isEmpty())
        assertEquals(1, BoardEngine.evaluate(definitions.getValue("verification"), listOf(verification)).total)
    }
}
