package com.vassist.app.storage.sqlite

import android.database.sqlite.SQLiteDatabase
import java.io.ByteArrayOutputStream
import org.json.JSONArray
import org.json.JSONObject

internal class ChatConflict : Exception()

/** Keep JSON opaque. Read byte slices so a long conversation fits through CursorWindow. */
internal class RecordStore(private val db: SQLiteDatabase) {
    fun payload(domain: String, key: String, first: ByteArray? = null, nodes: Boolean = false): String? {
        val bytes = ByteArrayOutputStream()
        if (first != null) bytes.write(first)
        while (true) {
            val sql = if (nodes) CatalogSql.getNodeChunk else CatalogSql.getRecordChunk
            db.rawQuery(sql, arrayOf((bytes.size() + 1).toString(), domain, key)).use {
                if (!it.moveToFirst()) return null
                val chunk = it.getBlob(0)
                bytes.write(chunk)
                if (chunk.size < 262144) return bytes.toString("UTF-8")
            }
        }
    }

    private fun scan(domain: String, request: JSONObject, nodes: Boolean = false): JSONObject {
        val args = mutableListOf(domain)
        var sql = if (nodes) CatalogSql.scanNodeChunks else CatalogSql.scanRecordChunks
        if (!nodes && !request.isNull("category")) {
            sql += CatalogSql.inCategory
            args.add(request.getString("category"))
        }
        if (!request.isNull("after")) {
            sql += CatalogSql.afterKey
            args.add(request.getString("after"))
        }
        val items = JSONArray()
        val page = JSONObject().put("items", items)
        var total = 0
        db.rawQuery(sql + CatalogSql.recordOrder, args.toTypedArray()).use {
            while (it.moveToNext()) {
                val key = it.getString(0)
                val first = it.getBlob(1)
                val data = if (first.size == it.getInt(2)) String(first, Charsets.UTF_8)
                    else checkNotNull(payload(domain, key, first, nodes))
                items.put(data)
                total += data.length
                if (total >= 524288) return page.put("next", key)
            }
        }
        return page.put("next", JSONObject.NULL)
    }

    private fun head(chat: String): String? =
        db.rawQuery(CatalogSql.chatHead, arrayOf(chat)).use {
            if (it.moveToFirst()) it.getString(0) else null
        }

    var needsCollection = false

    private fun prune() {
        db.compileStatement(CatalogSql.pruneAttachments).use {
            if (it.executeUpdateDelete() > 0) needsCollection = true
        }
        db.execSQL(CatalogSql.resetReleased)
    }

    private fun commit(patches: JSONArray): JSONArray {
        val receipts = JSONArray()
        db.beginTransaction()
        try {
            for (i in 0 until patches.length()) {
                val patch = patches.getJSONObject(i)
                val key = patch.getString("key")
                val operation = patch.getString("operation")
                val digest = patch.getString("digest")
                val prior = db.rawQuery(CatalogSql.chatReceipt, arrayOf(key, operation)).use {
                    if (it.moveToFirst()) {
                        check(it.getString(1) == digest)
                        it.getLong(0)
                    } else null
                }
                if (prior != null) {
                    receipts.put(prior)
                    continue
                }
                val expected = if (patch.isNull("expected")) null else patch.getString("expected")
                if (head(key) != expected) throw ChatConflict()
                val updated = patch.getString("updated")
                val summary = patch.getString("summary")
                val payload = patch.getString("payload")
                if (expected == null) {
                    db.execSQL(CatalogSql.newChat, arrayOf(key, operation, updated, summary))
                    db.execSQL(CatalogSql.putRecord, arrayOf("chat", key, payload, null, null))
                } else {
                    db.execSQL(CatalogSql.advanceChat, arrayOf(operation, updated, summary, key))
                    db.execSQL(CatalogSql.saveChat, arrayOf(payload, key))
                }
                val prefix = patch.getString("prefix")
                require(key.startsWith(prefix))
                val reset = patch.getBoolean("reset")
                if (reset) {
                    db.execSQL(CatalogSql.releaseChat, arrayOf(key))
                    db.execSQL(CatalogSql.resetNodes, arrayOf(key))
                } else db.execSQL(CatalogSql.releaseNode, arrayOf(key, ""))
                val removed = patch.getJSONArray("removed")
                for (index in 0 until removed.length()) {
                    if (!reset) db.execSQL(CatalogSql.releaseNode, arrayOf(key, removed.getString(index)))
                    db.execSQL(CatalogSql.removeNode, arrayOf(key, removed.getString(index)))
                }
                val changes = patch.getJSONArray("changes")
                for (index in 0 until changes.length()) {
                    val node = changes.getJSONArray(index)
                    db.execSQL(CatalogSql.putNode, arrayOf(key, node.getString(0), node.getString(1)))
                }
                db.compileStatement(CatalogSql.recordChatCommit).use {
                    it.bindString(1, key)
                    it.bindString(2, operation)
                    it.bindString(3, digest)
                    receipts.put(it.executeInsert())
                }
                claimMedia(db, key, "", payload, prefix)
                for (index in 0 until changes.length()) {
                    val node = changes.getJSONArray(index)
                    val id = node.getString(0)
                    require(id.isNotEmpty())
                    if (!reset) db.execSQL(CatalogSql.releaseNode, arrayOf(key, id))
                    claimMedia(db, key, id, node.getString(1), prefix)
                }
            }
            prune()
            db.setTransactionSuccessful()
        } finally {
            db.endTransaction()
        }
        return receipts
    }

    fun handle(request: JSONObject): Any {
        val domain = request.getString("table")
        when (request.getString("action")) {
            "history" -> {
                val result = JSONArray()
                val args = arrayOf(request.getInt("limit").toString(), request.getInt("offset").toString())
                db.rawQuery(CatalogSql.chatPage, args).use {
                    while (it.moveToNext()) result.put(it.getString(0))
                }
                return result
            }
            "commit" -> return commit(request.getJSONArray("patches"))
            "nodes" -> {
                val chat = request.getString("chat")
                check(head(chat) == request.getString("revision"))
                return scan(chat, request, true)
            }
            "put" -> {
                require(domain != "chat")
                val rows = request.getJSONArray("rows")
                db.beginTransaction()
                try {
                    for (i in 0 until rows.length()) {
                        val row = rows.getJSONObject(i)
                        db.execSQL(CatalogSql.putRecord,
                            arrayOf(domain, row.getString("key"), row.getString("payload"),
                                if (row.isNull("category")) null else row.getString("category"),
                                if (row.isNull("expires")) null else row.getString("expires")))
                    }
                    db.setTransactionSuccessful()
                } finally {
                    db.endTransaction()
                }
            }
            "get" -> {
                val keys = request.getJSONArray("keys")
                val results = JSONArray()
                for (i in 0 until keys.length()) results.put(payload(domain, keys.getString(i)) ?: JSONObject.NULL)
                return results
            }
            "scan" -> return scan(domain, request)
            "remove", "clear" -> {
                val chat = domain == "chat"
                if (chat) db.beginTransaction()
                try {
                    if (request.getString("action") == "remove")
                        db.execSQL(CatalogSql.removeRecord, arrayOf(domain, request.getString("key")))
                    else db.execSQL(CatalogSql.clearRecords, arrayOf(domain))
                    if (chat) {
                        prune()
                        db.setTransactionSuccessful()
                    }
                } finally {
                    if (chat) db.endTransaction()
                }
            }
            "expire" -> return db.compileStatement(CatalogSql.expireCache).use {
                it.bindString(1, request.getString("now"))
                it.executeUpdateDelete()
            }
            "exists" -> db.rawQuery(CatalogSql.hasRecord,
                arrayOf(domain, request.getString("key"))).use { return it.moveToFirst() }
            "count" -> {
                val files = domain == "files"
                val sql = if (files) CatalogSql.countAssets else CatalogSql.countRecords
                db.rawQuery(sql, if (files) null else arrayOf(domain)).use {
                    check(it.moveToFirst())
                    return it.getLong(0)
                }
            }
            else -> error("Unknown record operation")
        }
        return true
    }
}
