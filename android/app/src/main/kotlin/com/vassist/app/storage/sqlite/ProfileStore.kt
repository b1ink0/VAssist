package com.vassist.app.storage.sqlite

import android.database.sqlite.SQLiteDatabase
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import org.json.JSONObject
import java.io.File
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

internal class ProfileConflict : Exception()

/** Called on the profile worker only. Both app and wallpaper use this database. */
internal class ProfileStore(file: File, private val alias: String) : AutoCloseable {
    private val db = SQLiteDatabase.openOrCreateDatabase(file, null)
    private val keys = setOf("uiConfig", "aiConfig", "ttsConfig", "sttConfig", "setupState")

    init {
        try {
            migrateDatabase(db, CatalogSql.profileMigrations)
        } catch (error: Exception) {
            db.close()
            throw error
        }
    }

    private fun key(create: Boolean): SecretKey {
        val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        (store.getKey(alias, null) as? SecretKey)?.let { return it }
        check(create)
        val spec = KeyGenParameterSpec.Builder(
            alias, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT
        ).setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setKeySize(256)
            .build()
        return KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore").run {
            init(spec)
            generateKey()
        }
    }

    private fun revision(): Long = db.compileStatement(
        "SELECT COALESCE(MAX(revision),0) FROM profile"
    ).use { it.simpleQueryForLong() }

    private fun read(revision: Long): JSONObject {
        // A profile can exceed CursorWindow when it contains many saved prompts.
        val size = db.compileStatement("SELECT length(payload) FROM profile WHERE id=1")
            .use { it.simpleQueryForLong() }
        require(size in 29L..MAX_BYTES.toLong())
        val bytes = ByteArray(size.toInt())
        var offset = 0
        while (offset < bytes.size) {
            db.rawQuery("SELECT substr(payload,?,262144) FROM profile WHERE id=1",
                arrayOf((offset + 1).toString())).use { cursor ->
                check(cursor.moveToFirst())
                val part = cursor.getBlob(0)
                check(part.isNotEmpty())
                part.copyInto(bytes, offset)
                offset += part.size
            }
        }
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.DECRYPT_MODE, key(false), GCMParameterSpec(128, bytes, 0, 12))
        cipher.updateAAD("vassist-profile-v1:$revision".toByteArray())
        return checked(JSONObject(String(cipher.doFinal(bytes, 12, bytes.size - 12), Charsets.UTF_8)))
    }

    private fun checked(values: JSONObject): JSONObject {
        for (name in values.keys()) require(name in keys && values.get(name) is String)
        return values
    }

    private fun same(a: JSONObject, b: JSONObject) =
        keys.all { a.opt(it) == b.opt(it) }

    private fun save(revision: Long, values: JSONObject): JSONObject {
        val plain = checked(values).toString().toByteArray()
        require(plain.size <= MAX_BYTES - 28)
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, key(revision == 1L))
        check(cipher.iv.size == 12)
        cipher.updateAAD("vassist-profile-v1:$revision".toByteArray())
        db.execSQL("INSERT OR REPLACE INTO profile(id,revision,payload) VALUES(1,?,?)",
            arrayOf(revision, cipher.iv + cipher.doFinal(plain)))
        check(revision() == revision && same(values, read(revision)))
        return snapshot(revision, values)
    }

    private fun snapshot(revision: Long, values: JSONObject) =
        JSONObject().put("revision", revision).put("values", values)

    fun handle(command: JSONObject): Any {
        db.beginTransaction()
        try {
            val result = applyCommand(command)
            db.setTransactionSuccessful()
            return result
        } finally {
            db.endTransaction()
        }
    }

    private fun applyCommand(command: JSONObject): Any {
        val op = command.getString("op")
        val current = revision()
        if (op == "read" && command.optLong("knownRevision", -1) == current) return "unchanged"
        val values = if (current == 0L) JSONObject() else read(current)
        if (op == "read") return snapshot(current, values)
        val expected = command.getLong("revision")
        if (expected !in 0L..current) throw ProfileConflict()
        if (op == "clear") {
            if (expected != current) throw ProfileConflict()
            return save(current + 1, JSONObject())
        }
        require(op == "write")
        val name = command.getString("key")
        require(name in keys)
        if (expected != current && values.opt(name) != command.opt("previous")) throw ProfileConflict()
        if (command.has("value")) values.put(name, command.get("value")) else values.remove(name)
        return save(current + 1, values)
    }

    override fun close() = db.close()

    private companion object {
        const val MAX_BYTES = 8 * 1024 * 1024
    }
}
