package com.rodgervvv.openmail.sync

import com.rodgervvv.openmail.domain.OpenMailException
import com.rodgervvv.openmail.domain.WebDavConfig
import com.rodgervvv.openmail.storage.SyncDevice
import com.rodgervvv.openmail.storage.SyncRecord
import com.rodgervvv.openmail.storage.SyncSnapshot
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import okhttp3.Credentials
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONObject
import org.w3c.dom.Element
import org.xml.sax.InputSource
import java.io.ByteArrayOutputStream
import java.io.StringReader
import java.security.KeyStore
import java.security.MessageDigest
import java.security.cert.CertificateException
import java.security.cert.X509Certificate
import java.util.concurrent.TimeUnit
import javax.net.ssl.SSLContext
import javax.net.ssl.TrustManagerFactory
import javax.net.ssl.X509TrustManager
import javax.xml.parsers.DocumentBuilderFactory

data class RemoteDeviceFile(val deviceId: String, val etag: String)

interface SnapshotTransport {
    suspend fun test()
    suspend fun list(): List<RemoteDeviceFile>
    suspend fun download(deviceId: String): ByteArray
    suspend fun upload(deviceId: String, bytes: ByteArray)
}

class WebDavTransport(
    config: WebDavConfig,
    private val password: String,
) : SnapshotTransport {
    private val username = config.username
    private val root: HttpUrl
    private val devices: HttpUrl
    private val client: OkHttpClient

    init {
        val base = config.url.trim().toHttpUrlOrNull()
        if (base == null || base.username.isNotEmpty() || base.password.isNotEmpty() || base.query != null) {
            throw invalid("Enter an HTTP or HTTPS WebDAV URL")
        }
        val segments = config.directory.split('/').filter(String::isNotBlank).ifEmpty { listOf("OpenMail") }
        if (segments.any { it == "." || it == ".." }) throw invalid("Invalid WebDAV directory")
        root = base.newBuilder().apply {
            segments.forEach { addPathSegment(it) }
            addPathSegment("")
        }.build()
        devices = root.newBuilder().addPathSegment("devices").addPathSegment("").build()
        client = OkHttpClient.Builder()
            .callTimeout(45, TimeUnit.SECONDS)
            .followRedirects(false)
            .followSslRedirects(false)
            .apply {
                if (config.allowSelfSigned) {
                    val trust = SelfSignedTrustManager()
                    val ssl = SSLContext.getInstance("TLS").apply { init(null, arrayOf(trust), null) }
                    sslSocketFactory(ssl.socketFactory, trust)
                }
            }.build()
    }

    override suspend fun test() { list() }

    override suspend fun list(): List<RemoteDeviceFile> = withContext(Dispatchers.IO) {
        ensureDirectories()
        val body = "<?xml version=\"1.0\" encoding=\"utf-8\"?><d:propfind xmlns:d=\"DAV:\"><d:prop><d:getetag/></d:prop></d:propfind>"
            .toRequestBody("application/xml; charset=utf-8".toMediaType())
        val request = request(devices).header("Depth", "1").method("PROPFIND", body).build()
        client.newCall(request).execute().use { response ->
            if (!response.isSuccessful) throw httpFailure("list", response.code)
            parseListing(response.body?.string().orEmpty())
        }
    }

    override suspend fun download(deviceId: String): ByteArray = withContext(Dispatchers.IO) {
        client.newCall(request(fileUrl(deviceId)).get().build()).execute().use { response ->
            if (!response.isSuccessful) throw httpFailure("download", response.code)
            val body = response.body ?: throw invalid("WebDAV returned an empty response")
            if (body.contentLength() > MAX_BYTES) throw invalid("Remote snapshot exceeds 25 MiB")
            val output = ByteArrayOutputStream()
            body.byteStream().use { stream ->
                val buffer = ByteArray(16384)
                while (true) {
                    val count = stream.read(buffer)
                    if (count < 0) break
                    if (output.size() + count > MAX_BYTES) throw invalid("Remote snapshot exceeds 25 MiB")
                    output.write(buffer, 0, count)
                }
            }
            output.toByteArray()
        }
    }

    override suspend fun upload(deviceId: String, bytes: ByteArray) = withContext(Dispatchers.IO) {
        if (bytes.size > MAX_BYTES) throw invalid("Snapshot exceeds 25 MiB")
        val request = request(fileUrl(deviceId)).put(bytes.toRequestBody("application/octet-stream".toMediaType())).build()
        client.newCall(request).execute().use { response ->
            if (!response.isSuccessful) throw httpFailure("upload", response.code)
        }
    }

    private fun ensureDirectories() {
        for (url in listOf(root, devices)) {
            val request = request(url).method("MKCOL", ByteArray(0).toRequestBody()).build()
            client.newCall(request).execute().use { response ->
                if (!response.isSuccessful && response.code != 405) throw httpFailure("create directory", response.code)
            }
        }
    }

    private fun fileUrl(id: String): HttpUrl {
        if (!id.matches(Regex("[A-Za-z0-9._-]{1,128}")) || id == "." || id == "..") throw invalid("Invalid sync device ID")
        return devices.newBuilder().addPathSegment("$id.omsync").build()
    }

    private fun request(url: HttpUrl): Request.Builder = Request.Builder().url(url).apply {
        if (username.isNotEmpty()) header("Authorization", Credentials.basic(username, password, Charsets.UTF_8))
    }

    private fun parseListing(xml: String): List<RemoteDeviceFile> {
        // WebDAV multistatus keeps each href paired with its own ETag.
        if (xml.length > 4_000_000 || xml.contains("<!DOCTYPE", true) || xml.contains("<!ENTITY", true)) {
            throw invalid("Invalid WebDAV directory listing")
        }
        val factory = DocumentBuilderFactory.newInstance().apply { isNamespaceAware = true }
        val builder = factory.newDocumentBuilder().apply {
            setEntityResolver { _, _ -> InputSource(StringReader("")) }
        }
        val document = builder.parse(InputSource(StringReader(xml)))
        val responses = document.getElementsByTagNameNS("DAV:", "response")
        return buildList {
            for (index in 0 until responses.length) {
                val response = responses.item(index) as? Element ?: continue
                val href = response.getElementsByTagNameNS("DAV:", "href").item(0)?.textContent?.trim() ?: continue
                val child = devices.resolve(href) ?: continue
                if (child.host != devices.host || child.port != devices.port || child.scheme != devices.scheme) continue
                val name = child.pathSegments.lastOrNull() ?: continue
                if (!name.endsWith(".omsync")) continue
                if (child.pathSegments.dropLast(1) != devices.pathSegments.dropLast(1)) continue
                val id = name.removeSuffix(".omsync")
                if (!id.matches(Regex("[A-Za-z0-9._-]{1,128}"))) continue
                val etag = response.getElementsByTagNameNS("DAV:", "getetag").item(0)?.textContent?.trim().orEmpty()
                add(RemoteDeviceFile(id, etag))
            }
        }.distinctBy(RemoteDeviceFile::deviceId)
    }

    private fun httpFailure(operation: String, status: Int): OpenMailException = OpenMailException(
        if (status == 401 || status == 403) OpenMailException.Kind.AUTHENTICATION else OpenMailException.Kind.CONNECTION,
        "WebDAV $operation failed (HTTP $status)",
    )

    private fun invalid(message: String) = OpenMailException(OpenMailException.Kind.INVALID_INPUT, message)
    private companion object { const val MAX_BYTES = 25 * 1024 * 1024 }
}

/** Retain default trust and hostname verification. The optional setting also accepts a valid self-signed leaf. */
private class SelfSignedTrustManager : X509TrustManager {
    private val standard = TrustManagerFactory.getInstance(TrustManagerFactory.getDefaultAlgorithm()).run {
        init(null as KeyStore?)
        trustManagers.filterIsInstance<X509TrustManager>().single()
    }
    override fun checkClientTrusted(chain: Array<X509Certificate>, authType: String) = standard.checkClientTrusted(chain, authType)
    override fun getAcceptedIssuers(): Array<X509Certificate> = standard.acceptedIssuers
    override fun checkServerTrusted(chain: Array<X509Certificate>, authType: String) {
        try { standard.checkServerTrusted(chain, authType) } catch (error: CertificateException) {
            if (chain.size != 1) throw error
            val leaf = chain[0]
            leaf.checkValidity()
            if (leaf.subjectX500Principal != leaf.issuerX500Principal) throw error
            try { leaf.verify(leaf.publicKey) } catch (_: Exception) { throw error }
        }
    }
}

data class DeviceSyncResult(val deviceCount: Int, val pulledRecords: Int, val pushedRecords: Int, val hash: String)

object DeviceSyncEngine {
    suspend fun run(
        transport: SnapshotTransport,
        device: SyncDevice,
        local: Map<String, SyncRecord>,
        passphrase: String,
        lastHash: String?,
        applyRecords: (Map<String, SyncRecord>) -> Unit,
    ): DeviceSyncResult = withContext(Dispatchers.IO) {
        require(passphrase.length >= 8) { "The sync passphrase must contain at least 8 characters" }
        val files = transport.list()
        val peers = files.filter { it.deviceId != device.id }
        val remote = peers.map { peer ->
            val plaintext = OmSyncCodec.decrypt(transport.download(peer.deviceId), passphrase)
            val snapshot = try { SyncSnapshot.fromJson(JSONObject(plaintext)) } catch (_: Exception) {
                throw OpenMailException(OpenMailException.Kind.SYNC_FORMAT, "Remote snapshot is invalid")
            }
            peer.deviceId to snapshot
        }
        val merged = OmSyncCodec.merge(listOf(device.id to SyncSnapshot(device = device, records = local)) + remote)
        val snapshot = SyncSnapshot(device = device, records = merged).toJson()
        val hash = MessageDigest.getInstance("SHA-256")
            .digest(snapshot.getJSONObject("records").toString().toByteArray(Charsets.UTF_8))
            .joinToString("") { "%02x".format(it) }
        applyRecords(merged)
        val shouldUpload = hash != lastHash || files.none { it.deviceId == device.id }
        if (shouldUpload) {
            transport.upload(device.id, OmSyncCodec.encrypt(snapshot.toString(), passphrase))
        }
        DeviceSyncResult(
            peers.size + 1,
            merged.count { (key, value) -> local[key] != value },
            if (shouldUpload) merged.size else 0,
            hash,
        )
    }
}
