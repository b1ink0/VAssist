package com.vassist.app.storage.sqlite

import android.database.sqlite.SQLiteDatabase
import java.math.BigInteger
import java.security.MessageDigest
import java.util.UUID
import org.json.JSONObject

internal data class SqlStep(val id: String, val statements: List<String>)

/** The database lock covers discovery, conversion, journal updates and user_version. */
internal fun migrateDatabase(db: SQLiteDatabase, steps: List<SqlStep>, checkEmpty: (() -> Unit)? = null) {
    db.beginTransaction()
    try {
        val current = db.version
        check(current in 0..steps.size) { "Unsupported SQLite schema version" }
        val tables = mutableListOf<String>()
        db.rawQuery(CatalogSql.tables, null).use {
            while (it.moveToNext()) tables.add(it.getString(0))
        }
        // Android may create its locale metadata before application tables.
        tables.remove("android_metadata")
        val catalog = steps === CatalogSql.catalogMigrations
        val adopt = catalog && current == 1 && tables == listOf("assets", "components", "records")
        if (current == 0) {
            check(tables.isEmpty() || (!catalog && tables == listOf("profile")))
            checkEmpty?.invoke()
        }
        db.execSQL(CatalogSql.journalCreate)
        val journal = mutableListOf<Triple<Int, String, String>>()
        db.rawQuery(CatalogSql.journalList, null).use {
            while (it.moveToNext()) journal.add(Triple(it.getInt(0), it.getString(1), it.getString(2)))
        }
        check(adopt || journal.size == current) { "Incomplete SQLite migration history" }
        steps.forEachIndexed { index, step ->
            val version = index + 1
            val source = (listOf(step.id) + step.statements).joinToString("\n")
            val digest = MessageDigest.getInstance("SHA-256").digest(source.toByteArray())
            val checksum = BigInteger(1, digest).toString(16).padStart(64, '0')
            if (index < journal.size) {
                check(journal[index] == Triple(version, step.id, checksum)) { "Changed SQLite migration: ${step.id}" }
            } else {
                if (version > current) {
                    step.statements.forEach { db.execSQL(it) }
                    if (step.id == "002_chat_nodes") migrateChatNodes(db)
                    if (step.id == "004_attachment_owners") indexExistingMedia(db)
                }
                db.execSQL(CatalogSql.journalInsert, arrayOf<Any>(version, step.id, checksum, System.currentTimeMillis()))
            }
        }
        if (current != steps.size) {
            db.rawQuery(CatalogSql.foreignKeyCheck, null).use { check(!it.moveToFirst()) }
            db.version = steps.size
        }
        db.setTransactionSuccessful()
    } finally {
        db.endTransaction()
    }
}

private fun migrateChatNodes(db: SQLiteDatabase) {
    val records = RecordStore(db)
    var after: String? = null
    while (true) {
        val args = after?.let { arrayOf(it) }
        val query = if (after == null) CatalogSql.firstChat else CatalogSql.nextChat
        val key = db.rawQuery(query, args).use {
            if (!it.moveToFirst()) return
            it.getString(0)
        }
        val record = JSONObject(checkNotNull(records.payload("chat", key)))
        val metadata = record.optJSONObject("metadata") ?: JSONObject().also { record.put("metadata", it) }
        if (metadata.isNull("writeId")) metadata.put("writeId", UUID.randomUUID().toString())
        val service = record.remove("chatService")
        val messages = record.remove("messages")
        db.execSQL(CatalogSql.newChat, arrayOf(key, metadata.getString("writeId"),
            record.getString("updatedAt"), record.toString()))
        if (service is JSONObject && !service.isNull("tree")) {
            val nodes = service.getJSONArray("tree")
            val linked = BooleanArray(nodes.length())
            val ids = mutableSetOf<String>()
            for (index in 0 until nodes.length()) {
                val node = nodes.getJSONObject(index)
                val id = node.getString("id")
                check(id.isNotEmpty() && ids.add(id) && (index == 0 || linked[index]))
                val children = node.optJSONArray("branches")
                if (children != null) {
                    for (i in 0 until children.length()) {
                        val child = children.getInt(i)
                        check(child > index && child < nodes.length() && !linked[child])
                        linked[child] = true
                        children.put(i, nodes.getJSONObject(child).getString("id"))
                    }
                }
                db.execSQL(CatalogSql.putNode, arrayOf(key, id, node.toString()))
            }
            service.put("tree", nodes.getJSONObject(0).getString("id"))
            service.optJSONArray("activePath")?.let { service.put("leaf", it.getString(it.length() - 1)) }
            service.remove("activePath")
        }
        record.put("chatService", service)
        record.put("messages", messages)
        db.execSQL(CatalogSql.saveChat, arrayOf(record.toString(), key))
        after = key
    }
}
