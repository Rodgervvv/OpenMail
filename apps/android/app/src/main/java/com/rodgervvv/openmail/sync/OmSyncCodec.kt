package com.rodgervvv.openmail.sync

import com.rodgervvv.openmail.domain.OpenMailException
import com.rodgervvv.openmail.domain.OpenMailException.Kind
import com.rodgervvv.openmail.storage.SyncRecord
import com.rodgervvv.openmail.storage.SyncValue
import java.io.ByteArrayOutputStream
import java.nio.ByteBuffer
import java.security.SecureRandom
import java.util.zip.GZIPInputStream
import java.util.zip.GZIPOutputStream
import javax.crypto.Cipher
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec
import org.bouncycastle.crypto.generators.SCrypt

/**
 * OMSYNC1 implementation matching packages/contracts/sync/omsync1.md.
 * All six fixed vectors are asserted in local JVM tests.
 */
object OmSyncCodec {
    private val magic = "OMSYNC1".toByteArray(Charsets.US_ASCII)
    private const val SALT_LENGTH = 16
    private const val IV_LENGTH = 12
    private const val TAG_LENGTH = 16
    private const val MAX_SNAPSHOT_BYTES = 25 * 1024 * 1024
    private const val SCRYPT_N = 16384
    private const val SCRYPT_R = 8
    private const val SCRYPT_P = 1
    private const val KEY_LENGTH = 32
    private val random = SecureRandom()

    fun encrypt(json: String, passphrase: String?): ByteArray {
        val encoded = json.toByteArray(Charsets.UTF_8)
        if (encoded.size > MAX_SNAPSHOT_BYTES) throw formatError("Snapshot is too large")
        val compressed = gzip(encoded)
        if (passphrase.isNullOrEmpty()) {
            return magic + byteArrayOf(2) + compressed
        }
        val salt = ByteArray(SALT_LENGTH).also(random::nextBytes)
        val iv = ByteArray(IV_LENGTH).also(random::nextBytes)
        val key = scrypt(passphrase.toByteArray(Charsets.UTF_8), salt, KEY_LENGTH)
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, SecretKeySpec(key, "AES"), GCMParameterSpec(128, iv))
        val sealed = try { cipher.doFinal(compressed) } finally { key.fill(0) }
        val ciphertext = sealed.copyOfRange(0, sealed.size - TAG_LENGTH)
        val tag = sealed.copyOfRange(sealed.size - TAG_LENGTH, sealed.size)
        val result = magic + byteArrayOf(3) + salt + iv + tag + ciphertext
        if (result.size > MAX_SNAPSHOT_BYTES) throw formatError("Snapshot is too large")
        return result
    }

    fun decrypt(envelope: ByteArray, passphrase: String?): String {
        if (envelope.size <= magic.size || envelope.size > MAX_SNAPSHOT_BYTES) {
            throw formatError("Snapshot size is invalid")
        }
        if (!envelope.copyOfRange(0, magic.size).contentEquals(magic)) {
            throw formatError("Not an OpenMail snapshot")
        }
        val flags = envelope[magic.size].toInt() and 0xff
        val encrypted = flags and 1 != 0
        val compressed = flags and 2 != 0
        var offset = magic.size + 1
        val payload: ByteArray
        if (encrypted) {
            if (passphrase.isNullOrEmpty()) {
                throw OpenMailException(Kind.SYNC_PASSPHRASE, "Wrong sync passphrase")
            }
            if (envelope.size < offset + SALT_LENGTH + IV_LENGTH + TAG_LENGTH + 1) {
                throw formatError("Encrypted snapshot is truncated")
            }
            val salt = envelope.copyOfRange(offset, offset + SALT_LENGTH)
            offset += SALT_LENGTH
            val iv = envelope.copyOfRange(offset, offset + IV_LENGTH)
            offset += IV_LENGTH
            val tag = envelope.copyOfRange(offset, offset + TAG_LENGTH)
            offset += TAG_LENGTH
            val ciphertext = envelope.copyOfRange(offset, envelope.size)
            val key = scrypt(passphrase.toByteArray(Charsets.UTF_8), salt, KEY_LENGTH)
            payload = try {
                val cipher = Cipher.getInstance("AES/GCM/NoPadding")
                cipher.init(Cipher.DECRYPT_MODE, SecretKeySpec(key, "AES"), GCMParameterSpec(128, iv))
                cipher.doFinal(ciphertext + tag)
            } catch (error: Exception) {
                throw OpenMailException(Kind.SYNC_PASSPHRASE, "Wrong sync passphrase", error)
            } finally {
                key.fill(0)
            }
        } else {
            payload = envelope.copyOfRange(offset, envelope.size)
        }
        val raw = if (compressed) {
            try {
                gunzip(payload)
            } catch (error: Exception) {
                throw formatError("Compressed snapshot is corrupt")
            }
        } else {
            payload
        }
        return try {
            Charsets.UTF_8.newDecoder().decode(ByteBuffer.wrap(raw)).toString()
        } catch (error: Exception) {
            throw formatError("Snapshot is not valid UTF-8")
        }
    }

    fun merge(snapshots: List<Pair<String, com.rodgervvv.openmail.storage.SyncSnapshot>>): Map<String, SyncRecord> {
        val result = mutableMapOf<String, SyncRecord>()
        val origins = mutableMapOf<String, String>()
        for ((origin, snapshot) in snapshots.sortedBy { it.first }) {
            for ((key, raw) in snapshot.records) {
                val candidate = normalizeRecord(key, raw) ?: continue
                val current = result[key]
                if (current == null || candidate.updatedAt > current.updatedAt ||
                    (candidate.updatedAt == current.updatedAt && origins[key].orEmpty() <= origin)
                ) {
                    result[key] = candidate
                    origins[key] = origin
                }
            }
        }
        return result
    }

    fun normalizeRecord(key: String, raw: SyncRecord): SyncRecord? {
        val allowedKv = setOf(
            "summaryLanguage",
            "uncategorizedAction",
            "allowUncategorized",
            "uncategorizedCountMode",
        )
        val timestamp = raw.updatedAt.coerceAtLeast(0)
        val accepted = when {
            key.startsWith("cat:") -> {
                if (key.length <= 4) return null
                if (raw.deletedAt != null) return deleted(raw)
                val item = raw.value?.asObject() ?: return null
                val id = item["id"]?.asText()?.takeIf { it == key.substring(4) } ?: return null
                val name = item["name"]?.asText() ?: return null
                val action = item["action"]?.asObject()
                val kind = action?.get("kind")?.asText() ?: "none"
                val actionValue = linkedMapOf<String, SyncValue>("kind" to SyncValue.Text(kind))
                if (kind == "moveToFolder") action?.get("folder")?.asText()?.let { actionValue["folder"] = SyncValue.Text(it) }
                if (kind == "runCommand") action?.get("command")?.asText()?.let { actionValue["command"] = SyncValue.Text(it) }
                SyncRecord(timestamp, value = SyncValue.objectValue(
                    "id" to SyncValue.Text(id), "name" to SyncValue.Text(name),
                    "instructions" to SyncValue.Text(item["instructions"]?.asText().orEmpty()),
                    "action" to SyncValue.Object(actionValue),
                    "icon" to SyncValue.Text(item["icon"]?.asText() ?: "Tag"),
                    "countMode" to SyncValue.Text(if (item["countMode"]?.asText() == "total") "total" else "unread"),
                    "position" to SyncValue.Number((item["position"]?.asNumber() ?: 0.0).coerceAtLeast(0.0)),
                ))
            }
            key.startsWith("kv:") -> {
                if (key.substring(3) !in allowedKv) return null
                if (raw.deletedAt != null) return deleted(raw)
                val value = raw.value ?: return null
                val valid = when (key.substring(3)) {
                    "summaryLanguage", "uncategorizedCountMode" -> value is SyncValue.Text
                    "allowUncategorized" -> value is SyncValue.Bool
                    "uncategorizedAction" -> value is SyncValue.Object
                    else -> false
                }
                if (!valid) return null
                SyncRecord(timestamp, value = value)
            }
            key.startsWith("ovl:") -> {
                if (key.length <= 4) return null
                if (raw.deletedAt != null) return deleted(raw)
                val item = raw.value?.asObject() ?: return null
                val priority = item["aiPriority"]?.asText()?.takeIf { it in setOf("high", "normal", "low") }
                SyncRecord(timestamp, value = SyncValue.objectValue(
                    "categoryId" to (item["categoryId"]?.asText()?.let { SyncValue.Text(it) } ?: SyncValue.Null),
                    "aiSummary" to (item["aiSummary"]?.asText()?.let { SyncValue.Text(it) } ?: SyncValue.Null),
                    "aiPriority" to (priority?.let { SyncValue.Text(it) } ?: SyncValue.Null),
                    "aiNeedsReply" to (item["aiNeedsReply"]?.asBool()?.let { SyncValue.Bool(it) } ?: SyncValue.Null),
                ))
            }
            else -> return null
        }
        return accepted
    }

    private fun deleted(raw: SyncRecord): SyncRecord = SyncRecord(
        updatedAt = maxOf(raw.updatedAt, raw.deletedAt ?: 0),
        deletedAt = raw.deletedAt,
        value = null,
    )

    fun scrypt(password: ByteArray, salt: ByteArray, dkLen: Int): ByteArray {
        if (dkLen <= 0) throw formatError("Invalid key length")
        return SCrypt.generate(password, salt, SCRYPT_N, SCRYPT_R, SCRYPT_P, dkLen)
    }

    private fun gzip(input: ByteArray): ByteArray {
        val output = ByteArrayOutputStream()
        GZIPOutputStream(output).use { it.write(input) }
        return output.toByteArray()
    }

    private fun gunzip(input: ByteArray): ByteArray {
        val output = ByteArrayOutputStream()
        var total = 0
        GZIPInputStream(input.inputStream()).use { stream ->
            val buffer = ByteArray(16_384)
            while (true) {
                val count = stream.read(buffer)
                if (count < 0) break
                total += count
                if (total > MAX_SNAPSHOT_BYTES) throw formatError("Decompressed snapshot is too large")
                output.write(buffer, 0, count)
            }
        }
        return output.toByteArray()
    }

    private fun formatError(message: String) = OpenMailException(Kind.SYNC_FORMAT, message)
}
