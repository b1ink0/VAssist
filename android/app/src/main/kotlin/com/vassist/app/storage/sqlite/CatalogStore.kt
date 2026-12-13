package com.vassist.app.storage.sqlite

import android.database.sqlite.SQLiteDatabase
import java.io.File
import java.io.FileOutputStream
import java.io.RandomAccessFile
import java.nio.ByteBuffer
import java.security.MessageDigest
import java.util.UUID
import org.json.JSONArray
import org.json.JSONObject

/** Owned by the file executor. Only generated names and validated hashes reach the filesystem. */
internal class CatalogStore(root: File) {
    private val session = UUID.randomUUID().toString()
    private val objects = File(root, "objects").apply { mkdirs() }
    private val db = SQLiteDatabase.openOrCreateDatabase(File(root, "assets.sqlite"), null)
    private val records = RecordStore(db)
    private class Part(val file: File, val size: Long, val mime: String) {
        val digest = MessageDigest.getInstance("SHA-256")
        var touched = android.os.SystemClock.elapsedRealtime()
        var written = 0L
    }
    private class Reader {
        val digest = MessageDigest.getInstance("SHA-256")
        var touched = android.os.SystemClock.elapsedRealtime()
        var offset = 0L
    }
    private val uploads = mutableMapOf<String, MutableMap<String, Part>>()
    private val readers = mutableMapOf<String, Reader>()
    private val hashPattern = Regex("[0-9a-f]{64}")

    private val stagingPattern = Regex("[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}[.]part")

    init {
        try {
            db.setForeignKeyConstraintsEnabled(true)
            migrateDatabase(db, CatalogSql.catalogMigrations) {
                check(objects.list()?.isEmpty() == true)
            }
            db.execSQL(CatalogSql.discardPending, arrayOf(session))
            collect()
        } catch (error: Exception) {
            db.close()
            throw error
        }
    }

    private fun hex(bytes: ByteArray) = java.math.BigInteger(1, bytes).toString(16).padStart(64, '0')

    private fun write(req: JSONObject, data: ByteBuffer) {
        val size = req.getLong("size")
        val offset = req.getLong("offset")
        val count = data.remaining()
        require(count in 1..524288 && offset >= 0 && offset <= size - count && size > 0)
        val parts = uploads.getOrPut(req.getString("token")) { mutableMapOf() }
        val part = parts.getOrPut(req.getString("role")) {
            require(objects.usableSpace >= size)
            Part(File(objects, "${UUID.randomUUID()}.part"), size, req.getString("mime"))
        }
        require(part.size == size && part.written == offset)
        FileOutputStream(part.file, true).use {
            it.write(data.array(), data.position(), count)
            if (offset + count == size) it.fd.sync()
        }
        part.digest.update(data)
        part.touched = android.os.SystemClock.elapsedRealtime()
        part.written += count
    }

    private fun publish(part: Part): String {
        check(part.written == part.size && part.file.length() == part.size)
        val hash = hex(part.digest.digest())
        val target = File(objects, hash)
        val source = if (target.exists()) target else part.file
        check(source.length() == part.size)
        val digest = MessageDigest.getInstance("SHA-256")
        source.inputStream().use { input ->
            val buffer = ByteArray(65536)
            while (true) {
                val n = input.read(buffer)
                if (n < 0) break
                digest.update(buffer, 0, n)
            }
        }
        check(hex(digest.digest()) == hash)
        if (source != target) check(source.renameTo(target))
        return hash
    }

    private fun save(req: JSONObject) {
        val token = req.getString("token")
        val id = req.getString("id")
        val kind = req.getString("kind")
        require(id.isNotEmpty() && !id.contains('\u0000') && kind.isNotEmpty())
        val fields = req.getString("metadata")
        JSONObject(fields)
        val roles = req.getJSONArray("roles")
        val parts = uploads[token].orEmpty()
        check(roles.length() == parts.size && (0 until roles.length()).all { roles.getString(it) in parts })
        val hashes = parts.mapValues { publish(it.value) }
        db.beginTransaction()
        try {
            val attachment = req.optJSONObject("attachment")
            if (attachment == null) db.execSQL(CatalogSql.replaceAsset, arrayOf(id, kind))
            db.execSQL(CatalogSql.insertAsset, arrayOf(id, kind, fields))
            if (attachment != null) {
                db.execSQL(CatalogSql.stageAttachment, arrayOf(
                    id, attachment.getString("chat"), attachment.getString("operation"), session
                ))
            }
            for ((role, part) in parts) {
                db.execSQL(CatalogSql.insertComponent, arrayOf(id, role, hashes.getValue(role), part.size, part.mime))
            }
            db.setTransactionSuccessful()
        } finally {
            db.endTransaction()
        }
    }

    private fun abort(token: String) {
        uploads.remove(token)?.values?.forEach { it.file.delete() }
    }

    private fun list(req: JSONObject): JSONArray {
        val (filter, args) = when {
            req.has("id") -> CatalogSql.assetById to arrayOf(req.getString("id"))
            req.has("kind") -> CatalogSql.assetsByKind to arrayOf(req.getString("kind"))
            else -> "" to null
        }
        val rows = JSONArray()
        var lastId: String? = null
        var parts = JSONArray()
        db.rawQuery(CatalogSql.listAssets + filter + CatalogSql.assetOrder, args).use {
            while (it.moveToNext()) {
                val id = it.getString(0)
                if (id != lastId) {
                    parts = JSONArray()
                    rows.put(JSONObject().put("id", id).put("kind", it.getString(1))
                        .put("fields", JSONObject(it.getString(2))).put("components", parts))
                    lastId = id
                }
                if (!it.isNull(3)) {
                    parts.put(JSONObject().put("role", it.getString(3)).put("hash", it.getString(4))
                        .put("size", it.getLong(5)).put("mime", it.getString(6)))
                }
            }
        }
        return rows
    }

    private fun read(req: JSONObject): ByteArray {
        val hash = req.getString("hash")
        require(hashPattern.matches(hash))
        val size = db.rawQuery(CatalogSql.componentSize,
            arrayOf(req.getString("id"), req.getString("role"), hash)).use {
            check(it.moveToFirst())
            it.getLong(0)
        }
        check(size == req.getLong("size"))
        val key = req.getString("reader")
        val offset = req.getLong("offset")
        val reader = if (offset == 0L) Reader() else checkNotNull(readers.remove(key))
        require(reader.offset == offset && offset < size)
        val count = minOf(524288L, size - offset).toInt()
        val frame = ByteBuffer.allocate(4 + count).putInt(req.getInt("seq")).array()
        RandomAccessFile(File(objects, hash), "r").use {
            check(it.length() == size)
            it.seek(offset)
            it.readFully(frame, 4, count)
        }
        reader.digest.update(frame, 4, count)
        reader.touched = android.os.SystemClock.elapsedRealtime()
        reader.offset += count
        if (reader.offset == size) check(hex(reader.digest.digest()) == hash)
        else readers[key] = reader
        return frame
    }

    val needsCollection get() = records.needsCollection
    val hasTransfers get() = readers.isNotEmpty() || uploads.isNotEmpty()

    fun collect() {
        val cutoff = android.os.SystemClock.elapsedRealtime() - 120000
        readers.entries.removeAll { it.value.touched < cutoff }
        uploads.filterValues { parts -> parts.values.all { it.touched < cutoff } }.keys.forEach { abort(it) }
        val staged = uploads.values.flatMap { parts -> parts.values.map { it.file.name } }.toSet()
        val refs = mutableSetOf<String>()
        db.rawQuery(CatalogSql.referencedHashes, null).use {
            while (it.moveToNext()) refs.add(it.getString(0))
        }
        records.needsCollection = false
        objects.listFiles()?.forEach {
            if (it.isFile && (hashPattern.matches(it.name) || stagingPattern.matches(it.name)) && it.name !in refs && it.name !in staged) it.delete()
        }
    }

    fun handle(req: JSONObject, bytes: ByteBuffer): Any {
        when (req.getString("op")) {
            "records" -> return records.handle(req)
            "list" -> return list(req)
            "release" -> readers.remove(req.getString("reader"))
            "read" -> return read(req)
            "write" -> try {
                write(req, bytes)
            } catch (error: Exception) {
                abort(req.getString("token"))
                throw error
            }
            "save" -> try {
                save(req)
            } finally {
                abort(req.getString("token"))
            }
            "abort" -> abort(req.getString("token"))
            "remove" -> db.execSQL(CatalogSql.removeAsset, arrayOf(req.getString("id")))
            "clear" -> db.execSQL(CatalogSql.clearAssets)
            else -> error("Unknown file operation")
        }
        return true
    }
}
