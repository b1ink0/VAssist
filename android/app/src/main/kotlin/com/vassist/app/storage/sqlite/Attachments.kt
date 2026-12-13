package com.vassist.app.storage.sqlite

import android.database.sqlite.SQLiteDatabase
import org.json.JSONArray
import org.json.JSONObject
import java.util.ArrayDeque

// Empty node IDs denote the header, including flat messages.
internal fun claimMedia(db: SQLiteDatabase, chat: String, node: String, payload: String, prefix: String? = null) {
    if (!payload.contains("FileIds")) return
    val record = JSONObject(payload)
    val pending = ArrayDeque<JSONObject>()
    fun enqueue(items: JSONArray?) {
        if (items != null) for (i in 0 until items.length()) items.optJSONObject(i)?.let { pending.add(it) }
    }
    if (node.isEmpty()) {
        enqueue(record.optJSONArray("messages"))
        record.optJSONObject("messageTree")?.optJSONObject("tree")?.let { pending.add(it) }
    } else pending.add(record)
    // Older chat headers did not persist the embed namespace.
    val scopes = if (prefix != null) listOf(prefix) else
        listOf("") + chat.indices.filter { chat[it] == ':' }.map { chat.substring(0, it + 1) }
    while (pending.isNotEmpty()) {
        val item = pending.removeLast()
        for (field in listOf("imageFileIds", "audioFileIds")) {
            val ids = item.optJSONArray(field) ?: continue
            for (i in 0 until ids.length()) {
                val id = ids.opt(i) as? String ?: continue
                if (id.isEmpty()) continue
                for (scope in scopes) db.execSQL(CatalogSql.claimAttachment,
                    arrayOf(chat, node, scope + id, scope + "image", scope + "audio"))
            }
        }
        if (node.isEmpty()) enqueue(item.optJSONArray("branches"))
    }
}

internal fun indexExistingMedia(db: SQLiteDatabase) {
    val records = RecordStore(db)
    var after: String? = null
    while (true) {
        val key = db.rawQuery(if (after == null) CatalogSql.firstChat else CatalogSql.nextChat,
            after?.let { arrayOf(it) }).use {
            if (!it.moveToFirst()) return
            it.getString(0)
        }
        claimMedia(db, key, "", checkNotNull(records.payload("chat", key)))
        db.rawQuery(CatalogSql.nodeKeys, arrayOf(key)).use {
            while (it.moveToNext()) {
                val id = it.getString(0)
                claimMedia(db, key, id, checkNotNull(records.payload(key, id, nodes = true)))
            }
        }
        after = key
    }
}
