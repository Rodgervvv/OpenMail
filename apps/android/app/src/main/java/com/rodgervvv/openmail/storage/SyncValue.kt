package com.rodgervvv.openmail.storage

import org.json.JSONArray
import org.json.JSONObject

sealed class SyncValue {
    data class Text(val value: String) : SyncValue()
    data class Number(val value: Double) : SyncValue()
    data class Bool(val value: Boolean) : SyncValue()
    data class Object(val value: Map<String, SyncValue>) : SyncValue()
    data class Array(val value: List<SyncValue>) : SyncValue()
    data object Null : SyncValue()

    fun asText(): String? = (this as? Text)?.value
    fun asNumber(): Double? = (this as? Number)?.value
    fun asBool(): Boolean? = (this as? Bool)?.value
    fun asObject(): Map<String, SyncValue>? = (this as? Object)?.value

    fun toJsonValue(): Any = when (this) {
        is Text -> value
        is Number -> value
        is Bool -> value
        is Object -> JSONObject().apply { value.toSortedMap().forEach { (key, item) -> put(key, item.toJsonValue()) } }
        is Array -> JSONArray().apply { value.forEach { put(it.toJsonValue()) } }
        Null -> JSONObject.NULL
    }

    companion object {
        fun objectValue(vararg pairs: Pair<String, SyncValue>) = Object(pairs.toMap())

        fun fromJson(value: Any?): SyncValue = when (value) {
            null, JSONObject.NULL -> Null
            is String -> Text(value)
            is Boolean -> Bool(value)
            is kotlin.Number -> Number(value.toDouble())
            is JSONObject -> Object(value.keys().asSequence().associateWith { fromJson(value.get(it)) })
            is JSONArray -> Array((0 until value.length()).map { fromJson(value.get(it)) })
            else -> Null
        }
    }

    fun jsonString(): String = when (val json = toJsonValue()) {
        is String -> JSONObject.quote(json)
        else -> json.toString()
    }
}

data class SyncDevice(val id: String, val name: String, val appVersion: String)

data class SyncRecord(
    val updatedAt: Long,
    val deletedAt: Long? = null,
    val value: SyncValue? = null,
)

data class SyncSnapshot(
    val formatVersion: Int = 1,
    val device: SyncDevice,
    val records: Map<String, SyncRecord> = emptyMap(),
) {
    fun toJson(): JSONObject = JSONObject().apply {
        put("formatVersion", formatVersion)
        put("device", JSONObject().apply {
            put("id", device.id)
            put("name", device.name)
            put("appVersion", device.appVersion)
        })
        put("records", JSONObject().apply {
            records.toSortedMap().forEach { (key, record) ->
                put(key, JSONObject().apply {
                    put("updatedAt", record.updatedAt)
                    put("deletedAt", record.deletedAt ?: JSONObject.NULL)
                    put("value", record.value?.toJsonValue() ?: JSONObject.NULL)
                })
            }
        })
    }

    companion object {
        fun fromJson(objectValue: JSONObject): SyncSnapshot {
            require(objectValue.optInt("formatVersion") == 1) { "Unsupported sync snapshot" }
            val deviceJson = objectValue.getJSONObject("device")
            val recordsJson = objectValue.getJSONObject("records")
            val records = recordsJson.keys().asSequence().associateWith { key ->
                val json = recordsJson.getJSONObject(key)
                SyncRecord(
                    updatedAt = json.getLong("updatedAt"),
                    deletedAt = if (!json.isNull("deletedAt")) json.getLong("deletedAt") else null,
                    value = if (!json.isNull("value")) SyncValue.fromJson(json.get("value")) else null,
                )
            }
            return SyncSnapshot(
                formatVersion = 1,
                device = SyncDevice(
                    deviceJson.getString("id"),
                    deviceJson.optString("name", "OpenMail"),
                    deviceJson.optString("appVersion", "1.0"),
                ),
                records = records,
            )
        }
    }
}
