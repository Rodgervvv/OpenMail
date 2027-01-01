package com.rodgervvv.openmail.mail

import com.rodgervvv.openmail.domain.EmailAddress
import com.rodgervvv.openmail.domain.ParsedMessage
import org.jsoup.Jsoup
import org.jsoup.safety.Safelist
import java.io.ByteArrayOutputStream
import java.io.InputStream
import java.nio.charset.Charset
import java.util.Base64
import java.util.Locale
import java.util.Properties
import javax.mail.Address
import javax.mail.Message
import javax.mail.Multipart
import javax.mail.Part
import javax.mail.Session
import javax.mail.internet.ContentType
import javax.mail.internet.InternetAddress
import javax.mail.internet.MimeMessage
import javax.mail.internet.MimeUtility

/** Decode standard MIME with JavaMail. Only text and bounded inline images enter the cache. */
object MimeParser {
    private const val MAX_TEXT_BYTES = 384 * 1024
    private const val MAX_IMAGE_BYTES = 384 * 1024
    private const val MAX_INLINE_BYTES = 512 * 1024
    private const val MAX_DEPTH = 16

    private class Content {
        var text: String? = null
        var html: String? = null
        var attachments = false
        var inlineBytes = 0
        val inline = mutableMapOf<String, String>()
    }

    fun parse(data: ByteArray): ParsedMessage = parseMessage(
        MimeMessage(Session.getInstance(Properties()), data.inputStream()),
    )

    fun parseMessage(message: Message): ParsedMessage {
        val content = Content()
        readPart(message, content, 0)
        val html = content.html?.let { resolveInlineImages(it, content.inline) }
        return ParsedMessage(
            messageId = canonicalMessageId(message.getHeader("Message-ID")?.firstOrNull()),
            subject = message.subject?.let(::decodeEncodedWords),
            from = addresses(message.from).firstOrNull(),
            to = addresses(message.getRecipients(Message.RecipientType.TO)),
            cc = addresses(message.getRecipients(Message.RecipientType.CC)),
            dateMs = message.sentDate?.time ?: 0,
            text = content.text ?: html?.let(::stripHTML),
            html = html,
            hasAttachments = content.attachments,
        )
    }

    private fun readPart(part: Part, result: Content, depth: Int) {
        if (depth > MAX_DEPTH) return
        val disposition = part.disposition
        val mimeType = ContentType(part.contentType).baseType.lowercase(Locale.ROOT)
        val contentId = part.getHeader("Content-ID")?.firstOrNull()?.trim()?.removeSurrounding("<", ">")
        if (Part.ATTACHMENT.equals(disposition, true) || (part.fileName != null && !mimeType.startsWith("image/"))) {
            result.attachments = true
            return
        }
        when {
            part.isMimeType("multipart/*") -> {
                val multi = part.content as? Multipart ?: return
                for (index in 0 until multi.count) readPart(multi.getBodyPart(index), result, depth + 1)
            }
            mimeType == "text/plain" || mimeType == "text/html" -> {
                val charsetName = ContentType(part.contentType).getParameter("charset") ?: "UTF-8"
                val charset = runCatching { Charset.forName(MimeUtility.javaCharset(charsetName)) }.getOrDefault(Charsets.UTF_8)
                val (bytes, truncated) = part.inputStream.use { readLimited(it, MAX_TEXT_BYTES) }
                val text = String(bytes, charset) + if (truncated) "\n[Message body truncated]" else ""
                if (mimeType == "text/html" && result.html == null) result.html = text
                if (mimeType == "text/plain" && result.text == null) result.text = text
            }
            contentId != null && mimeType in setOf("image/png", "image/jpeg", "image/gif", "image/webp") -> {
                val remaining = minOf(MAX_IMAGE_BYTES, MAX_INLINE_BYTES - result.inlineBytes)
                if (remaining <= 0) return
                val (bytes, truncated) = part.inputStream.use { readLimited(it, remaining) }
                if (!truncated && bytes.isNotEmpty()) {
                    result.inline[contentId.lowercase(Locale.ROOT)] = "data:$mimeType;base64,${Base64.getEncoder().encodeToString(bytes)}"
                    result.inlineBytes += bytes.size
                }
            }
            else -> result.attachments = true
        }
    }

    private fun readLimited(stream: InputStream, limit: Int): Pair<ByteArray, Boolean> {
        val buffer = ByteArray(8192)
        val out = ByteArrayOutputStream()
        while (out.size() <= limit) {
            val count = stream.read(buffer, 0, minOf(buffer.size, limit + 1 - out.size()))
            if (count < 0) return out.toByteArray() to false
            if (count == 0) continue
            out.write(buffer, 0, count)
        }
        return out.toByteArray().copyOf(limit) to true
    }

    private fun resolveInlineImages(html: String, inline: Map<String, String>): String {
        if (inline.isEmpty()) return html
        val document = Jsoup.parseBodyFragment(html)
        document.select("img[src]").forEach { element ->
            val source = element.attr("src")
            if (source.startsWith("cid:", ignoreCase = true)) {
                val id = source.substring(4).removeSurrounding("<", ">").lowercase(Locale.ROOT)
                inline[id]?.let { element.attr("src", it) }
            }
        }
        return document.body().html()
    }

    fun canonicalMessageId(value: String?): String? {
        val bare = value?.trim()?.trim('<', '>')?.trim()?.takeIf { it.isNotEmpty() } ?: return null
        if (bare.any { it.isWhitespace() || it == '<' || it == '>' }) return null
        // Desktop mailparser retains the RFC 5322 angle brackets in overlay keys.
        return "<$bare>"
    }

    fun decodeEncodedWords(value: String): String = runCatching { MimeUtility.decodeText(value) }.getOrDefault(value)

    fun parseAddressList(value: String): List<EmailAddress> = runCatching { parseRecipients(value) }.getOrDefault(emptyList())

    fun parseRecipients(value: String): List<EmailAddress> {
        if (value.isBlank()) return emptyList()
        val parsed = InternetAddress.parse(value, true)
        parsed.forEach { address -> address.validate(); require(!address.isGroup && address.address.contains('@')) }
        return addresses(parsed)
    }

    private fun addresses(values: Array<out Address>?): List<EmailAddress> = values.orEmpty()
        .filterIsInstance<InternetAddress>()
        .filter { !it.isGroup && it.address?.contains('@') == true }
        .map { EmailAddress(it.personal?.let(::decodeEncodedWords), it.address) }

    fun stripHTML(html: String): String = Jsoup.parse(html).apply {
        select("script, style, iframe, object, embed, form").remove()
    }.wholeText().trim()

    fun sanitizeHTML(html: String, allowRemoteImages: Boolean = false): String {
        val safelist = Safelist.relaxed().addProtocols("img", "src", "cid", "data")
        if (!allowRemoteImages) safelist.removeProtocols("img", "src", "http", "https")
        val cleaned = Jsoup.clean(html, "", safelist)
        val document = Jsoup.parseBodyFragment(cleaned)
        document.select("img[src^=data:]").forEach { image ->
            if (!image.attr("src").matches(Regex("data:image/(png|jpeg|gif|webp);base64,[A-Za-z0-9+/=]+", RegexOption.IGNORE_CASE))) {
                image.removeAttr("src")
            }
        }
        return document.body().html()
    }

    private val codeContext = Regex(
        "验证码|驗證碼|校验码|校驗碼|动态码|動態碼|verification\\s+code|verify\\s+code|security\\s+code|login\\s+code|sign[-\\s]?in\\s+code|authentication\\s+code|one[-\\s]?time\\s+(?:password|passcode|code)|\\bOTP\\b|passcode|two[-\\s]?factor|\\b2FA\\b",
        RegexOption.IGNORE_CASE,
    )
    private val digits = Regex("(?<![0-9])([0-9]{4,10})(?![0-9])")

    fun extractVerificationCode(text: String): String? {
        val contexts = codeContext.findAll(text).toList()
        for (context in contexts) {
            val start = context.range.last + 1
            val next = text.substring(start, minOf(start + 160, text.length))
            digits.find(next)?.let { return it.groupValues[1] }
        }
        if (contexts.isEmpty()) return null
        return digits.find(text)?.groupValues?.get(1)
    }
}
